import { UserSubscription } from '../models/UserSubscription.js'

/** Matches daily / multi-day subscriptions, including old records that have no planType */
export const DURATION_ONLY = { planType: { $ne: 'TIMED' } }

export const toISTDate = (date) => new Date(date).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** Moment after which a timed plan can no longer be bought */
export const getSalesCloseAt = (plan) =>
  new Date(new Date(plan.startAt).getTime() - (plan.cutoffMinutes || 0) * 60 * 1000)

/** Timed slot that is running right now */
export function findActiveTimedSubscription(labourId, now = new Date()) {
  return UserSubscription.findOne({
    labour: labourId,
    planType: 'TIMED',
    status: 'active',
    startAt: { $lte: now },
    endAt: { $gt: now },
  })
}

/** Daily / multi-day subscription covering today (IST). Operating hours are checked by the caller. */
export function findActiveDurationSubscription(labourId) {
  const today = toISTDate(new Date())
  return UserSubscription.findOne({
    labour: labourId,
    status: 'active',
    ...DURATION_ONLY,
    date: { $lte: today },
    endDate: { $gte: today },
  })
}

export async function findActiveSubscription(labourId) {
  return (await findActiveTimedSubscription(labourId)) || findActiveDurationSubscription(labourId)
}

export function findOverlappingTimedSubscription(labourId, startAt, endAt) {
  return UserSubscription.findOne({
    labour: labourId,
    planType: 'TIMED',
    status: 'active',
    startAt: { $lt: endAt },
    endAt: { $gt: startAt },
  })
}
