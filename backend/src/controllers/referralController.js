import { Referral } from '../models/Referral.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { referralLookupLimiter } from '../utils/rateLimiter.js'
import { REFERRAL_STATUS, isProviderReferee, referralSide } from '../utils/referralRules.js'
import { applyLateCode, getMyReferralSummary, previewCode } from '../services/referralService.js'

const appAccountOnly = (req, res) => {
  if (referralSide(req.user.role)) return true
  sendError(res, { message: 'Referrals are for customer and service provider accounts', statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN' })
  return false
}

/** GET /referrals/validate/:code — public: shows who invited and what the new account gets */
export const validateCode = asyncHandler(async (req, res) => {
  const limit = referralLookupLimiter.isAllowed(req.ip)
  if (!limit.allowed) {
    return sendError(res, { message: 'Too many attempts. Please try again shortly.', statusCode: HTTP_STATUS.TOO_MANY_REQUESTS, code: 'RATE_LIMITED' })
  }
  const portal = req.query.portal === 'labours' ? 'labours' : 'users'
  return sendSuccess(res, { data: await previewCode(req.params.code, portal) })
})

/** GET /referrals/me */
export const getMySummary = asyncHandler(async (req, res) => {
  if (!appAccountOnly(req, res)) return
  return sendSuccess(res, { data: await getMyReferralSummary(req.user) })
})

/** GET /referrals/me/list — people I invited, with names shortened */
export const getMyList = asyncHandler(async (req, res) => {
  if (!appAccountOnly(req, res)) return
  const referrals = await Referral.find({ referrerId: req.user._id })
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('refereeId', 'fullName phone')
    .lean()

  const items = referrals.map((r) => ({
    id: r._id,
    name: String(r.refereeId?.fullName || 'Deleted account').split(/\s+/)[0],
    phoneEnd: String(r.refereeId?.phone || '').slice(-4),
    invitedAs: isProviderReferee(r.program) ? 'provider' : 'customer',
    status: r.status,
    amount: r.status === REFERRAL_STATUS.REWARDED || r.status === REFERRAL_STATUS.REVERSED
      ? r.rewards?.referrer?.amount || 0
      : r.rulesSnapshot?.referrerAmount || 0,
    paid: r.rewards?.referrer?.status === 'CREDITED',
    joinedAt: r.createdAt,
    holdUntil: r.status === REFERRAL_STATUS.QUALIFIED ? r.holdUntil : null,
    expiresAt: r.expiresAt,
  }))
  return sendSuccess(res, { data: { referrals: items } })
})

/** POST /referrals/apply — add a code after signup, before the first order */
export const applyCode = asyncHandler(async (req, res) => {
  if (!appAccountOnly(req, res)) return
  await applyLateCode(req.user, req.body.code)
  return sendSuccess(res, {
    message: 'Referral code applied. Your reward arrives after your first successful order.',
    statusCode: HTTP_STATUS.CREATED,
  })
})
