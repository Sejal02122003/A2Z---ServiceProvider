import { User } from '../models/User.js'

/**
 * Single source of truth for push (FCM) device tokens.
 *
 * Storage: `users` collection
 *   - fcmTokens       web / browser push tokens (native tokens are mirrored here too)
 *   - fcmTokenMobile  native Android (Flutter APK) tokens
 *
 * Rules (standard production flow):
 *   1. A token identifies ONE device, and a device belongs to ONE logged-in account.
 *      Saving a token detaches it from every other account first.
 *   2. Saving is only allowed for an authenticated user (the caller's JWT decides the account).
 *   3. Removing needs only the token itself: whoever holds the token owns the device, and the
 *      token must stop receiving pushes even if the session already expired.
 *   4. Dead tokens reported by FCM are pruned at send time (pushNotificationHelper).
 */

const MAX_TOKENS_PER_FIELD = 20
const MAX_KNOWN_DEVICE_TOKENS = 50

const NATIVE_PLATFORMS = new Set(['android', 'ios', 'mobile', 'native', 'flutter', 'apk'])

/** Pull a token string out of the many shapes clients send. */
export function extractToken(body = {}) {
  const raw =
    body.token ??
    body.fcmToken ??
    body.fcm_token ??
    body.deviceToken ??
    body.device_token ??
    body.registrationToken ??
    body.registration_token
  if (typeof raw === 'string') return raw.trim()
  if (raw && typeof raw === 'object') {
    return String(raw.token || raw.fcmToken || raw.deviceToken || '').trim()
  }
  return ''
}

/** Collect every token a request wants removed (single or list). */
export function extractTokens(body = {}) {
  const list = [extractToken(body)]
  if (Array.isArray(body.tokens)) list.push(...body.tokens)
  return [...new Set(list.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()))]
}

/**
 * Native app tokens come from firebase_messaging and must get the Android payload.
 * Browser tokens (Firebase JS SDK) are Web Push tokens, even on an Android phone's Chrome.
 */
export function isNativePlatform(platform) {
  return NATIVE_PLATFORMS.has(String(platform || '').toLowerCase())
}

/**
 * Attach `token` to `userId` only. Returns the updated token counts, or null if the user is gone.
 */
export async function registerDeviceToken(userId, token, platform = 'web') {
  if (!userId || !token) return null
  const native = isNativePlatform(platform)

  // 1. The device now belongs to this account only.
  await User.updateMany(
    { _id: { $ne: userId }, $or: [{ fcmTokens: token }, { fcmTokenMobile: token }] },
    { $pull: { fcmTokens: token, fcmTokenMobile: token } },
  )

  // 2. Re-add at the end (most recent last) so the cap below drops the oldest devices.
  await User.updateOne(
    { _id: userId },
    { $pull: { fcmTokens: token, fcmTokenMobile: token, knownDeviceTokens: token } },
  )
  const push = native
    ? { fcmTokenMobile: { $each: [token], $slice: -MAX_TOKENS_PER_FIELD }, fcmTokens: { $each: [token], $slice: -MAX_TOKENS_PER_FIELD } }
    : { fcmTokens: { $each: [token], $slice: -MAX_TOKENS_PER_FIELD } }
  // History only (fraud signals), kept even after logout.
  push.knownDeviceTokens = { $each: [token], $slice: -MAX_KNOWN_DEVICE_TOKENS }
  const user = await User.findByIdAndUpdate(
    userId,
    { $push: push },
    { new: true, select: 'phone role fcmTokens fcmTokenMobile' },
  )
  if (!user) return null

  return {
    platform: native ? 'android' : 'web',
    web: user.fcmTokens?.length || 0,
    mobile: user.fcmTokenMobile?.length || 0,
    user,
  }
}

/** Detach tokens from EVERY account. Returns how many accounts were changed. */
export async function unregisterDeviceTokens(tokens) {
  const list = (Array.isArray(tokens) ? tokens : [tokens]).filter((t) => typeof t === 'string' && t.trim())
  if (!list.length) return 0
  const res = await User.updateMany(
    { $or: [{ fcmTokens: { $in: list } }, { fcmTokenMobile: { $in: list } }] },
    { $pull: { fcmTokens: { $in: list }, fcmTokenMobile: { $in: list } } },
  )
  return res?.modifiedCount || 0
}
