import { Router } from 'express'
import { optionalAuth } from '../middleware/auth.js'
import * as labourCategory from '../controllers/labourCategoryController.js'

const router = Router()

router.get('/grouped', optionalAuth, labourCategory.listGrouped)

export default router
