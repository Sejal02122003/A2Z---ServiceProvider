import { Router } from 'express'
import { protect, restrictTo } from '../middleware/auth.js'
import { USER_ROLES } from '../constants/roles.js'
import * as admin from '../controllers/adminReferralController.js'

const router = Router()

router.use(protect, restrictTo(USER_ROLES.ADMIN))

router.get('/settings', admin.getSettings)
router.put('/settings', admin.putSettings)
router.get('/stats', admin.getStats)
router.patch('/users/:userId', admin.setReferrerBlocked)
router.get('/', admin.listReferrals)
router.get('/:id', admin.getReferralDetail)
router.post('/:id/approve', admin.approve)
router.post('/:id/reject', admin.reject)
router.post('/:id/reverse', admin.reverse)

export default router
