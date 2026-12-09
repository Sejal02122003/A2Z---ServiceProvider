import { Router } from 'express'
import { body, param } from 'express-validator'
import { protect, restrictTo } from '../middleware/auth.js'
import { validateRequest } from '../middleware/validateRequest.js'
import { USER_ROLES } from '../constants/roles.js'
import { LABOUR_GROUP_KIND } from '../models/LabourCategoryGroup.js'
import * as admin from '../controllers/adminLabourCategoryController.js'

const router = Router()

router.use(protect, restrictTo(USER_ROLES.ADMIN))

router.get('/labour-categories/tree', admin.listAllCategories)

router.post(
  '/labour-category-groups',
  [
    body('name').trim().notEmpty().withMessage('Name required'),
    body('slug').optional().trim(),
    body('description').optional().trim(),
    body('helperText').optional().trim(),
    body('kind').optional().isIn(Object.values(LABOUR_GROUP_KIND)),
    body('sortOrder').optional().isInt({ min: 0, max: 9999 }),
    body('imageUrl').optional().isString(),
  ],
  validateRequest,
  admin.createGroup,
)

router.patch(
  '/labour-category-groups/:id',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('imageUrl').optional().isString(),
  ],
  validateRequest,
  admin.patchGroup,
)

router.post(
  '/labour-categories',
  [
    body('name').trim().notEmpty().withMessage('Name required'),
    body('subtitle').optional().trim(),
    body('imageUrl').optional().isString(),
    body('sortOrder').optional().isInt({ min: 0, max: 9999 }),
  ],
  validateRequest,
  admin.createCategory,
)

router.patch(
  '/labour-categories/:id',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('imageUrl').optional().isString(),
  ],
  validateRequest,
  admin.patchCategory,
)

router.put(
  '/labour-categories/:id/gst',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('gstPercentage').isNumeric().withMessage('Must be a number'),
    body('isGstActive').isBoolean().withMessage('Must be a boolean'),
  ],
  validateRequest,
  admin.updateCategoryGst,
)

router.get(
  '/labour-categories/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.getCategory,
)

router.put(
  '/labour-categories/:id',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('imageUrl').optional().isString(),
  ],
  validateRequest,
  admin.putCategory,
)

router.post(
  '/labour-subcategories',
  [
    body('categoryId').isMongoId().withMessage('Valid category required'),
    body('name').trim().notEmpty().withMessage('Name required'),
    body('description').optional().trim(),

    body('iconUrl').optional().isString(),
  ],
  validateRequest,
  admin.createSubcategory,
)

router.get(
  '/labour-subcategories/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.getSubcategory,
)

router.patch(
  '/labour-subcategories/:id',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('categoryId').optional().isMongoId().withMessage('Invalid categoryId'),
    body('iconUrl').optional().isString(),
  ],
  validateRequest,
  admin.patchSubcategory,
)

router.post(
  '/labour-services',
  [
    body('subcategoryId').isMongoId().withMessage('Valid subcategory required'),
    body('name').trim().notEmpty().withMessage('Name required'),
    body('description').optional().trim(),
    body('basePrice').optional().isNumeric().withMessage('Base price must be a number'),
    body('hourlyPrice').optional().isNumeric().withMessage('Hourly price must be a number'),
    body('minHours').optional().isFloat({ min: 0 }),
    body('maxHours').optional().isFloat({ min: 0 }),
    body('discountType').optional().isIn(['FIXED', 'PERCENTAGE']),
    body('discountValue').optional().isNumeric(),
    body('isAllZones').optional().isBoolean(),
    body('zones').optional().isArray(),
    body('zones.*.zone').optional().isMongoId(),
    body('zones.*.price').optional().isNumeric(),
    body('isActive').optional().isBoolean(),
    body('estimatedDurationMins').optional({ nullable: true, checkFalsy: true }).isInt({ min: 0 }),
    body('iconUrl').optional().isString(),
  ],
  validateRequest,
  admin.createService,
)

router.get(
  '/labour-services/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.getService,
)

router.patch(
  '/labour-services/:id',
  [
    param('id').isMongoId().withMessage('Invalid id'),
    body('subcategoryId').optional().isMongoId().withMessage('Invalid subcategory id'),
    body('name').optional().trim().notEmpty(),
    body('description').optional().trim(),
    body('basePrice').optional().isNumeric(),
    body('hourlyPrice').optional().isNumeric(),
    body('minHours').optional().isFloat({ min: 0 }),
    body('maxHours').optional().isFloat({ min: 0 }),
    body('discountType').optional().isIn(['FIXED', 'PERCENTAGE']),
    body('discountValue').optional().isNumeric(),
    body('isAllZones').optional().isBoolean(),
    body('zones').optional().isArray(),
    body('zones.*.zone').optional().isMongoId(),
    body('zones.*.price').optional().isNumeric(),
    body('isActive').optional().isBoolean(),
    body('estimatedDurationMins').optional({ nullable: true, checkFalsy: true }).isInt({ min: 0 }),
    body('iconUrl').optional().isString(),
  ],
  validateRequest,
  admin.patchService,
)

router.delete(
  '/labour-categories/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.deleteCategory,
)

router.delete(
  '/labour-subcategories/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.deleteSubcategory,
)

router.delete(
  '/labour-services/:id',
  [param('id').isMongoId().withMessage('Invalid id')],
  validateRequest,
  admin.deleteService,
)

router.get('/labour-services/search', admin.searchServices)

export default router
