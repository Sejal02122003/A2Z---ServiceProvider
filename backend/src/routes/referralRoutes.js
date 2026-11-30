import { Router } from 'express'
import { protect } from '../middleware/auth.js'
import * as referral from '../controllers/referralController.js'

const router = Router()

// Public: used on the signup screen
router.get('/validate/:code', referral.validateCode)

router.use(protect)
router.get('/me', referral.getMySummary)
router.get('/me/list', referral.getMyList)
router.post('/apply', referral.applyCode)

export default router
