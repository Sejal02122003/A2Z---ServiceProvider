import mongoose from 'mongoose'
import { REFERRAL_PAYMENT_METHODS } from '../utils/referralRules.js'

const amount = { type: Number, default: 0, min: 0 }

const programSchema = (enabled) =>
  new mongoose.Schema(
    {
      enabled: { type: Boolean, default: enabled },
      referrerAmount: amount,
      refereeAmount: amount,
      minOrderAmount: amount,
      requiredOrders: { type: Number, default: 1, min: 1 },
      validityDays: { type: Number, default: 30, min: 0 }, // 0 = never expires
      holdDays: { type: Number, default: 0, min: 0 },
      maxRewardsPerReferrer: { type: Number, default: 0, min: 0 }, // 0 = unlimited
      maxRewardsPerReferrerPerMonth: { type: Number, default: 0, min: 0 },
      paymentMethods: {
        type: [{ type: String, enum: REFERRAL_PAYMENT_METHODS }],
        default: () => [...REFERRAL_PAYMENT_METHODS],
      },
      blockSameParty: { type: Boolean, default: true },
    },
    { _id: false },
  )

const referralSettingSchema = new mongoose.Schema(
  {
    configKey: { type: String, required: true, unique: true, default: 'referral_config' },
    enabled: { type: Boolean, default: false }, // master switch
    programs: {
      C2C: { type: programSchema(true), default: () => ({}) },
      P2P: { type: programSchema(true), default: () => ({}) },
      P2C: { type: programSchema(false), default: () => ({}) },
      C2P: { type: programSchema(false), default: () => ({}) },
    },
    totalBudget: amount, // 0 = unlimited
    spentBudget: amount,
    // How long after signup a code can still be typed in (only before the first order)
    lateApplyDays: { type: Number, default: 7, min: 0 },
    shareMessage: {
      type: String,
      trim: true,
      maxlength: 500,
      default: 'Join A2Z with my referral code {code}: {link}',
    },
    termsText: { type: String, trim: true, maxlength: 4000, default: '' },
    auditLog: [
      {
        performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        timestamp: { type: Date, default: Date.now },
        oldValues: { type: mongoose.Schema.Types.Mixed },
        newValues: { type: mongoose.Schema.Types.Mixed },
      },
    ],
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
)

export const ReferralSetting = mongoose.model('ReferralSetting', referralSettingSchema)
