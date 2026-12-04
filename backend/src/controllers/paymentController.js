import { PaymentTransaction } from '../models/PaymentTransaction.js'
import { Booking } from '../models/Booking.js'
import { Wallet } from '../models/Wallet.js'
import { WalletTransaction } from '../models/WalletTransaction.js'
import { createOrder, verifyPaymentSignature } from '../services/paymentService.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { getBookingLabourShareRate, getBookingLabourPool } from '../utils/labourShare.js'
import { getBookingAmountDue } from '../utils/bookingAmountDue.js'
import { queueReferralCheck } from '../services/referralService.js'

export const initPayment = asyncHandler(async (req, res) => {
  const { amount, purpose, bookingId } = req.body

  if (purpose === 'BOOKING' && !bookingId) {
    return sendError(res, { message: 'bookingId is required for BOOKING purpose', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (purpose === 'INVOICE' && !req.body.invoiceId) {
    return sendError(res, { message: 'invoiceId is required for INVOICE purpose', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (purpose === 'SUBSCRIPTION' && !req.body.planId) {
    return sendError(res, { message: 'planId is required for SUBSCRIPTION purpose', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (purpose === 'WORKFORCE_REQUEST' && !req.body.requestId) {
    return sendError(res, { message: 'requestId is required for WORKFORCE_REQUEST purpose', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (purpose === 'CANCELLATION_PENALTY') {
    if (!bookingId) {
      return sendError(res, { message: 'bookingId is required for CANCELLATION_PENALTY purpose', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    const { initiateCancellationPenaltyPayment } = await import('../services/cancellationPenaltyService.js')
    const initRes = await initiateCancellationPenaltyPayment({
      bookingId,
      customerId: req.user._id,
      penaltyId: req.body.penaltyId,
    })
    return sendSuccess(res, { data: initRes })
  }

  // For bookings the amount always comes from the bill on the server, never from the app
  let payableAmount = amount
  if (purpose === 'BOOKING') {
    const booking = await Booking.findById(bookingId)
    if (!booking || String(booking.userId) !== String(req.user._id)) {
      return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
    }
    // Don't take an online payment for a bill that was already settled (fully or partly) in cash
    if (booking.paymentStatus === 'PAID' || booking.assignments?.some(a => a.paymentStatus === 'PAID')) {
      return sendError(res, { message: 'Payment has already been recorded for this booking', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    payableAmount = getBookingAmountDue(booking)
    if (!(payableAmount > 0)) {
      return sendError(res, { message: 'There is nothing to pay on this booking yet', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
  }

  // Welcome kit fee is set by the admin, never by the app
  if (purpose === 'WELCOME_KIT') {
    if (req.user.labourProfile?.kycStatus !== 'verified') {
      return sendError(res, { message: 'Welcome Kit step is locked. Please wait for KYC verification first.', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    if (['PAID', 'READY_FOR_DISPATCH', 'DISPATCHED', 'DELIVERED'].includes(req.user.welcomeKit?.status)) {
      return sendError(res, { message: 'Welcome kit fee is already paid', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    const { SystemSetting } = await import('../models/SystemSetting.js')
    const settings = await SystemSetting.findOne({ configKey: 'master_config' }).select('welcomeKitFee').lean()
    payableAmount = Number(settings?.welcomeKitFee ?? 999)
  }

  // Generate Razorpay Order
  const receiptId = `rcpt_${req.user._id.toString().slice(-4)}_${Date.now().toString().slice(-4)}`
  const order = await createOrder(payableAmount, 'INR', receiptId)

  // Record Transaction intent
  const pTx = await PaymentTransaction.create({
    userId: req.user._id,
    bookingId: purpose === 'BOOKING' ? bookingId : undefined,
    invoiceId: purpose === 'INVOICE' ? req.body.invoiceId : undefined,
    planId: purpose === 'SUBSCRIPTION' ? req.body.planId : undefined,
    requestId: purpose === 'WORKFORCE_REQUEST' ? req.body.requestId : undefined,
    razorpayOrderId: order.id,
    amount: payableAmount,
    purpose,
    status: 'CREATED'
  })

  return sendSuccess(res, { data: { order, paymentTransactionId: pTx._id, keyId: process.env.RAZORPAY_KEY_ID } })
})

export const verifyPayment = asyncHandler(async (req, res) => {
  const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body

  const pTx = await PaymentTransaction.findOne({ razorpayOrderId })
  if (!pTx) {
    return sendError(res, { message: 'Payment transaction not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  const isValid = verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature)

  if (!isValid) {
    pTx.status = 'FAILED'
    await pTx.save()
    return sendError(res, { message: 'Payment verification failed', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  pTx.razorpayPaymentId = razorpayPaymentId
  pTx.razorpaySignature = razorpaySignature
  pTx.status = 'CAPTURED'
  await pTx.save()

  // Handle side-effects based on purpose
  if (pTx.purpose === 'BOOKING' && pTx.bookingId) {
    const booking = await Booking.findById(pTx.bookingId)
    if (booking && booking.paymentMethod === 'CASH' && booking.paymentStatus === 'PAID') {
      // Cash was confirmed while the online checkout was open, so the customer has paid twice
      console.error(`[Duplicate Payment] Booking ${booking._id} already paid in cash; Razorpay payment ${razorpayPaymentId} needs a refund`)
    } else if (booking) {
      // The money arrived online, even if the customer toggled to cash while checkout was open
      // The bill can grow while checkout is open (extra time); record any gap
      const shortfall = Math.max(0, getBookingAmountDue(booking) - Number(pTx.amount || 0))
      if (shortfall > 1) {
        console.error(`[Payment Shortfall] Booking ${booking._id} paid ₹${pTx.amount}, short by ₹${shortfall}`)
        booking.paymentShortfall = shortfall
      }
      booking.paymentMethod = 'ONLINE'
      booking.paymentStatus = 'PAID'
      await booking.save()
      queueReferralCheck(booking._id)

      // In Phase 4, Online Payment commission handling:
      // Since platform receives the money, each completed provider's selfWallet is credited their split share
      if (['COMPLETED', 'PARTIALLY_COMPLETED'].includes(booking.status)) {
         try {
           const { creditOnlineBookingPayout } = await import('../services/labourWalletService.js')
           await creditOnlineBookingPayout({ booking })
         } catch (payoutErr) {
           console.error('[Online Split Payout Error in verifyPayment]:', payoutErr)
         }
         
         // Notify both labour and client
         import('../socket.js').then(({ emitToUser }) => {
           if (booking.laborId) emitToUser(booking.laborId, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: 'PAID' })
           emitToUser(booking.clientId, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: 'PAID' })
           if (booking.assignments && booking.assignments.length > 0) {
             booking.assignments.forEach(a => {
               const lid = typeof a.labourId === 'object' ? a.labourId._id : a.labourId;
               if (lid) emitToUser(lid, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: 'PAID' });
             });
           }
         }).catch(err => console.error('Failed to emit payment status socket', err))

         // Award automatic 15% (or configured %) service completion credit to customer wallet
         import('../services/userWalletService.js')
           .then(({ awardServiceCompletionWalletCredit }) => {
             awardServiceCompletionWalletCredit(booking._id).catch((creditErr) =>
               console.error('[Service Completion Wallet Credit Error in verifyPayment]:', creditErr)
             )
           })
           .catch((err) => console.error(err))
      }
    }
  } else if (pTx.purpose === 'WALLET_TOPUP') {
    const { rechargeLabourWallet } = await import('../services/labourWalletService.js')
    await rechargeLabourWallet({
      labourId: req.user._id,
      amount: pTx.amount,
      transactionId: pTx.razorpayPaymentId || `PAY_${pTx._id}`,
      paymentMethod: 'ONLINE_GATEWAY',
      description: 'Wallet top-up via Razorpay',
    })
  } else if (pTx.purpose === 'WALLET_CLEARANCE') {
    let wallet = await Wallet.findOne({ userId: req.user._id })
    if (wallet) {
      wallet.adminBalance = Math.max(0, wallet.adminBalance - pTx.amount)
      await wallet.save()

      await WalletTransaction.create({
        walletId: wallet._id,
        amount: pTx.amount,
        type: 'DEBIT',
        targetWallet: 'ADMIN',
        context: 'CLEARANCE',
        referenceId: pTx._id,
        description: 'Online Payment Clearance'
      })

      // Mark all pending cash bookings for this labourer as settled for the admin dues
      const Booking = (await import('../models/Booking.js')).Booking
      await Booking.updateMany(
        { laborId: req.user._id, paymentMethod: 'CASH', adminSettlementStatus: 'PENDING' },
        { $set: { adminSettlementStatus: 'SETTLED' } }
      )
    }
  } else if (pTx.purpose === 'INVOICE' && pTx.invoiceId) {
    const Invoice = (await import('../models/Invoice.js')).Invoice
    const invoice = await Invoice.findById(pTx.invoiceId)
    if (invoice) {
      invoice.status = 'paid'
      invoice.paidAt = new Date()
      await invoice.save()
    }
  } else if (pTx.purpose === 'SUBSCRIPTION' && pTx.planId) {
    const VendorSubscription = (await import('../models/VendorSubscription.js')).VendorSubscription
    const SubscriptionPlan = (await import('../models/SubscriptionPlan.js')).SubscriptionPlan
    const plan = await SubscriptionPlan.findById(pTx.planId)
    if (plan) {
      const durationLower = plan.duration?.toLowerCase() || ''
      let days = 30
      if (durationLower.includes('year')) days = 365
      else if (durationLower.includes('quarter')) days = 90
      
      await VendorSubscription.create({
        vendor: req.user._id,
        plan: plan._id,
        status: 'active',
        startDate: new Date(),
        endDate: new Date(Date.now() + days * 24 * 60 * 60 * 1000)
      })
    }
  } else if (pTx.purpose === 'WORKFORCE_REQUEST' && pTx.requestId) {
    const WorkforceRequest = (await import('../models/WorkforceRequest.js')).WorkforceRequest
    const Invoice = (await import('../models/Invoice.js')).Invoice
    const Assignment = (await import('../models/Assignment.js')).Assignment
    
    const request = await WorkforceRequest.findById(pTx.requestId)
    if (request) {
      const baseAmount = (request.lines || []).reduce((sum, l) => sum + (l.adminPrice || 500) * (l.quantity || 1), 0)
      
      request.paymentStatus = 'PAID'
      request.status = 'completed'
      request.totalAmount = pTx.amount
      request.platformFee = pTx.amount - baseAmount - (request.taxAmount || 0)
      await request.save()
      
      const { generateInvoiceNumber } = await import('../models/Invoice.js')
      const existingInvoice = await Invoice.findOne({ requestId: request._id, contractorId: request.clientId })
      
      if (!existingInvoice) {
        await Invoice.create({
          invoiceNumber: generateInvoiceNumber(),
          contractorId: request.clientId,
          requestId: request._id,
          projectId: request.projectId,
          type: 'advance',
          status: 'paid',
          paidAt: new Date(),
          total: pTx.amount || 0,
          subtotal: baseAmount || 0,
          gstTotal: request.taxAmount || 0,
          lines: (request.lines || []).map(l => ({
            description: `Booking for ${l.quantity || 1}x Service Provider`,
            categoryId: l.categoryId,
            billableUnits: l.quantity || 1,
            amount: (l.adminPrice || 500) * (l.quantity || 1)
          }))
        })
      } else {
        await Invoice.updateMany({ requestId: request._id }, { status: 'paid', paidAt: new Date() })
      }
      
      await Assignment.updateMany({ requestId: request._id }, { status: 'COMPLETED' })

      if (request.sourceType === 'contractor') {
        const UserSubscription = (await import('../models/UserSubscription.js')).UserSubscription
        const activeSub = await UserSubscription.findOne({ user: request.clientId, status: 'active' })
        if (activeSub) {
          activeSub.bookingsUsed += 1
          await activeSub.save()
        }
      }
    }
  } else if (pTx.purpose === 'TRIAL_PENALTY') {
    const { verifyAndActivateFinalChance } = await import('../services/trialEvaluationService.js')
    await verifyAndActivateFinalChance({
      vendorId: pTx.userId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      finalChanceRequestId: pTx.finalChanceRequestId,
    })
  } else if (pTx.purpose === 'CANCELLATION_PENALTY') {
    const { verifyAndRestartCancellationPolicy } = await import('../services/cancellationPenaltyService.js')
    const restartRes = await verifyAndRestartCancellationPolicy({
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      userId: req.user._id,
    })
    return sendSuccess(res, {
      message: restartRes.message || 'Payment verified and policy restarted successfully',
      data: { pTx, ...restartRes },
    })
  }

  return sendSuccess(res, { message: 'Payment verified successfully', data: { pTx } })
})
