import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { InAppNotification } from '../models/InAppNotification.js'
import { User } from '../models/User.js'
import { sendNotificationToUser } from '../utils/pushNotificationHelper.js'
import {
  extractToken,
  extractTokens,
  registerDeviceToken,
  unregisterDeviceTokens,
} from '../services/deviceTokenService.js'

/**
 * GET /api/v1/notifications
 * Fetch authenticated user's notifications (Customer, Labour, Contractor)
 * Query params: page, limit, unreadOnly, type
 */
export const getMyNotifications = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, unreadOnly = false, type } = req.query
  const userId = req.user._id
  const skip = (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit))

  const query = { userId }
  if (String(unreadOnly) === 'true') {
    query.read = false
  }
  if (type) {
    query.type = type
  }

  const [total, unreadCount, notifications] = await Promise.all([
    InAppNotification.countDocuments(query),
    InAppNotification.countDocuments({ userId, read: false }),
    InAppNotification.find(query)
      .populate('bookingId', 'status scheduledAt timeSlot date address type')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
  ])

  return sendSuccess(res, {
    data: {
      notifications,
      unreadCount,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(total / Number(limit)) || 1,
      },
    },
  })
})

/**
 * GET /api/v1/notifications/unread-count
 * Returns total unread notification count for the authenticated user
 */
export const getUnreadNotificationCount = asyncHandler(async (req, res) => {
  const userId = req.user._id
  const unreadCount = await InAppNotification.countDocuments({ userId, read: false })
  return sendSuccess(res, { data: { unreadCount } })
})

/**
 * PATCH /api/v1/notifications/:id/read
 * Mark a single in-app notification as read (Strict recipient ownership)
 */
export const markNotificationRead = asyncHandler(async (req, res) => {
  const { id } = req.params
  const userId = req.user._id

  const notification = await InAppNotification.findOneAndUpdate(
    { _id: id, userId },
    { $set: { read: true, readAt: new Date() } },
    { new: true }
  )

  if (!notification) {
    return sendError(res, {
      message: 'Notification not found or access denied',
      statusCode: HTTP_STATUS.NOT_FOUND,
    })
  }

  return sendSuccess(res, { data: { notification } })
})

/**
 * POST /api/v1/notifications/read-all
 * Mark all notifications for the authenticated user as read
 */
export const markAllNotificationsRead = asyncHandler(async (req, res) => {
  const userId = req.user._id

  await InAppNotification.updateMany(
    { userId, read: false },
    { $set: { read: true, readAt: new Date() } }
  )

  return sendSuccess(res, { message: 'All notifications marked as read' })
})

/**
 * POST /api/v1/notifications/token   — THE ONE route that saves a push token (web + Android APK).
 * Auth: Bearer JWT required. The account comes from the JWT only, never from the body,
 * so a logged-out device can never (re)attach itself to an account.
 * Body: { token: string, platform: 'web' | 'android' | 'mobile' }
 */
export const saveFcmToken = asyncHandler(async (req, res) => {
  const body = req.body || {}
  const token = extractToken(body)
  if (!token) {
    return sendError(res, {
      message: 'Token is required and must be a valid non-empty string',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'MISSING_TOKEN',
    })
  }

  const result = await registerDeviceToken(req.user._id, token, body.platform || 'web')
  if (!result) {
    return sendError(res, { message: 'User not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  console.log(`[FCM] Token saved (${result.platform}) for user ${result.user.phone || req.user._id} | web=${result.web} mobile=${result.mobile}`)
  return sendSuccess(res, {
    message: 'FCM token registered successfully',
    data: { platform: result.platform, webTokens: result.web, mobileTokens: result.mobile },
  })
})

/**
 * POST|DELETE /api/v1/notifications/remove-token   — THE ONE route that deletes a push token.
 * Auth: not required (the session may already be expired at logout). Holding the token proves
 * the device; it is removed from EVERY account so that device gets no more pushes.
 * Body: { token: string } or { tokens: string[] }
 */
export const removeFcmToken = asyncHandler(async (req, res) => {
  const tokens = extractTokens(req.body || {})
  if (!tokens.length) {
    return sendError(res, {
      message: 'Token is required and must be a valid non-empty string',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'MISSING_TOKEN',
    })
  }

  const accounts = await unregisterDeviceTokens(tokens)
  console.log(`[FCM] Removed ${tokens.length} token(s) from ${accounts} account(s)`)
  return sendSuccess(res, { message: 'FCM token removed successfully', data: { removedFrom: accounts } })
})

/**
 * DELETE /api/v1/notifications/:id
 * Remove a single notification for the authenticated user
 */
export const deleteNotification = asyncHandler(async (req, res) => {
  const { id } = req.params
  const userId = req.user._id

  const notification = await InAppNotification.findOneAndDelete({ _id: id, userId })

  if (!notification) {
    return sendError(res, {
      message: 'Notification not found or access denied',
      statusCode: HTTP_STATUS.NOT_FOUND,
    })
  }

  return sendSuccess(res, { message: 'Notification removed successfully' })
})

/**
 * DELETE /api/v1/notifications
 * Clear all notifications (or read-only notifications) for the authenticated user
 * Query params: readOnly (boolean)
 */
export const clearAllNotifications = asyncHandler(async (req, res) => {
  const { readOnly = false } = req.query
  const userId = req.user._id

  const query = { userId }
  if (String(readOnly) === 'true') {
    query.read = true
  }

  const result = await InAppNotification.deleteMany(query)

  return sendSuccess(res, {
    message: 'Notifications cleared successfully',
    data: { deletedCount: result.deletedCount },
  })
})
