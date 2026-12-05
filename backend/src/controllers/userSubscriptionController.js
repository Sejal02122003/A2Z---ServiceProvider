import Razorpay from 'razorpay'
import crypto from 'crypto'
import { UserSubscription } from '../models/UserSubscription.js'
import { SubscriptionPlan } from '../models/SubscriptionPlan.js'
import { SystemSetting } from '../models/SystemSetting.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { KYC_STATUS } from '../constants/roles.js'
import { Wallet } from '../models/Wallet.js'
import { WalletTransaction } from '../models/WalletTransaction.js'
import {
  DURATION_ONLY,
  findActiveTimedSubscription,
  findOverlappingTimedSubscription,
  getSalesCloseAt,
  toISTDate,
} from '../services/subscriptionAccess.js'

const getRazorpayInstance = () => {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error('Razorpay credentials not configured in environment')
  }
  return new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  })
}

/** Helper — get today string in IST */
function getTodayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** Helper — get current IST hour */
function getCurrentISTHour() {
  return parseInt(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }))
}

/**
 * GET /user-subscriptions/my-subscription
 * Returns today's subscription + settings info for the labour
 */
export const getMySubscription = asyncHandler(async (req, res) => {
  const today = getTodayIST()
  const subscription = await UserSubscription.findOne({ 
    labour: req.user.id,
    status: 'active',
    ...DURATION_ONLY,
    date: { $lte: today },
    endDate: { $gte: today }
  }).populate('planId')

  // Booked timed slots that are running or yet to start
  const timedSubscriptions = await UserSubscription.find({
    labour: req.user.id,
    planType: 'TIMED',
    status: 'active',
    endAt: { $gt: new Date() },
  }).sort({ startAt: 1 }).populate('planId', 'name')

  // Find the most recent rejected refund
  const recentRejectedRefund = await UserSubscription.findOne({
    labour: req.user.id,
    refundStatus: 'manually_rejected'
  }).sort({ refundProcessedAt: -1 }).select('date amountPaid adminActionNote refundProcessedAt')

  // Also return system settings for the labour to display window info
  const settings = await SystemSetting.findOne({ configKey: 'master_config' })

  return sendSuccess(res, {
    data: {
      subscription,
      timedSubscriptions,
      recentRejectedRefund,
      settings: {
        dailySubscriptionPrice: settings?.dailySubscriptionPrice || 19,
        subscriptionStartHour: settings?.subscriptionStartHour ?? 8,
        subscriptionEndHour: settings?.subscriptionEndHour ?? 20,
        isUserSubscriptionEnabled: settings?.isUserSubscriptionEnabled ?? true,
        freeTrialDays: settings?.freeTrialDays ?? 3,
      },
    },
  })
})

/** Razorpay order for a fixed slot. Only allowed while sales are open. */
async function createTimedOrder(res, labour, plan) {
  const fail = (message) => sendError(res, { message, statusCode: HTTP_STATUS.BAD_REQUEST })

  if (!plan.isActive) return fail('Invalid or inactive subscription plan')
  if (new Date() >= getSalesCloseAt(plan)) return fail('Sales for this slot have closed')
  if (await findOverlappingTimedSubscription(labour.id, plan.startAt, plan.endAt)) {
    return fail('You already have a slot booked during this time')
  }

  const razorpay = getRazorpayInstance()
  const order = await razorpay.orders.create({
    amount: Math.round(plan.price * 100),
    currency: 'INR',
    receipt: `receipt_sub_${Date.now()}`,
    notes: { userId: labour.id.toString(), type: 'labour_subscription', planId: plan.id },
  })

  return sendSuccess(res, {
    data: { order, keyId: process.env.RAZORPAY_KEY_ID, price: plan.price, planId: plan.id },
  })
}

/**
 * Records a paid slot. The cutoff is enforced when the order is created; if the payment only
 * completes after the slot has started (or a second slot was paid for the same time),
 * the money goes back to the provider's wallet.
 */
async function activateTimedSubscription(res, { labourId, plan, amountPaid, paymentId }) {
  const overlapping = await findOverlappingTimedSubscription(labourId, plan.startAt, plan.endAt)
  const tooLate = new Date() >= plan.startAt
  const rejected = tooLate || Boolean(overlapping)

  const subscription = await UserSubscription.create({
    labour: labourId,
    planType: 'TIMED',
    planId: plan._id,
    date: toISTDate(plan.startAt),
    endDate: toISTDate(plan.endAt),
    startAt: plan.startAt,
    endAt: plan.endAt,
    durationDays: 0,
    amountPaid,
    status: rejected ? 'refunded' : 'active',
    refundStatus: rejected ? 'refunded' : 'not_eligible',
    refundAmount: rejected ? amountPaid : 0,
    refundReason: rejected
      ? (tooLate ? 'Payment completed after the slot started' : 'Another slot already booked for this time')
      : undefined,
    refundTimestamp: rejected ? new Date() : undefined,
    refundProcessedAt: rejected ? new Date() : undefined,
    transactionId: paymentId,
  })

  if (!rejected) {
    return sendSuccess(res, { message: 'Slot booked successfully', data: { subscription } })
  }

  const wallet = (await Wallet.findOne({ userId: labourId })) || (await Wallet.create({ userId: labourId, selfBalance: 0 }))
  wallet.selfBalance = (wallet.selfBalance || 0) + amountPaid
  await wallet.save()
  await WalletTransaction.create({
    walletId: wallet._id,
    type: 'CREDIT',
    targetWallet: 'SELF',
    context: 'REFUND',
    amount: amountPaid,
    description: `Timed slot refund - ${subscription.refundReason}`,
    referenceId: subscription._id,
  })

  return sendError(res, {
    message: `${subscription.refundReason}. ₹${amountPaid} has been refunded to your wallet.`,
    statusCode: HTTP_STATUS.BAD_REQUEST,
  })
}

/**
 * POST /user-subscriptions/order
 * Create Razorpay order for daily subscription
 */
export const createRazorpayOrder = asyncHandler(async (req, res) => {
  const { planId } = req.body
  const labour = req.user
  const today = getTodayIST()

  // Validate KYC is approved
  if (labour.labourProfile?.kycStatus !== KYC_STATUS.VERIFIED) {
    return sendError(res, {
      message: 'KYC must be approved before purchasing subscription',
      statusCode: HTTP_STATUS.FORBIDDEN,
    })
  }

  // Check if already subscribed today
  const existing = await UserSubscription.findOne({ 
    labour: labour.id,
    status: 'active',
    ...DURATION_ONLY,
    date: { $lte: today },
    endDate: { $gte: today }
  })

  let targetStartDate = today
  if (existing && existing.endDate && existing.endDate >= today) {
    const nextDay = new Date(existing.endDate)
    nextDay.setDate(nextDay.getDate() + 1)
    targetStartDate = nextDay.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  }

  if (planId) {
    const timedPlan = await SubscriptionPlan.findOne({ _id: planId, planType: 'TIMED' })
    if (timedPlan) return createTimedOrder(res, labour, timedPlan)
  }

  const settings = await SystemSetting.findOne({ configKey: 'master_config' })

  let price = settings?.dailySubscriptionPrice || 19
  let durationDays = 1

  if (planId) {
    const plan = await SubscriptionPlan.findById(planId)
    if (!plan || !plan.isActive) {
      return sendError(res, { message: 'Invalid or inactive subscription plan', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    price = plan.price
    durationDays = plan.durationDays
  }

  const startHour = settings?.subscriptionStartHour ?? 8
  const endHour = settings?.subscriptionEndHour ?? 20
  const currentHour = getCurrentISTHour()

  // Validate subscription window only if starting today
  if (targetStartDate === today) {
    if (currentHour < startHour) {
      return sendError(res, {
        message: `Subscription can only be purchased from ${startHour}:00 AM onwards`,
        statusCode: HTTP_STATUS.BAD_REQUEST,
      })
    }
    if (currentHour >= endHour) {
      return sendError(res, {
        message: `Subscription window has closed for today. It was valid until ${endHour}:00 PM`,
        statusCode: HTTP_STATUS.BAD_REQUEST,
      })
    }
  }

  const amountInPaise = price * 100

  const options = {
    amount: amountInPaise,
    currency: 'INR',
    receipt: `receipt_sub_${Date.now()}`,
    notes: {
      userId: labour.id.toString(),
      type: 'labour_subscription',
      date: targetStartDate,
      planId: planId || '',
    },
  }

  const razorpay = getRazorpayInstance()
  const order = await razorpay.orders.create(options)
  return sendSuccess(res, {
    data: {
      order,
      keyId: process.env.RAZORPAY_KEY_ID,
      price,
      durationDays,
      planId,
      startDate: targetStartDate
    },
  })
})

/**
 * POST /user-subscriptions/verify
 * Verify Razorpay payment and activate subscription
 */
export const verifyRazorpayPayment = asyncHandler(async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body
  const today = getTodayIST()

  const generatedSignature = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex')

  if (generatedSignature !== razorpay_signature) {
    return sendError(res, { message: 'Payment verification failed', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  // The same payment must not activate twice
  const processed = await UserSubscription.findOne({ transactionId: razorpay_payment_id })
  if (processed) {
    return sendSuccess(res, { message: 'Payment already processed', data: { subscription: processed } })
  }

  // The plan comes from the order we created, never from what the browser sends
  const order = await getRazorpayInstance().orders.fetch(razorpay_order_id)
  if (order.notes?.userId !== req.user.id.toString()) {
    return sendError(res, { message: 'This payment belongs to another account', statusCode: HTTP_STATUS.FORBIDDEN })
  }
  const notedPlanId = order.notes.planId
  // Orders created before planId was stored in notes fall back to the body, checked against the amount
  const planId = (notedPlanId === undefined ? req.body.planId : notedPlanId) || undefined

  let durationDays = 1
  let price = order.amount / 100
  if (planId) {
    const plan = await SubscriptionPlan.findById(planId)
    if (!plan || (notedPlanId === undefined && Math.round(plan.price * 100) !== order.amount)) {
      return sendError(res, {
        message: 'Plan no longer matches this payment. Contact support.',
        statusCode: HTTP_STATUS.BAD_REQUEST,
      })
    }
    if (plan.planType === 'TIMED') {
      return activateTimedSubscription(res, {
        labourId: req.user.id,
        plan,
        amountPaid: price,
        paymentId: razorpay_payment_id,
      })
    }
    durationDays = plan.durationDays
  }

  // Find if there is an active subscription
  const existing = await UserSubscription.findOne({ 
    labour: req.user.id, 
    status: 'active',
    ...DURATION_ONLY,
    endDate: { $gte: today }
  }).sort({ endDate: -1 })

  let startDateStr = today
  if (existing && existing.endDate && existing.endDate >= today) {
    const nextDay = new Date(existing.endDate)
    nextDay.setDate(nextDay.getDate() + 1)
    startDateStr = nextDay.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  }

  const startD = new Date(startDateStr)
  const endD = new Date(startD)
  endD.setDate(startD.getDate() + (durationDays - 1))
  const endDateStr = endD.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

  const subscription = await UserSubscription.create({
    labour: req.user.id,
    date: startDateStr,
    endDate: endDateStr,
    durationDays,
    planId,
    amountPaid: price,
    status: 'active',
    transactionId: razorpay_payment_id,
    subscriptionStartHour: 8,
    subscriptionEndHour: 20,
  })

  return sendSuccess(res, { message: 'Subscription purchased successfully', data: { subscription } })
})

/**
 * GET /user-subscriptions/check-access
 * Check if the current labour can access the marketplace
 * Used by frontend to gate dashboard access
 */
export const checkLabourAccess = asyncHandler(async (req, res) => {
  const labour = req.user
  const settings = await SystemSetting.findOne({ configKey: 'master_config' })

  const isSubscriptionEnabled = settings?.isUserSubscriptionEnabled ?? true
  const startHour = settings?.subscriptionStartHour ?? 8
  const endHour = settings?.subscriptionEndHour ?? 20
  const currentHour = getCurrentISTHour()

  // 1. Check KYC
  if (labour.labourProfile?.kycStatus !== KYC_STATUS.VERIFIED) {
    return sendSuccess(res, {
      data: {
        hasAccess: false,
        reason: 'kyc_pending',
        message: 'KYC approval required',
      },
    })
  }

  // A running timed slot gives access for exactly the admin's hours
  const timedSubscription = await findActiveTimedSubscription(labour.id)
  if (timedSubscription) {
    return sendSuccess(res, {
      data: {
        hasAccess: true,
        reason: 'subscription_active',
        message: 'Timed slot active',
        withinWindow: true,
        subscription: timedSubscription,
      },
    })
  }

  // 2. Check free trial
  const trialEndsAt = labour.labourProfile?.trialEndsAt
  const now = new Date()
  if (trialEndsAt && new Date(trialEndsAt) > now) {
    return sendSuccess(res, {
      data: {
        hasAccess: true,
        reason: 'free_trial',
        message: 'Free trial active',
        trialEndsAt,
        daysRemaining: Math.ceil((new Date(trialEndsAt) - now) / (1000 * 60 * 60 * 24)),
      },
    })
  }

  // 3. If subscription is disabled globally, allow access
  if (!isSubscriptionEnabled) {
    return sendSuccess(res, {
      data: {
        hasAccess: true,
        reason: 'subscription_disabled',
        message: 'Subscription feature is not active',
      },
    })
  }

  // 4. Check today's subscription
  const today = getTodayIST()
  const subscription = await UserSubscription.findOne({ 
    labour: labour.id, 
    status: 'active',
    ...DURATION_ONLY,
    date: { $lte: today },
    endDate: { $gte: today }
  })

  if (subscription) {
    const withinWindow = currentHour >= startHour && currentHour < endHour
    return sendSuccess(res, {
      data: {
        hasAccess: true,
        reason: 'subscription_active',
        message: withinWindow ? 'Subscription active and within window' : 'Subscription active but outside window',
        withinWindow,
        subscription,
        startHour,
        endHour,
      },
    })
  }

  // 5. No access — trial ended, no subscription
  return sendSuccess(res, {
    data: {
      hasAccess: false,
      reason: 'subscription_required',
      message: 'Daily subscription required',
      startHour,
      endHour,
      price: settings?.dailySubscriptionPrice || 19,
      canPurchaseNow: currentHour >= startHour && currentHour < endHour,
    },
  })
})

export const getActiveSubscriptionPlans = asyncHandler(async (req, res) => {
  const all = await SubscriptionPlan.find({ isActive: true }).sort({ startAt: 1, durationDays: 1 }).lean()
  const now = new Date()
  // Timed slots disappear once their sales close
  const plans = all
    .filter((plan) => plan.planType !== 'TIMED' || now < getSalesCloseAt(plan))
    .map((plan) => (plan.planType === 'TIMED' ? { ...plan, salesCloseAt: getSalesCloseAt(plan) } : plan))
  return sendSuccess(res, { data: { plans } })
})
