import { Router } from 'express'
import { protect } from '../middleware/auth.js'
import * as notificationController from '../controllers/notificationController.js'
import * as fcmTokenController from '../controllers/fcmTokenController.js'

const router = Router()

// Push device tokens — the ONLY two token routes in the API.
// Save: logged-in user only (account taken from the JWT). Remove: no login needed, token-only.
router.post('/token', protect, notificationController.saveFcmToken)
router.post('/remove-token', notificationController.removeFcmToken)
router.delete('/remove-token', notificationController.removeFcmToken)

// In-app notifications feed & operations (Strict user session required)
router.use(protect)

router.get('/', notificationController.getMyNotifications)
router.get('/unread-count', notificationController.getUnreadNotificationCount)
router.patch('/:id/read', notificationController.markNotificationRead)
router.post('/read-all', notificationController.markAllNotificationsRead)
router.delete('/:id', notificationController.deleteNotification)
router.delete('/', notificationController.clearAllNotifications)
router.post('/test', fcmTokenController.testNotification)

export default router

