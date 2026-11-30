import mongoose from 'mongoose'
import { Referral } from '../models/Referral.js'
import { Booking } from '../models/Booking.js'
import { User } from '../models/User.js'
import { WalletTransaction } from '../models/WalletTransaction.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { REFERRAL_PROGRAMS, REFERRAL_STATUS } from '../utils/referralRules.js'
import {
  approveReferral,
  getReferralSettings,
  rejectReferral,
  reverseReferral,
  updateReferralSettings,
} from '../services/referralService.js'

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const PEOPLE = 'fullName phone role isActive referralCode referralBlocked'

const publicSettings = (settings) => {
  const out = settings.toObject()
  delete out.auditLog
  return out
}

export const getSettings = asyncHandler(async (_req, res) =>
  sendSuccess(res, { data: { settings: publicSettings(await getReferralSettings()) } }),
)

export const putSettings = asyncHandler(async (req, res) => {
  const settings = await updateReferralSettings(req.body, req.user._id)
  return sendSuccess(res, { message: 'Referral settings saved', data: { settings: publicSettings(settings) } })
})

export const getStats = asyncHandler(async (_req, res) => {
  const [grouped, settings] = await Promise.all([
    Referral.aggregate([
      {
        $group: {
          _id: { status: '$status', program: '$program' },
          count: { $sum: 1 },
          paid: {
            $sum: {
              $add: [
                { $cond: [{ $eq: ['$rewards.referrer.status', 'CREDITED'] }, '$rewards.referrer.amount', 0] },
                { $cond: [{ $eq: ['$rewards.referee.status', 'CREDITED'] }, '$rewards.referee.amount', 0] },
              ],
            },
          },
          promised: {
            $sum: { $add: ['$rulesSnapshot.referrerAmount', '$rulesSnapshot.refereeAmount'] },
          },
          unrecovered: {
            $sum: { $add: ['$rewards.referrer.unrecoveredAmount', '$rewards.referee.unrecoveredAmount'] },
          },
        },
      },
    ]),
    getReferralSettings(),
  ])

  const byStatus = Object.fromEntries(Object.values(REFERRAL_STATUS).map((s) => [s, 0]))
  const byProgram = Object.fromEntries(REFERRAL_PROGRAMS.map((p) => [p, { signups: 0, rewarded: 0, paid: 0 }]))
  let totalPaid = 0
  let openLiability = 0
  let unrecovered = 0

  for (const g of grouped) {
    const { status, program } = g._id
    byStatus[status] += g.count
    byProgram[program].signups += g.count
    byProgram[program].paid += g.paid
    totalPaid += g.paid
    unrecovered += g.unrecovered || 0
    if (status === REFERRAL_STATUS.REWARDED) byProgram[program].rewarded += g.count
    if (['PENDING', 'UNDER_REVIEW', 'QUALIFIED'].includes(status)) openLiability += g.promised || 0
  }

  return sendSuccess(res, {
    data: {
      total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      byStatus,
      byProgram,
      totalPaid,
      openLiability,
      unrecovered,
      budget: { total: settings.totalBudget, spent: settings.spentBudget },
    },
  })
})

export const listReferrals = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1)
  const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit, 10) || 20))
  const filter = {}

  if (REFERRAL_PROGRAMS.includes(req.query.program)) filter.program = req.query.program
  if (Object.values(REFERRAL_STATUS).includes(req.query.status)) filter.status = req.query.status
  const from = new Date(req.query.from)
  const to = new Date(req.query.to)
  if (!isNaN(from) || !isNaN(to)) {
    filter.createdAt = {}
    if (!isNaN(from)) filter.createdAt.$gte = from
    if (!isNaN(to)) filter.createdAt.$lte = new Date(to.getTime() + 24 * 60 * 60 * 1000 - 1)
  }

  const search = String(req.query.search || '').trim()
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i')
    const people = await User.find({ $or: [{ fullName: pattern }, { phone: pattern }] }).select('_id').limit(200)
    const ids = people.map((p) => p._id)
    filter.$or = [{ referrerId: { $in: ids } }, { refereeId: { $in: ids } }, { codeUsed: pattern }]
  }

  const [referrals, total] = await Promise.all([
    Referral.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select('-history')
      .populate('referrerId', PEOPLE)
      .populate('refereeId', PEOPLE)
      .lean(),
    Referral.countDocuments(filter),
  ])
  return sendSuccess(res, { data: { referrals, total, page, pages: Math.max(1, Math.ceil(total / limit)) } })
})

export const getReferralDetail = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    return sendError(res, { message: 'Referral not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }
  const referral = await Referral.findById(req.params.id)
    .populate('referrerId', PEOPLE)
    .populate('refereeId', PEOPLE)
    .populate('history.by', 'fullName')
    .lean()
  if (!referral) return sendError(res, { message: 'Referral not found', statusCode: HTTP_STATUS.NOT_FOUND })

  const [bookings, transactions] = await Promise.all([
    Booking.find({ _id: { $in: referral.qualifyingBookingIds } })
      .select('serviceName status paymentStatus paymentMethod basePrice totalAmount createdAt completedAt completedBy cashConfirmedBy')
      .lean(),
    WalletTransaction.find({ referenceId: referral._id })
      .select('userId amount type context balanceAfter createdAt description')
      .sort({ createdAt: 1 })
      .lean(),
  ])
  return sendSuccess(res, { data: { referral, bookings, transactions } })
})

const decision = (run, successMessage, { reasonRequired }) =>
  asyncHandler(async (req, res) => {
    const reason = String(req.body.reason || '').trim()
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return sendError(res, { message: 'Referral not found', statusCode: HTTP_STATUS.NOT_FOUND })
    }
    if (reasonRequired && !reason) {
      return sendError(res, { message: 'Please enter a reason', statusCode: HTTP_STATUS.BAD_REQUEST, code: 'REASON_REQUIRED' })
    }
    const referral = await run(req.params.id, req.user._id, reason)
    return sendSuccess(res, { message: successMessage, data: { referral } })
  })

export const approve = decision(approveReferral, 'Approval recorded. Payment happens only for a completed and paid order.', {
  reasonRequired: true,
})
export const reject = decision(rejectReferral, 'Referral rejected', { reasonRequired: true })
export const reverse = decision(
  async (id, adminId, reason) => {
    const current = await Referral.findById(id).select('status')
    if (current?.status !== REFERRAL_STATUS.REWARDED) {
      const err = new Error('Only a rewarded referral can be reversed')
      err.statusCode = HTTP_STATUS.CONFLICT
      throw err
    }
    return reverseReferral(id, reason, adminId)
  },
  'Referral reward reversed',
  { reasonRequired: true },
)

export const setReferrerBlocked = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
    return sendError(res, { message: 'User not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }
  const blocked = Boolean(req.body.blocked)
  const user = await User.findOneAndUpdate(
    { _id: req.params.userId, role: { $in: ['customer', 'labour', 'contractor'] } },
    { $set: { referralBlocked: blocked } },
    { new: true },
  ).select(PEOPLE)
  if (!user) return sendError(res, { message: 'User not found', statusCode: HTTP_STATUS.NOT_FOUND })
  return sendSuccess(res, { message: blocked ? 'Referrer blocked' : 'Referrer unblocked', data: { user } })
})
