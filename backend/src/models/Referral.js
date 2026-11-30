import mongoose from 'mongoose'
import { REFERRAL_PROGRAMS, REFERRAL_STATUS } from '../utils/referralRules.js'

const rewardSchema = new mongoose.Schema(
  {
    amount: { type: Number, default: 0 },
    status: { type: String, enum: ['PENDING', 'CREDITED', 'SKIPPED', 'REVERSED'], default: 'PENDING' },
    skipReason: String,
    walletTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction' },
    creditedAt: Date,
    reversalTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction' },
    unrecoveredAmount: { type: Number, default: 0 },
  },
  { _id: false },
)

const referralSchema = new mongoose.Schema(
  {
    referrerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // One referral per account and per phone number, ever (survives account deletion)
    refereeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    refereePhoneHash: { type: String, required: true, unique: true },
    program: { type: String, enum: REFERRAL_PROGRAMS, required: true, index: true },
    codeUsed: { type: String, required: true },
    status: { type: String, enum: Object.values(REFERRAL_STATUS), default: REFERRAL_STATUS.PENDING, index: true },
    // Amounts and rules promised at signup; later admin edits do not change them
    rulesSnapshot: { type: mongoose.Schema.Types.Mixed, required: true },
    expiresAt: Date,
    holdUntil: Date,
    qualifyingBookingIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Booking', index: true }],
    reviewApproved: { type: Boolean, default: false },
    fraudFlags: { type: [String], default: [] },
    rejectionReason: String,
    rewards: {
      referrer: { type: rewardSchema, default: () => ({}) },
      referee: { type: rewardSchema, default: () => ({}) },
    },
    rewardedAt: Date,
    lastCheckedAt: { type: Date, index: true },
    history: [
      {
        from: String,
        to: String,
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // empty = system
        reason: String,
        at: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true },
)

referralSchema.index({ referrerId: 1, createdAt: -1 })

export const Referral = mongoose.model('Referral', referralSchema)
