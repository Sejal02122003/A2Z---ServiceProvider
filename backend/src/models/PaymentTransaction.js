import mongoose from 'mongoose'

const paymentTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      index: true,
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Invoice',
      index: true,
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SubscriptionPlan',
      index: true,
    },
    requestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkforceRequest',
      index: true,
    },
    finalChanceRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FinalChanceRequest',
      index: true,
    },
    cancellationPenaltyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BookingCancellationPenalty',
      index: true,
    },
    policyCycleId: {
      type: String,
      trim: true,
      index: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
    },
    razorpayPaymentId: {
      type: String,
    },
    razorpaySignature: {
      type: String,
    },
    amount: {
      type: Number,
      required: true,
    },
    currency: {
      type: String,
      default: 'INR',
    },
    status: {
      type: String,
      enum: ['CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED'],
      default: 'CREATED',
    },
    purpose: {
      type: String,
      enum: ['BOOKING', 'WALLET_CLEARANCE', 'INVOICE', 'SUBSCRIPTION', 'WORKFORCE_REQUEST', 'TRIAL_PENALTY', 'WALLET_TOPUP', 'CANCELLATION_PENALTY', 'WELCOME_KIT'],
      required: true,
    },
  },
  { timestamps: true }
)

export const PaymentTransaction = mongoose.model('PaymentTransaction', paymentTransactionSchema)
