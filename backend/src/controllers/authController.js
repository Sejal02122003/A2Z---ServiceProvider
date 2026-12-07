import bcrypt from 'bcryptjs'
import { User } from '../models/User.js'
import { ADMIN_ROLES, USER_ROLES } from '../constants/roles.js'
import { IDENTITY_STATUS } from '../constants/identityConstants.js'
import { createOtpChallenge, validateOtpChallenge, deleteOtpChallengeDoc, isOtpBypassLast6Enabled } from '../services/otpService.js'
import { signAccessToken } from '../services/tokenService.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { populateLabourCategories } from '../utils/populateLabourCategories.js'
import { otpRequestLimiter } from '../utils/rateLimiter.js'
import { evaluateIdentityRiskSignals, logIdentityAudit } from '../services/identityVerificationService.js'
import { IDENTITY_AUDIT_ACTIONS } from '../models/IdentityAuditLog.js'
import { normalizeIndianPhone } from '../utils/phone.js'
import { attachReferralAtSignup } from '../services/referralService.js'

function buildAuthPayload(user, token) {
  const safe = user.toSafeObject()
  return {
    user: safe,
    token,
  }
}

async function saveAuthFcmToken(user, body) {
  if (!user?._id || !body) return
  const rawToken = body.fcmToken ?? body.token ?? body.deviceToken ?? body.fcm_token
  const platform = String(body.platform || 'mobile').toLowerCase()
  const token = typeof rawToken === 'string' ? rawToken.trim() : (rawToken && typeof rawToken === 'object' ? String(rawToken.token || rawToken.fcmToken || '').trim() : '')
  if (token) {
    const isWeb = platform === 'web'
    const tokenField = isWeb ? 'fcmTokens' : 'fcmTokenMobile'
    // A device token belongs to one account at a time: detach it from any previous account.
    await User.updateMany(
      { _id: { $ne: user._id }, $or: [{ fcmTokens: token }, { fcmTokenMobile: token }] },
      { $pull: { fcmTokens: token, fcmTokenMobile: token } },
    )
    await User.findByIdAndUpdate(user._id, { $addToSet: { [tokenField]: token } })
    console.log(`[AUTH] Automatically linked ${platform} FCM token to user ${user.phone || user._id}`)
  }
}

/** POST /auth/register/request-otp */
export const registerRequestOtp = asyncHandler(async (req, res) => {
  const { phone: rawPhone, role, authGroup } = req.body
  const phone = normalizeIndianPhone(rawPhone) || String(rawPhone || '').replace(/\D/g, '').slice(-10)

  if (!phone || phone.length !== 10) {
    return sendError(res, {
      message: 'Please enter a valid 10-digit mobile number',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'INVALID_PHONE',
    })
  }

  const limitCheck = otpRequestLimiter.isAllowed(phone)
  if (!limitCheck.allowed) {
    return sendError(res, {
      message: `Too many OTP requests. Please wait ${limitCheck.retryAfterSeconds} seconds before trying again.`,
      statusCode: 429,
      code: 'RATE_LIMITED',
    })
  }

  const existing = await User.findOne({ phone })
  if (existing) {
    return sendError(res, {
      message: 'An account with this phone already exists. Please login.',
      statusCode: HTTP_STATUS.CONFLICT,
      code: 'USER_EXISTS',
    })
  }

  if (authGroup === 'users' && role === USER_ROLES.LABOUR) {
    return sendError(res, {
      message: 'Please register using the Labour app.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'WRONG_PORTAL',
    })
  }
  if (authGroup === 'labours' && role !== USER_ROLES.LABOUR) {
    return sendError(res, {
      message: 'Please register using the User app.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'WRONG_PORTAL',
    })
  }
  const { challengeId, plainOtp } = await createOtpChallenge(phone, 'register')
  const includeDevOtp = isOtpBypassLast6Enabled()
  return sendSuccess(res, {
    message: 'OTP sent to your mobile number',
    data: {
      phone,
      role,
      challengeId,
      ...(includeDevOtp ? { devOtp: plainOtp, bypassHint: `Use ${plainOtp} or 123456` } : {}),
    },
  })
})

/** POST /auth/register/verify */
export const registerVerify = asyncHandler(async (req, res) => {
  const { phone: rawPhone, code, role, fullName, companyName, gstNumber, businessName, challengeId, authGroup } = req.body
  const phone = normalizeIndianPhone(rawPhone) || String(rawPhone || '').replace(/\D/g, '').slice(-10)

  const targetRole = (authGroup === 'labours' || role === USER_ROLES.LABOUR) ? USER_ROLES.LABOUR : role

  const existing = await User.findOne({ phone })
  if (existing) {
    const otp = await validateOtpChallenge({ phone, purpose: 'register', code, challengeId })
    if (otp.ok) {
      await deleteOtpChallengeDoc(otp.doc)
      existing.lastLoginAt = new Date()
      if (targetRole === USER_ROLES.LABOUR) {
        existing.role = USER_ROLES.LABOUR
        if (!existing.labourProfile) existing.labourProfile = {}
      } else if (role && existing.role !== role) {
        existing.role = role
      } else if (authGroup === 'users' && existing.role === USER_ROLES.LABOUR) {
        existing.role = USER_ROLES.CUSTOMER
      }
      if (fullName && (!existing.fullName || existing.fullName === 'User')) {
        existing.fullName = fullName.trim()
      }
      await existing.save()
      await saveAuthFcmToken(existing, req.body)
      const token = signAccessToken(existing)

      let welcomeBonus = null
      if (existing.role === USER_ROLES.CUSTOMER) {
        try {
          const { ensureWelcomeBonus } = await import('../services/userWalletService.js')
          const bonusRes = await ensureWelcomeBonus(existing._id)
          if (bonusRes && bonusRes.credited) {
            existing.welcomeBonusCredited = true
            existing.welcomeBonusAmount = bonusRes.bonusAmount
            existing.welcomeBonusCreditedAt = new Date()
            welcomeBonus = {
              credited: true,
              amount: bonusRes.bonusAmount,
              balance: bonusRes.balanceAfter,
              message: bonusRes.message || `₹${bonusRes.bonusAmount.toLocaleString('en-IN')} welcome bonus added to your wallet`,
            }
          }
        } catch (bonusErr) {
          console.error('[AUTH_ERROR] Error in existing user welcome bonus processing:', bonusErr)
        }
      }

      return sendSuccess(res, {
        message: 'Account already exists — logged in successfully',
        statusCode: HTTP_STATUS.OK,
        data: {
          ...buildAuthPayload(existing, token),
          welcomeBonus,
        },
      })
    }
    return sendError(res, {
      message: 'Account already registered. Please switch to login.',
      statusCode: HTTP_STATUS.CONFLICT,
      code: 'USER_EXISTS',
    })
  }

  const otp = await validateOtpChallenge({ phone, purpose: 'register', code, challengeId })
  if (!otp.ok) {
    const map = {
      INVALID_CHALLENGE: 'OTP session invalid — request a new OTP',
      NO_OTP: 'Request OTP first',
      EXPIRED: 'OTP expired — request a new one',
      TOO_MANY_ATTEMPTS: 'Too many attempts — request a new OTP',
      INVALID_CODE: 'Invalid OTP',
    }
    return sendError(res, {
      message: map[otp.reason] || 'OTP verification failed',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: otp.reason,
    })
  }

  const risk = await evaluateIdentityRiskSignals({ submittedName: fullName, phone })

  const doc = {
    phone,
    role: targetRole,
    fullName,
    isPhoneVerified: true,
    identityStatus: IDENTITY_STATUS.CONTACT_VERIFIED,
    identityRiskScore: risk.riskScore,
    identityRiskFlags: risk.riskFlags,
    lastLoginAt: new Date(),
  }

  if (targetRole === USER_ROLES.LABOUR) {
    doc.labourProfile = {}
  }

  let user
  try {
    user = await User.create(doc)
    // Let admins know about every new signup (fire-and-forget)
    import('../utils/pushNotificationHelper.js')
      .then(({ sendNotificationToAdmins }) => sendNotificationToAdmins({
        title: `👤 New ${targetRole === USER_ROLES.LABOUR ? 'Service Provider' : 'Customer'} Signup`,
        body: `${doc.fullName || 'A new user'} (${doc.phone || 'no phone'}) just registered.`,
        link: targetRole === USER_ROLES.LABOUR ? '/admin/labour' : '/admin/users',
        data: { type: 'NEW_USER_SIGNUP', userId: String(user._id), role: String(targetRole), link: targetRole === USER_ROLES.LABOUR ? '/admin/labour' : '/admin/users' },
      }))
      .catch((err) => console.warn('[Admin signup notify warning]', err?.message))
  } catch (e) {
    if (e?.code === 11000) {
      const fallback = await User.findOne({ phone })
      if (fallback) {
        if (targetRole === USER_ROLES.LABOUR) {
          fallback.role = USER_ROLES.LABOUR
          if (!fallback.labourProfile) fallback.labourProfile = {}
        } else if (role && fallback.role !== role) {
          fallback.role = role
        }
        if (fullName && (!fallback.fullName || fallback.fullName === 'User')) {
          fallback.fullName = fullName.trim()
        }
        fallback.lastLoginAt = new Date()
        await fallback.save()
        await saveAuthFcmToken(fallback, req.body)

        let welcomeBonus = null
        if (fallback.role === USER_ROLES.CUSTOMER) {
          try {
            const { ensureWelcomeBonus } = await import('../services/userWalletService.js')
            const bonusRes = await ensureWelcomeBonus(fallback._id)
            if (bonusRes && bonusRes.credited) {
              welcomeBonus = {
                credited: true,
                amount: bonusRes.bonusAmount,
                balance: bonusRes.balanceAfter,
                message: bonusRes.message || `₹${bonusRes.bonusAmount.toLocaleString('en-IN')} welcome bonus added to your wallet`,
              }
            }
          } catch (bonusErr) {
            console.error('[AUTH_ERROR] Error in fallback welcome bonus processing:', bonusErr)
          }
        }

        const token = signAccessToken(fallback)
        return sendSuccess(res, {
          message: 'Account already exists — logged in successfully',
          statusCode: HTTP_STATUS.OK,
          data: {
            ...buildAuthPayload(fallback, token),
            welcomeBonus,
          },
        })
      }
      return sendError(res, {
        message: 'Account already registered. Please switch to login.',
        statusCode: HTTP_STATUS.CONFLICT,
        code: 'USER_EXISTS',
      })
    }
    return sendError(res, {
      message: 'Could not create account — try again',
      statusCode: HTTP_STATUS.SERVER_ERROR,
      code: 'REGISTER_FAILED',
    })
  }
  await deleteOtpChallengeDoc(otp.doc)

  await logIdentityAudit({
    userId: user._id,
    action: IDENTITY_AUDIT_ACTIONS.CONTACT_VERIFIED,
    previousStatus: IDENTITY_STATUS.UNVERIFIED,
    newStatus: IDENTITY_STATUS.CONTACT_VERIFIED,
    performedBy: user._id,
    actorRole: 'USER',
    reason: 'Account registered and phone number verified via OTP',
    metadata: {
      riskScore: risk.riskScore,
      riskFlags: risk.riskFlags,
    },
  })

  // Credit welcome bonus for newly registered customer accounts
  let welcomeBonus = null
  if (user.role === USER_ROLES.CUSTOMER) {
    try {
      const { ensureWelcomeBonus } = await import('../services/userWalletService.js')
      const bonusRes = await ensureWelcomeBonus(user._id)
      if (bonusRes && bonusRes.credited) {
        user.welcomeBonusCredited = true
        user.welcomeBonusAmount = bonusRes.bonusAmount
        user.welcomeBonusCreditedAt = new Date()
        welcomeBonus = {
          credited: true,
          amount: bonusRes.bonusAmount,
          balance: bonusRes.balanceAfter,
          message: bonusRes.message || `₹${bonusRes.bonusAmount.toLocaleString('en-IN')} welcome bonus added to your wallet`,
        }
      }
    } catch (err) {
      console.error('[AUTH_ERROR] Error in welcome bonus processing:', err)
    }
  }

  await saveAuthFcmToken(user, req.body)

  // Only brand-new accounts can be referred. Records the referral; no money moves until an order succeeds.
  const referral = await attachReferralAtSignup(user, req.body.referralCode)

  const token = signAccessToken(user)
  return sendSuccess(res, {
    message: 'Account created',
    statusCode: HTTP_STATUS.CREATED,
    data: {
      ...buildAuthPayload(user, token),
      welcomeBonus,
      referral,
    },
  })
})

/** POST /auth/login/request-otp */
export const loginRequestOtp = asyncHandler(async (req, res) => {
  const { phone: rawPhone, authGroup } = req.body
  const phone = normalizeIndianPhone(rawPhone) || String(rawPhone || '').replace(/\D/g, '').slice(-10)

  if (!phone || phone.length !== 10) {
    return sendError(res, {
      message: 'Please enter a valid 10-digit mobile number',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'INVALID_PHONE',
    })
  }

  const user = await User.findOne({ phone })
  if (!user) {
    return sendError(res, {
      message: 'No account found for this number. Please register.',
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: 'USER_NOT_FOUND',
    })
  }

  if (user.isActive === false || user.identityStatus === IDENTITY_STATUS.SUSPENDED) {
    return sendError(res, {
      message: 'Account is suspended or disabled. Please contact support.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'ACCOUNT_DISABLED',
    })
  }
  if (ADMIN_ROLES.includes(user.role)) {
    return sendError(res, {
      message: 'Admin accounts must use email login on the admin panel',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'USE_ADMIN_LOGIN',
    })
  }

  // If trying to log into Service Provider app with an un-registered customer account
  if (authGroup === 'labours' && user.role !== USER_ROLES.LABOUR) {
    return sendError(res, {
      message: 'This mobile number is not registered as a Service Partner. Please register as a partner to continue.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'WRONG_PORTAL',
    })
  }

  const effectiveRole = user.role
  const { challengeId, plainOtp } = await createOtpChallenge(phone, 'login')
  const includeDevOtp = isOtpBypassLast6Enabled()
  return sendSuccess(res, {
    message: 'OTP sent to your mobile number',
    data: {
      phone,
      role: effectiveRole,
      challengeId,
      ...(includeDevOtp ? { devOtp: plainOtp, bypassHint: `Use ${plainOtp} or 123456` } : {}),
    },
  })
})

/** POST /auth/login/verify */
export const loginVerify = asyncHandler(async (req, res) => {
  const { phone: rawPhone, code, challengeId, authGroup } = req.body
  const phone = normalizeIndianPhone(rawPhone) || String(rawPhone || '').replace(/\D/g, '').slice(-10)
  const user = await User.findOne({ phone })
  if (!user) {
    return sendError(res, {
      message: 'User not found',
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: 'USER_NOT_FOUND',
    })
  }

  if (user.isActive === false || user.identityStatus === IDENTITY_STATUS.SUSPENDED) {
    return sendError(res, {
      message: 'Account is suspended or disabled. Please contact support.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'ACCOUNT_DISABLED',
    })
  }

  if (authGroup === 'labours' && user.role !== USER_ROLES.LABOUR) {
    return sendError(res, {
      message: 'This mobile number is not registered as a Service Partner. Please register as a partner to continue.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'WRONG_PORTAL',
    })
  }

  if (user.role === USER_ROLES.SUB_ADMIN) {
    return sendError(res, {
      message: 'Admin accounts must use email login on the admin panel',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'USE_ADMIN_LOGIN',
    })
  }

  const otp = await validateOtpChallenge({ phone, purpose: 'login', code, challengeId })
  if (!otp.ok) {
    const map = {
      INVALID_CHALLENGE: 'OTP session invalid — request a new OTP',
      NO_OTP: 'Request OTP first',
      EXPIRED: 'OTP expired — request a new one',
      TOO_MANY_ATTEMPTS: 'Too many attempts — request a new OTP',
      INVALID_CODE: 'Invalid OTP',
    }
    return sendError(res, {
      message: map[otp.reason] || 'OTP verification failed',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: otp.reason,
    })
  }

  user.isPhoneVerified = true
  user.lastLoginAt = new Date()
  if (!user.identityStatus || user.identityStatus === IDENTITY_STATUS.UNVERIFIED) {
    user.identityStatus = IDENTITY_STATUS.CONTACT_VERIFIED
  }

  await user.save()
  await deleteOtpChallengeDoc(otp.doc)

  let welcomeBonus = null
  if (user.role === USER_ROLES.CUSTOMER) {
    try {
      const { ensureWelcomeBonus } = await import('../services/userWalletService.js')
      const bonusRes = await ensureWelcomeBonus(user._id)
      if (bonusRes && bonusRes.credited) {
        user.welcomeBonusCredited = true
        user.welcomeBonusAmount = bonusRes.bonusAmount
        user.welcomeBonusCreditedAt = new Date()
        welcomeBonus = {
          credited: true,
          amount: bonusRes.bonusAmount,
          balance: bonusRes.balanceAfter,
          message: bonusRes.message || `₹${bonusRes.bonusAmount.toLocaleString('en-IN')} welcome bonus added to your wallet`,
        }
      }
    } catch (e) {
      console.error('[AUTH_ERROR] Error checking welcome bonus in loginVerify:', e)
    }
  }

  await saveAuthFcmToken(user, req.body)
  const token = signAccessToken(user)
  return sendSuccess(res, {
    message: 'Login successful',
    data: {
      ...buildAuthPayload(user, token),
      welcomeBonus,
    },
  })
})

/** POST /auth/admin/login — web admin panel */
export const adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const user = await User.findOne({ email, role: { $in: ADMIN_ROLES } }).select('+passwordHash')
  if (!user || !user.passwordHash) {
    return sendError(res, {
      message: 'Invalid credentials',
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: 'INVALID_CREDENTIALS',
    })
  }
  const ok = await user.comparePassword(password)
  if (!ok) {
    return sendError(res, {
      message: 'Invalid credentials',
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: 'INVALID_CREDENTIALS',
    })
  }
  if (!user.isActive) {
    return sendError(res, {
      message: 'Account disabled',
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'ACCOUNT_DISABLED',
    })
  }
  user.lastLoginAt = new Date()
  await user.save()
  await saveAuthFcmToken(user, { ...req.body, platform: 'web' })
  const token = signAccessToken(user)
  return sendSuccess(res, {
    message: 'Admin login successful',
    data: buildAuthPayload(user, token),
  })
})

/** GET /auth/me */
export const getMe = asyncHandler(async (req, res) => {
  await populateLabourCategories(req.user)
  return sendSuccess(res, { data: { user: req.user.toSafeObject() } })
})

/** POST /auth/logout */
export const logout = asyncHandler(async (req, res) => {
  // JWT is stateless, but device tokens are not: detach any device tokens the client reports
  // from EVERY account, so a logged-out device stops receiving pushes even if the separate
  // /fcm-tokens/remove call failed or was never made.
  const body = req.body || {}
  const tokens = [body.fcmToken, body.token, ...(Array.isArray(body.tokens) ? body.tokens : [])]
    .filter((t) => typeof t === 'string' && t.trim())
    .map((t) => t.trim())
  if (tokens.length) {
    await User.updateMany(
      { $or: [{ fcmTokens: { $in: tokens } }, { fcmTokenMobile: { $in: tokens } }] },
      { $pull: { fcmTokens: { $in: tokens }, fcmTokenMobile: { $in: tokens } } },
    )
  }
  return sendSuccess(res, { message: 'Logged out successfully' })
})
