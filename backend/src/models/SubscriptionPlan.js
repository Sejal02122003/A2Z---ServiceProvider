import mongoose from 'mongoose'

const subscriptionPlanSchema = new mongoose.Schema({
  name: { type: String, required: true },
  // DURATION: lasts N days from purchase. TIMED: one fixed slot set by admin (startAt - endAt).
  planType: { type: String, enum: ['DURATION', 'TIMED'], default: 'DURATION' },
  durationDays: { type: Number, required: function () { return this.planType !== 'TIMED' } },
  startAt: { type: Date },
  endAt: { type: Date },
  // TIMED only: sales close this many minutes before startAt
  cutoffMinutes: { type: Number, default: 0, min: 0 },
  price: { type: Number, required: true },
  features: { type: [String], default: [] },
  isActive: { type: Boolean, default: true },
}, {
  timestamps: true
})

export const SubscriptionPlan = mongoose.model('SubscriptionPlan', subscriptionPlanSchema)
