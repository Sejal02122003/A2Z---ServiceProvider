import crypto from 'crypto'
import mongoose from 'mongoose'
import { Booking } from '../models/Booking.js'
import { Referral } from '../models/Referral.js'
import { ReferralSetting } from '../models/ReferralSetting.js'
import { User } from '../models/User.js'
import { Wallet } from '../models/Wallet.js'
import { WalletTransaction } from '../models/WalletTransaction.js'
import { KYC_STATUS } from '../constants/roles.js'
import {
  REFERRAL_LEDGER_CONTEXTS,
  REFERRAL_PAYMENT_METHODS,
  REFERRAL_PROGRAMS,
  REFERRAL_STATUS as STATUS,
  decideReferral,
  isOrderSuccessful,
  isOrderUndone,
  isProviderReferee,
  lockedReferralAmount,
  providerIdsOf,
  referralProgramFor,
  referralSide,
} from '../utils/referralRules.js'

const CONFIG_KEY = 'referral_config'
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O/1/I
const CODE_LENGTH = 8
const DAY_MS = 24 * 60 * 60 * 1000
const HIGH_VELOCITY_PER_DAY = 10
const REPEATED_PROVIDER_LIMIT = 3

export class ReferralError extends Error {
  constructor(message, code = 'REFERRAL_ERROR', statusCode = 400) {
    super(message)
    this.code = code
    this.statusCode = statusCode
  }
}

/** Thrown inside the credit transaction to roll everything back for a known reason */
class CreditAbort extends Error {}

const idOf = (v) => String(v?._id || v || '')
const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)
const phoneHash = (phone) => crypto.createHash('sha256').update(String(phone)).digest('hex')
const historyEntry = (from, to, reason, by) => ({ from, to, reason, by, at: new Date() })

// ─── Settings ────────────────────────────────────────────────────────────────

export async function getReferralSettings() {
  return ReferralSetting.findOneAndUpdate(
    { configKey: CONFIG_KEY },
    { $setOnInsert: { configKey: CONFIG_KEY } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  )
}

const NUMBER_FIELDS = [
  'referrerAmount',
  'refereeAmount',
  'minOrderAmount',
  'requiredOrders',
  'validityDays',
  'holdDays',
  'maxRewardsPerReferrerPerMonth',
]
const WHOLE_NUMBER_FIELDS = ['requiredOrders', 'validityDays', 'holdDays', 'maxRewardsPerReferrerPerMonth']

function readNumber(value, label, { min = 0, max = 10000000, whole = false } = {}) {
  const n = Number(value)
  if (value === '' || value === null || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) {
    throw new ReferralError(`${label} must be ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}`, 'INVALID_SETTING')
  }
  return n
}

/** Admin changes to amounts and rules. Applies to referrals created from now on. */
export async function updateReferralSettings(data = {}, adminUserId) {
  const settings = await getReferralSettings()
  const before = settings.toObject()
  delete before.auditLog

  if (data.enabled !== undefined) settings.enabled = Boolean(data.enabled)
  if (data.totalBudget !== undefined) settings.totalBudget = readNumber(data.totalBudget, 'Total budget')
  if (data.lateApplyDays !== undefined) {
    settings.lateApplyDays = readNumber(data.lateApplyDays, 'Late code window (days)', { max: 365, whole: true })
  }
  if (data.shareMessage !== undefined) settings.shareMessage = String(data.shareMessage).trim()
  if (data.termsText !== undefined) settings.termsText = String(data.termsText).trim()

  for (const key of REFERRAL_PROGRAMS) {
    const patch = data.programs?.[key]
    if (!patch) continue
    const program = settings.programs[key]
    if (patch.enabled !== undefined) program.enabled = Boolean(patch.enabled)
    if (patch.blockSameParty !== undefined) program.blockSameParty = Boolean(patch.blockSameParty)
    for (const field of NUMBER_FIELDS) {
      if (patch[field] === undefined) continue
      program[field] = readNumber(patch[field], `${key} ${field}`, {
        min: field === 'requiredOrders' ? 1 : 0,
        whole: WHOLE_NUMBER_FIELDS.includes(field),
      })
    }
    if (patch.paymentMethods !== undefined) {
      const methods = [].concat(patch.paymentMethods).filter((m) => REFERRAL_PAYMENT_METHODS.includes(m))
      if (methods.length === 0) throw new ReferralError(`${key} needs at least one payment method`, 'INVALID_SETTING')
      program.paymentMethods = methods
    }
  }

  settings.updatedBy = adminUserId
  const after = settings.toObject()
  delete after.auditLog
  settings.auditLog.push({ performedBy: adminUserId, oldValues: before, newValues: after })
  if (settings.auditLog.length > 100) settings.auditLog.splice(0, settings.auditLog.length - 100)
  await settings.save()
  return settings
}

// ─── Codes and signup ────────────────────────────────────────────────────────

const randomCode = () =>
  Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('')

export async function ensureReferralCode(user) {
  if (user.referralCode) return user.referralCode
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const updated = await User.findOneAndUpdate(
        { _id: user._id, referralCode: { $exists: false } },
        { $set: { referralCode: randomCode() } },
        { new: true },
      ).select('referralCode')
      const code = updated?.referralCode || (await User.findById(user._id).select('referralCode'))?.referralCode
      if (code) return code
    } catch (err) {
      if (err.code !== 11000) throw err
    }
  }
  throw new ReferralError('Could not create a referral code. Please try again.', 'CODE_FAILED', 500)
}

/** Find the referrer and the program that would apply if `refereeRole` used this code */
async function resolveCode(code, refereeRole) {
  const settings = await getReferralSettings()
  if (!settings.enabled) throw new ReferralError('Referrals are not available right now', 'REFERRAL_DISABLED')

  const clean = normalizeCode(code)
  const referrer = clean ? await User.findOne({ referralCode: clean }) : null
  if (!referrer || !referrer.isActive || referrer.referralBlocked) {
    throw new ReferralError('This referral code is not valid', 'INVALID_CODE')
  }
  const program = referralProgramFor(referrer.role, refereeRole)
  if (!program || !settings.programs[program]?.enabled) {
    throw new ReferralError('This referral code does not apply to this type of account', 'PROGRAM_UNAVAILABLE')
  }
  return { settings, referrer, program, code: clean }
}

async function createReferral(user, code) {
  const { settings, referrer, program, code: clean } = await resolveCode(code, user.role)
  if (idOf(referrer) === idOf(user) || referrer.phone === user.phone) {
    throw new ReferralError('You cannot use your own referral code', 'SELF_REFERRAL')
  }
  const rules = settings.programs[program].toObject()
  const now = new Date()
  try {
    return await Referral.create({
      referrerId: referrer._id,
      refereeId: user._id,
      refereePhoneHash: phoneHash(user.phone),
      program,
      codeUsed: clean,
      rulesSnapshot: rules,
      expiresAt: rules.validityDays > 0 ? new Date(now.getTime() + rules.validityDays * DAY_MS) : undefined,
      history: [historyEntry(null, STATUS.PENDING, 'Signed up with referral code')],
    })
  } catch (err) {
    if (err.code === 11000) throw new ReferralError('A referral code was already used for this account', 'ALREADY_REFERRED', 409)
    throw err
  }
}

/** Called right after a new account is created. Never throws: a bad code must not block signup. */
export async function attachReferralAtSignup(user, code) {
  if (!normalizeCode(code)) return null
  try {
    await createReferral(user, code)
    return { applied: true, message: 'Referral code applied. Your reward arrives after your first successful order.' }
  } catch (err) {
    if (!(err instanceof ReferralError)) console.error('[REFERRAL] Could not attach referral at signup:', err)
    return { applied: false, message: err instanceof ReferralError ? err.message : 'Referral code could not be applied' }
  }
}

async function bookingCountFor(userId) {
  return Booking.countDocuments({
    $or: [{ userId }, { laborId: userId }, { acceptedLabourIds: userId }, { 'assignments.labourId': userId }],
  })
}

export async function canApplyLateCode(user, settings) {
  if (!settings.enabled || !referralSide(user.role)) return false
  if (Date.now() - new Date(user.createdAt).getTime() > settings.lateApplyDays * DAY_MS) return false
  const existing = await Referral.exists({ $or: [{ refereeId: user._id }, { refereePhoneHash: phoneHash(user.phone) }] })
  return !existing && (await bookingCountFor(user._id)) === 0
}

/** For people who signed up without the link (for example after installing the app from a store) */
export async function applyLateCode(user, code) {
  const settings = await getReferralSettings()
  if (!(await canApplyLateCode(user, settings))) {
    throw new ReferralError('A referral code can only be added soon after signup and before your first order', 'NOT_ELIGIBLE')
  }
  return createReferral(user, code)
}

export async function previewCode(code, portal) {
  const refereeRole = portal === 'labours' ? 'labour' : 'customer'
  const { settings, referrer, program } = await resolveCode(code, refereeRole)
  const rules = settings.programs[program]
  return {
    referrerName: String(referrer.fullName || 'A friend').split(/\s+/)[0],
    rewardAmount: rules.refereeAmount,
    minOrderAmount: rules.minOrderAmount,
    requiredOrders: rules.requiredOrders,
  }
}

// ─── Evaluation ──────────────────────────────────────────────────────────────

async function refereeBookings(referral) {
  const id = referral.refereeId
  const who = isProviderReferee(referral.program)
    ? { $or: [{ laborId: id }, { acceptedLabourId: id }, { 'assignments.labourId': id }] }
    : { userId: id }
  return Booking.find({ ...who, createdAt: { $gte: referral.createdAt } }).sort({ createdAt: 1 }).limit(200).lean()
}

const isKycVerified = (user) =>
  [user.labourProfile?.kycStatus, user.contractorProfile?.kycStatus].includes(KYC_STATUS.VERIFIED)

// Current tokens can never overlap (a device belongs to one account at a time), so use the
// device history to spot two accounts that were used on the same phone.
const pushTokens = (user) => [
  ...(user.fcmTokens || []),
  ...(user.fcmTokenMobile || []),
  ...(user.knownDeviceTokens || []),
]

/** Suspicious signs about the two accounts and the order. Any flag sends the referral to review. */
async function accountFlags(referral, referrer, referee, bookings) {
  const flags = []
  const referrerTokens = new Set(pushTokens(referrer))
  if (pushTokens(referee).some((t) => referrerTokens.has(t))) flags.push('SHARED_DEVICE')

  const created = new Date(referral.createdAt).getTime()
  const nearby = await Referral.countDocuments({
    referrerId: referral.referrerId,
    createdAt: { $gte: new Date(created - DAY_MS / 2), $lte: new Date(created + DAY_MS / 2) },
  })
  if (nearby > HIGH_VELOCITY_PER_DAY) flags.push('HIGH_VELOCITY')

  if (!isProviderReferee(referral.program)) {
    const home = [referrer.savedAddress?.text, ...(referrer.savedAddresses || []).map((a) => a.locationText)]
      .map((t) => String(t || '').trim().toLowerCase())
      .filter(Boolean)
    if (bookings.some((b) => home.includes(String(b.address?.locationText || '').trim().toLowerCase()))) {
      flags.push('SAME_ADDRESS')
    }

    // The same provider serving many of one referrer's referrals suggests they work together
    const others = await Referral.find({
      referrerId: referral.referrerId,
      _id: { $ne: referral._id },
      status: { $in: [STATUS.QUALIFIED, STATUS.REWARDED] },
    }).select('qualifyingBookingIds').lean()
    const otherBookings = await Booking.find({ _id: { $in: others.flatMap((r) => r.qualifyingBookingIds) } })
      .select('laborId acceptedLabourId acceptedLabourIds assignments')
      .lean()
    const mine = new Set(bookings.filter(isOrderSuccessful).flatMap(providerIdsOf))
    const repeated = [...mine].some(
      (providerId) => otherBookings.filter((b) => providerIdsOf(b).includes(providerId)).length >= REPEATED_PROVIDER_LIMIT,
    )
    if (repeated) flags.push('REPEATED_PROVIDER')
  }

  return flags
}

/** Move a pending referral forward if its orders now qualify it. Safe to call any number of times. */
export async function evaluateReferral(referralId) {
  const referral = await Referral.findById(referralId)
  if (!referral) return null
  if (referral.status === STATUS.QUALIFIED) return creditReferral(referral._id)
  if (referral.status !== STATUS.PENDING) return referral

  referral.lastCheckedAt = new Date()
  await Referral.updateOne({ _id: referral._id }, { $set: { lastCheckedAt: referral.lastCheckedAt } })

  const settings = await getReferralSettings()
  if (!settings.enabled || !settings.programs[referral.program]?.enabled) return referral

  const [referrer, referee] = await Promise.all([
    User.findById(referral.referrerId).select('+knownDeviceTokens'),
    User.findById(referral.refereeId).select('+knownDeviceTokens'),
  ])
  if (!referrer?.isActive || !referee?.isActive) return referral
  if (isProviderReferee(referral.program) && !isKycVerified(referee)) return referral

  const bookings = await refereeBookings(referral)
  const plain = referral.toObject()
  // Cheap check first; the account checks only matter once an order qualifies
  if (decideReferral({ bookings, referral: plain }).decision === 'WAIT') return referral

  const referralFlags = await accountFlags(referral, referrer, referee, bookings)
  const { decision, bookingIds, flags } = decideReferral({ bookings, referral: plain, referralFlags })

  const nextStatus = decision === 'REVIEW' ? STATUS.UNDER_REVIEW : STATUS.QUALIFIED
  const holdDays = Number(referral.rulesSnapshot.holdDays) || 0
  const updated = await Referral.findOneAndUpdate(
    { _id: referral._id, status: STATUS.PENDING },
    {
      $set: {
        status: nextStatus,
        qualifyingBookingIds: bookingIds,
        fraudFlags: flags,
        holdUntil: new Date(Date.now() + holdDays * DAY_MS),
      },
      $push: {
        history: historyEntry(STATUS.PENDING, nextStatus, flags.length ? `Flags: ${flags.join(', ')}` : 'Order completed and paid'),
      },
    },
    { new: true },
  )
  if (!updated) return Referral.findById(referral._id)

  if (updated.status === STATUS.UNDER_REVIEW) {
    notifyAdminsOfReview(updated)
    return updated
  }
  return creditReferral(updated._id)
}

// ─── Wallet movements ────────────────────────────────────────────────────────

/**
 * Providers: selfBalance is the source of truth and balance mirrors it.
 * Customers: both fields move together. (Same convention as adminAdjustWallet.)
 */
async function moveWallet({ user, delta, session }) {
  await Wallet.updateOne(
    { userId: user._id },
    { $setOnInsert: { userId: user._id } },
    { upsert: true, session, setDefaultsOnInsert: true },
  )
  const wallet = await Wallet.findOne({ userId: user._id }).session(session)
  const isProvider = referralSide(user.role) === 'P'
  const before = Number((isProvider ? wallet.selfBalance ?? wallet.balance : wallet.balance ?? wallet.selfBalance) || 0)
  // Debits never take the wallet below zero
  const applied = delta >= 0 ? delta : -Math.min(Math.max(0, before), -delta)
  const after = before + applied

  const update = isProvider
    ? { $set: { selfBalance: after, balance: Math.max(0, after) } }
    : { $inc: { balance: applied, selfBalance: applied } }
  await Wallet.updateOne({ _id: wallet._id }, update, { session })

  return { walletId: wallet._id, before, after, applied: Math.abs(applied) }
}

async function writeLedger({ user, referral, side, type, context, amount, move, description, bookingId, extra, session }) {
  const prefix = type === 'CREDIT' ? 'REFERRAL' : 'REFERRAL_REVERSAL'
  const [tx] = await WalletTransaction.create(
    [
      {
        walletId: move.walletId,
        userId: user._id,
        labourId: referralSide(user.role) === 'P' ? user._id : undefined,
        bookingId,
        amount,
        type,
        targetWallet: 'SELF',
        context,
        balanceBefore: move.before,
        balanceAfter: move.after,
        referenceType: 'REFERRAL',
        referenceId: referral._id,
        idempotencyKey: `${prefix}_${referral._id}_${side.toUpperCase()}`,
        description,
        metadata: { referralId: referral._id, program: referral.program, side, ...extra },
        status: 'COMPLETED',
      },
    ],
    { session },
  )
  return tx
}

async function referrerSkipReason(referral, referrer, session) {
  if (!referrer?.isActive) return 'REFERRER_INACTIVE'
  if (referrer.referralBlocked) return 'REFERRER_BLOCKED'

  const monthly = Number(referral.rulesSnapshot?.maxRewardsPerReferrerPerMonth || 0)
  if (monthly > 0) {
    const monthStart = new Date()
    monthStart.setDate(1)
    monthStart.setHours(0, 0, 0, 0)
    const count = await Referral.countDocuments({
      referrerId: referrer._id,
      _id: { $ne: referral._id },
      'rewards.referrer.status': 'CREDITED',
      'rewards.referrer.creditedAt': { $gte: monthStart },
    }).session(session)
    if (count >= monthly) return 'MONTHLY_LIMIT_REACHED'
  }
  return null
}

/** Pay a qualified referral exactly once, only while its orders are still completed and paid */
export async function creditReferral(referralId) {
  const settings = await getReferralSettings()
  if (!settings.enabled) return Referral.findById(referralId)

  const session = await mongoose.startSession()
  let paid = []
  let abortReason = null

  try {
    await session.withTransaction(async () => {
      paid = []
      const now = new Date()
      // Claim first: a second caller finds nothing and does no work
      const referral = await Referral.findOneAndUpdate(
        { _id: referralId, status: STATUS.QUALIFIED, holdUntil: { $lte: now } },
        { $set: { status: STATUS.REWARDED, rewardedAt: now } },
        { new: true, session },
      )
      if (!referral) return
      if (!settings.programs[referral.program]?.enabled) throw new CreditAbort('PROGRAM_DISABLED')

      const bookings = await Booking.find({ _id: { $in: referral.qualifyingBookingIds } }).session(session).lean()
      const required = Math.max(1, Number(referral.rulesSnapshot.requiredOrders) || 1)
      if (bookings.filter(isOrderSuccessful).length < required) throw new CreditAbort('ORDER_NOT_SUCCESSFUL')

      const referrer = await User.findById(referral.referrerId).session(session)
      const referee = await User.findById(referral.refereeId).session(session)
      if (!referee?.isActive) throw new CreditAbort('REFEREE_INACTIVE')

      const shortOrder = String(referral.qualifyingBookingIds[0]).slice(-6).toUpperCase()
      const sides = [
        { side: 'referrer', user: referrer, amount: Number(referral.rulesSnapshot.referrerAmount) || 0 },
        { side: 'referee', user: referee, amount: Number(referral.rulesSnapshot.refereeAmount) || 0 },
      ]
      for (const entry of sides) {
        entry.skip = entry.amount <= 0 ? 'NO_REWARD_CONFIGURED' : null
        if (!entry.skip && entry.side === 'referrer') entry.skip = await referrerSkipReason(referral, entry.user, session)
      }

      const total = sides.reduce((sum, e) => sum + (e.skip ? 0 : e.amount), 0)
      if (total > 0) {
        const reserved = await ReferralSetting.findOneAndUpdate(
          {
            configKey: CONFIG_KEY,
            $or: [{ totalBudget: 0 }, { $expr: { $lte: [{ $add: ['$spentBudget', total] }, '$totalBudget'] } }],
          },
          { $inc: { spentBudget: total } },
          { session, new: true },
        )
        if (!reserved) throw new CreditAbort('BUDGET_EXHAUSTED')
      }

      for (const entry of sides) {
        const reward = referral.rewards[entry.side]
        reward.amount = entry.amount
        if (entry.skip) {
          reward.status = 'SKIPPED'
          reward.skipReason = entry.skip
          continue
        }
        const move = await moveWallet({ user: entry.user, delta: entry.amount, session })
        const tx = await writeLedger({
          user: entry.user,
          referral,
          side: entry.side,
          type: 'CREDIT',
          context: 'REFERRAL_BONUS',
          amount: entry.amount,
          move,
          bookingId: referral.qualifyingBookingIds[0],
          description:
            entry.side === 'referrer'
              ? `Referral reward: your referral completed order #${shortOrder}`
              : `Referral welcome reward for completed order #${shortOrder}`,
          session,
        })
        reward.status = 'CREDITED'
        reward.creditedAt = now
        reward.walletTransactionId = tx._id
        const inc = { 'referralStats.earned': entry.amount }
        if (entry.side === 'referrer') inc['referralStats.rewardedCount'] = 1
        await User.updateOne({ _id: entry.user._id }, { $inc: inc }, { session })
        paid.push({ userId: entry.user._id, role: entry.user.role, amount: entry.amount, balance: move.after })
      }

      referral.history.push(historyEntry(STATUS.QUALIFIED, STATUS.REWARDED, `₹${total} credited`))
      await referral.save({ session })
    })
  } catch (err) {
    if (!(err instanceof CreditAbort)) throw err
    abortReason = err.message
    paid = []
  } finally {
    await session.endSession()
  }

  if (abortReason === 'ORDER_NOT_SUCCESSFUL') {
    await returnToPending(referralId, 'Order is no longer completed and paid')
  } else if (abortReason === 'BUDGET_EXHAUSTED') {
    const held = await Referral.findOneAndUpdate(
      { _id: referralId, status: STATUS.QUALIFIED },
      {
        $set: { status: STATUS.UNDER_REVIEW },
        $addToSet: { fraudFlags: abortReason },
        $push: { history: historyEntry(STATUS.QUALIFIED, STATUS.UNDER_REVIEW, 'Referral budget is used up') },
      },
      { new: true },
    )
    if (held) notifyAdminsOfReview(held)
  }

  paid.forEach((p) => notifyReward(p).catch((err) => console.warn('[REFERRAL] Notification failed:', err.message)))
  return Referral.findById(referralId)
}

async function returnToPending(referralId, reason) {
  const referral = await Referral.findById(referralId)
  if (!referral || ![STATUS.QUALIFIED, STATUS.UNDER_REVIEW].includes(referral.status)) return referral
  referral.history.push(historyEntry(referral.status, STATUS.PENDING, reason))
  referral.status = STATUS.PENDING
  referral.qualifyingBookingIds = []
  referral.fraudFlags = []
  referral.reviewApproved = false
  referral.holdUntil = undefined
  return referral.save()
}

/** Take a paid reward back. The wallet never goes negative; any shortfall is recorded. */
export async function reverseReferral(referralId, reason, adminUserId) {
  const session = await mongoose.startSession()
  try {
    await session.withTransaction(async () => {
      const referral = await Referral.findOneAndUpdate(
        { _id: referralId, status: STATUS.REWARDED },
        { $set: { status: STATUS.REVERSED, rejectionReason: reason } },
        { new: true, session },
      )
      if (!referral) return

      let recoveredTotal = 0
      for (const side of ['referrer', 'referee']) {
        const reward = referral.rewards[side]
        if (reward.status !== 'CREDITED') continue
        const userId = side === 'referrer' ? referral.referrerId : referral.refereeId
        const user = await User.findById(userId).session(session)
        reward.status = 'REVERSED'
        if (!user) {
          reward.unrecoveredAmount = reward.amount
          continue
        }
        const move = await moveWallet({ user, delta: -reward.amount, session })
        const tx = await writeLedger({
          user,
          referral,
          side,
          type: 'DEBIT',
          context: 'REFERRAL_REVERSAL',
          amount: move.applied,
          move,
          bookingId: referral.qualifyingBookingIds[0],
          description: `Referral reward reversed: ${reason}`,
          extra: { originalAmount: reward.amount, unrecoveredAmount: reward.amount - move.applied },
          session,
        })
        reward.reversalTransactionId = tx._id
        reward.unrecoveredAmount = reward.amount - move.applied
        recoveredTotal += move.applied
        const inc = { 'referralStats.earned': -reward.amount }
        if (side === 'referrer') inc['referralStats.rewardedCount'] = -1
        await User.updateOne({ _id: user._id }, { $inc: inc }, { session })
      }

      if (recoveredTotal > 0) {
        await ReferralSetting.updateOne({ configKey: CONFIG_KEY }, { $inc: { spentBudget: -recoveredTotal } }, { session })
      }
      referral.history.push(historyEntry(STATUS.REWARDED, STATUS.REVERSED, reason, adminUserId))
      await referral.save({ session })
    })
  } finally {
    await session.endSession()
  }
  return Referral.findById(referralId)
}

/** Handle referrals that already counted this booking and may no longer be entitled to it */
async function recheckCountedBooking(bookingId, booking) {
  const counted = await Referral.find({
    qualifyingBookingIds: bookingId,
    status: { $in: [STATUS.QUALIFIED, STATUS.UNDER_REVIEW, STATUS.REWARDED] },
  }).select('_id status fraudFlags')

  for (const referral of counted) {
    if (isOrderSuccessful(booking)) continue
    const reason = booking ? `Order is now ${booking.status} / ${booking.paymentStatus}` : 'Order was deleted'
    if (referral.status !== STATUS.REWARDED) {
      await returnToPending(referral._id, reason)
    } else if (isOrderUndone(booking)) {
      await reverseReferral(referral._id, reason)
    } else {
      // Unusual edit (for example status moved back by an admin): ask a person to look
      await Referral.updateOne({ _id: referral._id }, { $addToSet: { fraudFlags: 'ORDER_CHANGED_AFTER_REWARD' } })
    }
  }
}

export async function processBookingForReferrals(bookingId) {
  if (!mongoose.Types.ObjectId.isValid(String(bookingId))) return
  const booking = await Booking.findById(bookingId).lean()
  await recheckCountedBooking(bookingId, booking)
  if (!isOrderSuccessful(booking)) return

  const parties = [idOf(booking.userId), ...providerIdsOf(booking)].filter(Boolean)
  const referrals = await Referral.find({
    refereeId: { $in: parties },
    status: { $in: [STATUS.PENDING, STATUS.QUALIFIED] },
  }).select('_id')
  for (const referral of referrals) await evaluateReferral(referral._id)
}

/** Call from booking and payment flows. Never delays or breaks them. */
export function queueReferralCheck(bookingId) {
  if (!bookingId) return
  setImmediate(() => {
    processBookingForReferrals(bookingId).catch((err) =>
      console.error(`[REFERRAL] Check failed for booking ${bookingId}:`, err),
    )
  })
}

/** Safety net: catches missed hooks, releases holds, expires old referrals, spots undone orders */
export async function reconcileReferrals({ batchSize = 200 } = {}) {
  const settings = await getReferralSettings()

  const rewarded = await Referral.find({
    status: STATUS.REWARDED,
    rewardedAt: { $gte: new Date(Date.now() - 60 * DAY_MS) },
  }).select('qualifyingBookingIds')
  for (const bookingId of rewarded.flatMap((r) => r.qualifyingBookingIds)) {
    const booking = await Booking.findById(bookingId).select('status paymentStatus').lean()
    if (!isOrderSuccessful(booking)) await recheckCountedBooking(bookingId, booking)
  }

  if (!settings.enabled) return

  const due = await Referral.find({ status: STATUS.QUALIFIED, holdUntil: { $lte: new Date() } }).select('_id').limit(batchSize)
  const pending = await Referral.find({ status: STATUS.PENDING }).sort({ lastCheckedAt: 1 }).select('_id').limit(batchSize)
  for (const referral of [...due, ...pending]) {
    await evaluateReferral(referral._id).catch((err) => console.error(`[REFERRAL] Reconcile ${referral._id}:`, err.message))
  }

  const expired = await Referral.find({ status: STATUS.PENDING, expiresAt: { $lt: new Date() } }).limit(batchSize)
  for (const referral of expired) {
    // Do not expire while an order placed in time is still being worked on or awaiting payment
    const bookings = await refereeBookings(referral)
    const stillOpen = bookings.some(
      (b) => new Date(b.createdAt) <= referral.expiresAt && !isOrderUndone(b) && !isOrderSuccessful(b),
    )
    if (stillOpen) continue
    // Nor when the reward is already earned and only waiting (KYC pending, program paused, not yet checked)
    if (decideReferral({ bookings, referral: referral.toObject() }).decision !== 'WAIT') continue
    await Referral.updateOne(
      { _id: referral._id, status: STATUS.PENDING },
      {
        $set: { status: STATUS.EXPIRED },
        $push: { history: historyEntry(STATUS.PENDING, STATUS.EXPIRED, 'No qualifying order in time') },
      },
    )
  }
}

// ─── Admin decisions ─────────────────────────────────────────────────────────

/** Clears fraud flags or ends a hold. Payment still requires a completed and paid order. */
export async function approveReferral(referralId, adminUserId, reason) {
  const referral = await Referral.findById(referralId)
  if (!referral) throw new ReferralError('Referral not found', 'NOT_FOUND', 404)
  if (![STATUS.UNDER_REVIEW, STATUS.QUALIFIED].includes(referral.status)) {
    throw new ReferralError(`A ${referral.status} referral cannot be approved`, 'INVALID_STATE', 409)
  }
  const next = referral.status === STATUS.UNDER_REVIEW ? STATUS.PENDING : STATUS.QUALIFIED
  referral.history.push(historyEntry(referral.status, next, reason || 'Approved by admin', adminUserId))
  referral.status = next
  referral.reviewApproved = true
  referral.fraudFlags = []
  // An admin approval also ends the waiting period
  referral.rulesSnapshot = { ...referral.rulesSnapshot, holdDays: 0 }
  referral.markModified('rulesSnapshot')
  referral.holdUntil = next === STATUS.QUALIFIED ? new Date() : undefined
  await referral.save()
  return evaluateReferral(referral._id)
}

export async function rejectReferral(referralId, adminUserId, reason) {
  const referral = await Referral.findById(referralId)
  if (!referral) throw new ReferralError('Referral not found', 'NOT_FOUND', 404)
  const open = [STATUS.PENDING, STATUS.UNDER_REVIEW, STATUS.QUALIFIED]
  const updated = await Referral.findOneAndUpdate(
    { _id: referralId, status: { $in: open } },
    {
      $set: { status: STATUS.REJECTED, rejectionReason: reason },
      $push: { history: historyEntry(referral.status, STATUS.REJECTED, reason, adminUserId) },
    },
    { new: true },
  )
  if (!updated) throw new ReferralError(`A ${referral.status} referral cannot be rejected`, 'INVALID_STATE', 409)
  return updated
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export async function getLockedReferralBalance(userId, session = null) {
  const transactions = await WalletTransaction.find({
    $or: [{ userId }, { labourId: userId }],
    context: { $in: REFERRAL_LEDGER_CONTEXTS },
  })
    .select('context type amount chargesBreakdown createdAt')
    .session(session)
    .lean()
  return lockedReferralAmount(transactions)
}

export async function getMyReferralSummary(user) {
  const settings = await getReferralSettings()
  const side = referralSide(user.role)
  const code = await ensureReferralCode(user)

  const offers = REFERRAL_PROGRAMS.filter((key) => key.startsWith(`${side}2`) && settings.programs[key].enabled).map((key) => {
    const p = settings.programs[key]
    const invitesProvider = isProviderReferee(key)
    return {
      program: key,
      invites: invitesProvider ? 'provider' : 'customer',
      linkPath: `${invitesProvider ? '/labours/auth' : '/users/auth'}?ref=${code}`,
      youGet: p.referrerAmount,
      theyGet: p.refereeAmount,
      minOrderAmount: p.minOrderAmount,
      requiredOrders: p.requiredOrders,
      validityDays: p.validityDays,
      holdDays: p.holdDays,
    }
  })

  const [grouped, mine, fresh] = await Promise.all([
    Referral.aggregate([{ $match: { referrerId: user._id } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Referral.findOne({ refereeId: user._id }).select('status rulesSnapshot program'),
    User.findById(user._id).select('referralStats referralBlocked'),
  ])

  return {
    enabled: settings.enabled && !fresh?.referralBlocked,
    code,
    offers,
    shareMessage: settings.shareMessage,
    termsText: settings.termsText,
    totals: {
      invited: grouped.reduce((sum, g) => sum + g.count, 0),
      byStatus: Object.fromEntries(grouped.map((g) => [g._id, g.count])),
      earned: fresh?.referralStats?.earned || 0,
      notWithdrawable: side === 'P' ? await getLockedReferralBalance(user._id) : 0,
    },
    myReward: mine
      ? {
          status: mine.status,
          amount: mine.rulesSnapshot.refereeAmount,
          minOrderAmount: mine.rulesSnapshot.minOrderAmount,
          requiredOrders: mine.rulesSnapshot.requiredOrders,
        }
      : null,
    canApplyCode: await canApplyLateCode(user, settings),
  }
}

// ─── Notifications ───────────────────────────────────────────────────────────

async function notifyReward({ userId, role, amount, balance }) {
  const title = 'Referral Reward Credited'
  const body = `₹${amount} referral reward has been added to your A2Z wallet.`
  const { InAppNotification, NOTIFICATION_TYPES } = await import('../models/InAppNotification.js')
  await InAppNotification.create({ userId, title, body, type: NOTIFICATION_TYPES?.WALLET_CREDIT || 'WALLET_CREDIT' })

  const { emitToUser } = await import('../socket.js')
  emitToUser(userId, 'WALLET_UPDATED', { balance, creditAmount: amount, type: 'REFERRAL_BONUS' })

  const { sendNotificationToUser } = await import('../utils/pushNotificationHelper.js')
  const link = referralSide(role) === 'P' ? '/serviceprovider/wallet' : '/user/wallet'
  await sendNotificationToUser(userId, { title, body, link, data: { type: 'WALLET_CREDIT', link, creditAmount: String(amount) } })
}

function notifyAdminsOfReview(referral) {
  import('../utils/pushNotificationHelper.js')
    .then(({ sendNotificationToAdmins }) =>
      sendNotificationToAdmins({
        title: 'Referral needs review',
        body: `A referral reward is waiting for approval (${referral.fraudFlags.join(', ')}).`,
        link: '/admin/referrals',
        data: { type: 'REFERRAL_REVIEW', referralId: String(referral._id), link: '/admin/referrals' },
      }),
    )
    .catch((err) => console.warn('[REFERRAL] Admin notification failed:', err.message))
}
