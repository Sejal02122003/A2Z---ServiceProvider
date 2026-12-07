import { Router } from 'express'
import { protect } from '../middleware/auth.js'
import * as fcmTokenController from '../controllers/fcmTokenController.js'

const router = Router()

// Token save/remove live in ONE place only:
//   POST /api/v1/notifications/token          (save, login required)
//   POST /api/v1/notifications/remove-token   (remove, no login needed)

// Test dispatch requires full authentication
router.post('/test', protect, fcmTokenController.testNotification)

export default router
