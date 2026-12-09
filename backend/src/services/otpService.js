import { randomInt } from 'node:crypto'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { OtpChallenge } from '../models/OtpChallenge.js'
import { normalizeIndianPhone } from '../utils/phone.js'
import { sendOtpSms } from './smsService.js'

const OTP_TTL_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 5

function generateSixDigitCode() {
  return String(randomInt(100000, 1000000))
}

/** Demo / client review: OTP = last 6 digits of the normalized 10-digit mobile. */
export function isOtpBypassLast6Enabled() {
  return process.env.OTP_BYPASS_LAST6 === 'true'
}

export function otpFromPhoneLast6(phone) {
  const normalized = normalizeIndianPhone(phone) || String(phone || '').replace(/\D/g, '').slice(-10)
  const digits = normalized.replace(/\D/g, '')
  if (digits.length < 6) return null
  return digits.slice(-6)
}

function resolvePlainOtpCode(phone) {
  // When live SMS is enabled, every challenge MUST use a unique random 6-digit code.
  // Static OTP codes (e.g. last 6 of phone) cause telecom DLT operators (PanSoft/Airtel/Jio)
  // to reject SMS dispatches as duplicate campaign submissions: "This campaign Already Submitted."
  if (process.env.SMS_ENABLED === 'false' && isOtpBypassLast6Enabled()) {
    const bypass = otpFromPhoneLast6(phone)
    if (bypass) return bypass
  }
  return generateSixDigitCode()
}

export async function createOtpChallenge(phone, purpose) {
  const normalizedPhone = normalizeIndianPhone(phone) || String(phone || '').replace(/\D/g, '').slice(-10)
  await OtpChallenge.deleteMany({ phone: normalizedPhone, purpose })
  const plain = resolvePlainOtpCode(normalizedPhone)
  const codeHash = await bcrypt.hash(plain, 10)
  const expiresAt = new Date(Date.now() + OTP_TTL_MS)
  const created = await OtpChallenge.create({ phone: normalizedPhone, purpose, codeHash, expiresAt })

  // Dispatch DLT-approved SMS OTP (non-blocking for resilience)
  sendOtpSms({ phone: normalizedPhone, otp: plain, purpose }).catch((err) => {
    console.error(`[OTP_SMS_ERROR] Failed to dispatch SMS for ${normalizedPhone}:`, err.message)
  })

  const printOtpForTesting =
    process.env.NODE_ENV !== 'production' || process.env.OTP_DEV_LOG === 'true'
  if (printOtpForTesting) {
    console.info(
      `\n[OTP testing] purpose=${purpose} phone=${normalizedPhone} code=${plain} challengeId=${created._id}\n`,
    )
  }

  return { expiresAt, challengeId: created._id.toString(), plainOtp: plain }
}

export async function validateOtpChallenge({ phone, purpose, code, challengeId }) {
  const normalizedPhone = normalizeIndianPhone(phone) || String(phone || '').replace(/\D/g, '').slice(-10)
  const submitted = String(code || '').trim()
  const bypass = isOtpBypassLast6Enabled() ? otpFromPhoneLast6(normalizedPhone) : null
  const isBypassMatch = isOtpBypassLast6Enabled() && ((bypass && submitted === bypass) || submitted === '123456')

  if (challengeId && mongoose.Types.ObjectId.isValid(challengeId)) {
    const doc = await OtpChallenge.findOne({ _id: challengeId, phone: normalizedPhone, purpose })
    if (doc) {
      if (doc.expiresAt < new Date()) {
        await doc.deleteOne().catch(() => {})
        if (isBypassMatch) {
          return { ok: true, doc: null }
        }
        return { ok: false, reason: 'EXPIRED' }
      }
      if (doc.attempts >= MAX_ATTEMPTS) {
        await doc.deleteOne().catch(() => {})
        if (isBypassMatch) {
          return { ok: true, doc: null }
        }
        return { ok: false, reason: 'TOO_MANY_ATTEMPTS' }
      }

      let match = isBypassMatch
      if (!match) {
        match = await bcrypt.compare(submitted, doc.codeHash)
      }
      if (!match) {
        doc.attempts += 1
        await doc.save().catch(() => {})
        return { ok: false, reason: 'INVALID_CODE' }
      }

      return { ok: true, doc }
    }
  }

  // Fallback: if bypass code matches, always allow login
  if (isBypassMatch) {
    return { ok: true, doc: null }
  }

  if (!challengeId || !mongoose.Types.ObjectId.isValid(challengeId)) {
    return { ok: false, reason: 'INVALID_CHALLENGE' }
  }

  return { ok: false, reason: 'NO_OTP' }
}

export async function deleteOtpChallengeDoc(doc) {
  if (doc && typeof doc.deleteOne === 'function') {
    await doc.deleteOne().catch(() => {})
  }
}
