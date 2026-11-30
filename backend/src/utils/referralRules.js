/**
 * Pure referral rules: no database, no imports. Everything that decides whether an order may pay a
 * referral reward lives here so it can be tested on its own (scripts/testReferralRules.js).
 */

export const REFERRAL_PROGRAMS = ['C2C', 'P2P', 'P2C', 'C2P']
export const REFERRAL_PAYMENT_METHODS = ['CASH', 'ONLINE', 'WALLET']

export const REFERRAL_STATUS = {
  PENDING: 'PENDING',
  UNDER_REVIEW: 'UNDER_REVIEW',
  QUALIFIED: 'QUALIFIED',
  REWARDED: 'REWARDED',
  EXPIRED: 'EXPIRED',
  REJECTED: 'REJECTED',
  REVERSED: 'REVERSED',
}

const MIN_JOB_DURATION_MS = 5 * 60 * 1000
const idOf = (v) => (v ? String(typeof v === 'object' && v._id ? v._id : v) : '')

/** 'C' for customers, 'P' for service providers (labour and contractor), null for admins */
export function referralSide(role) {
  if (role === 'customer') return 'C'
  if (role === 'labour' || role === 'contractor') return 'P'
  return null
}

/** Program code reads referrer-to-new-account, e.g. P2C = a provider referred a customer */
export function referralProgramFor(referrerRole, refereeRole) {
  const from = referralSide(referrerRole)
  const to = referralSide(refereeRole)
  return from && to ? `${from}2${to}` : null
}

/** True when the new account in this program is a service provider (its "order" is a job it performs) */
export function isProviderReferee(program) {
  return String(program).endsWith('2P')
}

export function providerIdsOf(booking) {
  const ids = [booking?.laborId, booking?.acceptedLabourId]
  const assignments = booking?.assignments || []
  if (assignments.length > 0) {
    assignments.filter((a) => a.status !== 'CANCELLED').forEach((a) => ids.push(a.labourId))
  } else {
    ids.push(...(booking?.acceptedLabourIds || []))
  }
  return [...new Set(ids.map(idOf).filter(Boolean))]
}

/** Did the referred provider actually do this job? */
function providerPerformed(booking, providerId) {
  const mine = (booking.assignments || []).filter((a) => idOf(a.labourId) === providerId)
  if ((booking.assignments || []).length > 0) return mine.some((a) => a.status === 'COMPLETED')
  return idOf(booking.laborId) === providerId || idOf(booking.acceptedLabourId) === providerId
}

/** Value of the work actually completed (cancelled items of a multi-service booking do not count) */
export function referralOrderValue(booking) {
  const items = booking?.multiServiceBooking?.items
  if (booking?.multiServiceBooking?.isMultiService && Array.isArray(items) && items.length > 0) {
    return items
      .filter((it) => it.status !== 'CANCELLED')
      .reduce((sum, it) => sum + (Number(it.itemTotal) || 0), 0)
  }
  return Number(booking?.basePrice) || 0
}

/** The order is finished and the money has been received */
export function isOrderSuccessful(booking) {
  return Boolean(booking) && booking.status === 'COMPLETED' && booking.paymentStatus === 'PAID'
}

/** The order can no longer count: it was cancelled, refunded or removed */
export function isOrderUndone(booking) {
  return !booking || ['CANCELLED', 'REFUNDED', 'FAILED'].includes(booking.status) || booking.paymentStatus === 'REFUNDED'
}

const verifiedActor = (actor) => ['PROVIDER', 'ADMIN'].includes(actor?.role)

function jobWasTooFast(booking) {
  const spans = (booking.assignments || []).length > 0
    ? booking.assignments.filter((a) => a.status === 'COMPLETED')
    : [booking]
  return spans.some((s) => {
    if (!s.startedAt || !s.completedAt) return false
    return new Date(s.completedAt).getTime() - new Date(s.startedAt).getTime() < MIN_JOB_DURATION_MS
  })
}

/**
 * Check one booking against one referral.
 *
 * `ok: false` is a hard failure that nobody can override.
 * `flags` are suspicious signs: the order is real enough to count, but an admin must approve it first.
 */
export function checkReferralBooking({ booking, referral }) {
  const rules = referral.rulesSnapshot || {}
  const refereeId = idOf(referral.refereeId)
  const referrerId = idOf(referral.referrerId)
  const fail = (reason) => ({ ok: false, reason, flags: [] })

  if (!booking) return fail('BOOKING_NOT_FOUND')
  if (booking.status !== 'COMPLETED') return fail('ORDER_NOT_COMPLETED')
  if (booking.paymentStatus !== 'PAID') return fail('ORDER_NOT_PAID')
  if (Number(booking.paymentShortfall || 0) > 1) return fail('PAYMENT_SHORT')

  const placedAt = new Date(booking.createdAt).getTime()
  if (placedAt < new Date(referral.createdAt).getTime()) return fail('ORDER_BEFORE_REFERRAL')
  if (referral.expiresAt && placedAt > new Date(referral.expiresAt).getTime()) return fail('ORDER_AFTER_EXPIRY')

  if (referralOrderValue(booking) < Number(rules.minOrderAmount || 0)) return fail('BELOW_MINIMUM_ORDER')

  const methods = rules.paymentMethods?.length ? rules.paymentMethods : REFERRAL_PAYMENT_METHODS
  if (!methods.includes(booking.paymentMethod)) return fail('PAYMENT_METHOD_NOT_ELIGIBLE')

  const customerId = idOf(booking.userId)
  const providers = providerIdsOf(booking)

  if (isProviderReferee(referral.program)) {
    if (!providerPerformed(booking, refereeId)) return fail('REFEREE_DID_NOT_PERFORM')
    if (customerId === refereeId) return fail('SELF_DEALING')
    if (rules.blockSameParty !== false && customerId === referrerId) return fail('SELF_DEALING')
  } else {
    if (customerId !== refereeId) return fail('REFEREE_NOT_CUSTOMER')
    if (providers.length === 0) return fail('NO_PROVIDER')
    if (providers.includes(refereeId)) return fail('SELF_DEALING')
    if (rules.blockSameParty !== false && providers.includes(referrerId)) return fail('SELF_DEALING')
  }

  const flags = []
  if (!verifiedActor(booking.completedBy)) flags.push('COMPLETION_NOT_VERIFIED')
  if (booking.paymentMethod === 'CASH' && !verifiedActor(booking.cashConfirmedBy)) {
    flags.push('CASH_NOT_CONFIRMED_BY_PROVIDER')
  }
  if (jobWasTooFast(booking)) flags.push('COMPLETED_TOO_FAST')

  return { ok: true, reason: null, flags }
}

/**
 * Decide what a pending referral should become from all its bookings.
 * Returns { decision: 'QUALIFY' | 'REVIEW' | 'WAIT', bookingIds, flags }
 */
export function decideReferral({ bookings, referral, referralFlags = [] }) {
  const required = Math.max(1, Number(referral.rulesSnapshot?.requiredOrders) || 1)
  const passed = [...(bookings || [])]
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((booking) => ({ id: idOf(booking._id), ...checkReferralBooking({ booking, referral }) }))
    .filter((r) => r.ok)

  if (passed.length < required) return { decision: 'WAIT', bookingIds: [], flags: [] }

  const clean = passed.filter((r) => r.flags.length === 0)
  const approved = Boolean(referral.reviewApproved)
  const chosen = (approved || clean.length < required ? passed : clean).slice(0, required)
  const flags = [...new Set([...referralFlags, ...chosen.flatMap((r) => r.flags)])]

  return {
    decision: flags.length > 0 && !approved ? 'REVIEW' : 'QUALIFY',
    bookingIds: chosen.map((r) => r.id),
    flags,
  }
}

// Platform charges taken out of a provider wallet. Referral money is used up by these first.
const CHARGE_CONTEXTS = [
  'CASH_BOOKING_SETTLEMENT',
  'BOOKING_COMMISSION_SETTLEMENT',
  'COMMISSION_DEDUCTION',
  'PLATFORM_FEE_DEDUCTION',
  'GST_DEDUCTION',
  'PENALTY',
]
const SETTLEMENT_CONTEXTS = ['CASH_BOOKING_SETTLEMENT', 'BOOKING_COMMISSION_SETTLEMENT']
export const REFERRAL_LEDGER_CONTEXTS = ['REFERRAL_BONUS', 'REFERRAL_REVERSAL', ...CHARGE_CONTEXTS]

/**
 * Referral money still sitting in a provider wallet, which cannot be withdrawn.
 * Replays the ledger oldest-first: rewards add to it; reversals and platform charges consume it.
 */
export function lockedReferralAmount(transactions) {
  return [...(transactions || [])]
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .reduce((locked, tx) => {
      if (tx.context === 'REFERRAL_BONUS') return locked + (Number(tx.amount) || 0)
      if (tx.context === 'REFERRAL_REVERSAL') return Math.max(0, locked - (Number(tx.amount) || 0))
      if (CHARGE_CONTEXTS.includes(tx.context) && tx.type === 'DEBIT') {
        // Settlements may take less than billed (the rest becomes dues), so use what actually left
        const taken = SETTLEMENT_CONTEXTS.includes(tx.context)
          ? Number(tx.chargesBreakdown?.totalDeducted) || 0
          : Number(tx.amount) || 0
        return Math.max(0, locked - taken)
      }
      return locked
    }, 0)
}
