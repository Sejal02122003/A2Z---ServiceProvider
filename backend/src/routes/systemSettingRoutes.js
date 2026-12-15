import { Router } from 'express'
import { body } from 'express-validator'
import { protect, restrictTo } from '../middleware/auth.js'
import { validateRequest } from '../middleware/validateRequest.js'
import { USER_ROLES } from '../constants/roles.js'
import { uploadMediaMulter } from '../middleware/uploadMiddleware.js'
import * as settings from '../controllers/systemSettingController.js'

const router = Router()

// Public route — returns non-sensitive global settings (time slots, payment modes, branding, role charge toggles)
router.get('/public', async (req, res) => {
  try {
    const { SystemSetting, DEFAULT_SUPPORT_CONTACT } = await import('../models/SystemSetting.js')
    const { WalletSetting } = await import('../models/WalletSetting.js')
    const { sendSuccess } = await import('../utils/apiResponse.js')
    const {
      resolveChargeConfig,
      resolveMinimumBookingConfig,
      resolveSpecialOfferConfig,
      resolveFirstUserOfferPopupConfig,
    } = await import('../utils/chargeCalculator.js')
    const [settings, walletSettings] = await Promise.all([
      SystemSetting.findOne({ configKey: 'master_config' }),
      WalletSetting.findOne({ configKey: 'master_wallet_config' }).lean(),
    ])
    const timeSlots = settings?.timeSlots || ['08:00 AM', '10:00 AM', '12:00 PM', '02:00 PM', '04:00 PM', '06:00 PM']
    const freeTrialMessage = settings?.freeTrialMessage || 'Welcome! Enjoy your free trial period.'
    const paymentModes = settings?.paymentModes || { cashEnabled: true, onlineEnabled: true }
    const branding = settings?.branding || { logoUrl: null, faviconUrl: null }
    const welcomeKitFee = settings?.welcomeKitFee ?? 999
    const supportContact = settings?.supportContact || DEFAULT_SUPPORT_CONTACT
    const chargeConfig = resolveChargeConfig(settings)
    const minimumBookingAmount = resolveMinimumBookingConfig(settings)
    const specialOffer = resolveSpecialOfferConfig(settings)
    const firstUserOfferPopup = resolveFirstUserOfferPopupConfig(settings)
    const welcomeBonus = {
      enabled: walletSettings?.enabled !== false && walletSettings?.welcomeBonusEnabled !== false,
      amount: Number(walletSettings?.welcomeBonusAmount ?? 1000),
    }
    return sendSuccess(res, {
      data: {
        timeSlots,
        freeTrialMessage,
        paymentModes,
        branding,
        welcomeKitFee,
        supportContact,
        platformFee: chargeConfig.platformFee,
        gst: chargeConfig.gst,
        gstPercentage: chargeConfig.gst.defaultPercentage,
        commission: chargeConfig.commission,
        minimumBookingAmount,
        specialOffer,
        firstUserOfferPopup,
        welcomeBonus,
      },
    })
  } catch (e) {
    res.status(500).json({ success: false, message: 'Could not load public settings' })
  }
})

// Only Admins can manage System Settings
router.use(protect, restrictTo(USER_ROLES.ADMIN))

router.get('/', settings.getSystemSettings)

router.patch(
  '/platform-fees',
  [
    body('type').optional().isIn(['fixed', 'percentage']),
    body('value').optional().isNumeric(),
    body('isActive').optional().isBoolean(),
    body('applyToUser').optional().isBoolean(),
    body('applyToProvider').optional().isBoolean(),
  ],
  validateRequest,
  settings.updatePlatformFees,
)

router.patch(
  '/commission',
  [
    body('type').optional().isIn(['global', 'category', 'service']),
    body('globalPercentage').optional().isNumeric(),
    body('isActive').optional().isBoolean(),
    body('applyToUser').optional().isBoolean(),
    body('applyToProvider').optional().isBoolean(),
  ],
  validateRequest,
  settings.updateCommission,
)

router.patch(
  '/labour-cash-limit',
  [
    body('labourCashLimit').isNumeric().withMessage('Service Provider cash limit is required'),
  ],
  validateRequest,
  settings.updateLabourCashLimit,
)



router.patch(
  '/gst',
  [
    body('gstPercentage').optional().isNumeric().withMessage('GST percentage must be numeric'),
    body('defaultPercentage').optional().isNumeric().withMessage('Default GST percentage must be numeric'),
    body('isActive').optional().isBoolean(),
    body('applyToUser').optional().isBoolean(),
    body('applyToProvider').optional().isBoolean(),
  ],
  validateRequest,
  settings.updateGstPercentage,
)

router.patch(
  '/penalty',
  [
    body('cancellationPenalty').isNumeric().withMessage('Cancellation penalty is required'),
  ],
  validateRequest,
  settings.updateCancellationPenalty,
)

router.patch(
  '/time-slots',
  [
    body('timeSlots').isArray({ min: 1 }).withMessage('timeSlots must be a non-empty array'),
    body('timeSlots.*').isString().trim().notEmpty().withMessage('Each time slot must be a non-empty string'),
  ],
  validateRequest,
  settings.updateTimeSlots,
)

router.patch(
  '/user-subscription-toggle',
  [
    body('isUserSubscriptionEnabled').isBoolean().withMessage('isUserSubscriptionEnabled must be a boolean'),
  ],
  validateRequest,
  settings.updateUserSubscriptionToggle,
)

router.patch(
  '/dynamic-subscription',
  [
    body('dailySubscriptionPrice').optional().isNumeric(),
    body('freeTrialDays').optional().isNumeric(),
    body('freeTrialMessage').optional().isString().trim(),
    body('subscriptionStartHour').optional().isNumeric(),
    body('subscriptionEndHour').optional().isNumeric(),
  ],
  validateRequest,
  settings.updateDynamicSubscriptionSettings,
)

router.patch(
  '/max-hour-discount',
  [
    body('maxHourDiscountPercentage').isNumeric().withMessage('maxHourDiscountPercentage is required'),
  ],
  validateRequest,
  settings.updateMaxHourDiscount,
)

router.patch(
  '/welcome-kit-fee',
  [
    body('welcomeKitFee').isNumeric().withMessage('welcomeKitFee is required').custom((v) => Number(v) >= 0).withMessage('welcomeKitFee cannot be negative'),
  ],
  validateRequest,
  settings.updateWelcomeKitFee,
)

router.patch(
  '/minimum-booking-amount',
  [
    body('amount').optional().isNumeric().withMessage('Minimum booking amount must be numeric'),
    body('minimumBookingAmount').optional().isNumeric().withMessage('Minimum booking amount must be numeric'),
    body('isActive').optional().isBoolean().withMessage('isActive must be a boolean'),
  ],
  validateRequest,
  settings.updateMinimumBookingAmount,
)

router.patch(
  '/special-offer',
  [
    body('isActive').optional().isBoolean().withMessage('isActive must be a boolean'),
    body('maxEligibleOrders')
      .optional()
      .isNumeric()
      .withMessage('maxEligibleOrders must be numeric')
      .custom((v) => Number(v) >= 0)
      .withMessage('maxEligibleOrders cannot be negative'),
  ],
  validateRequest,
  settings.updateSpecialOfferSettings,
)

router.patch(
  '/first-user-offer-popup',
  [
    body('isEnabled').optional().isBoolean(),
    body('badgeText').optional().isString().trim(),
    body('title').optional().isString().trim(),
    body('subtitle').optional().isString().trim(),
    body('highlights').optional(),
    body('bannerImageUrl').optional().isString().trim(),
    body('ctaText').optional().isString().trim(),
    body('secondaryCtaText').optional().isString().trim(),
    body('showWelcomeBonus').optional().isBoolean(),
    body('showDiscountedServices').optional().isBoolean(),
    body('maxServicesToShow').optional().isNumeric(),
  ],
  validateRequest,
  settings.updateFirstUserOfferPopup,
)

// Spaces, dashes and brackets are allowed while typing; short codes like 112 are valid for calls
const phoneField = (field, label, minDigits) =>
  body(field)
    .optional()
    .isString()
    .customSanitizer((v) => String(v).replace(/[\s\-()]/g, ''))
    .matches(new RegExp(`^\\+?\\d{${minDigits},15}$`))
    .withMessage(`${label} must be a valid phone number (${minDigits}-15 digits)`)

router.patch(
  '/support-contact',
  [
    phoneField('supportPhone', 'Call support number', 3),
    phoneField('emergencyPhone', 'Emergency number', 3),
    phoneField('whatsappNumber', 'WhatsApp number', 10),
    body('supportEmail').optional().isString().trim().isEmail().withMessage('Support email must be a valid email address'),
  ],
  validateRequest,
  settings.updateSupportContact,
)

router.patch(
  '/payment-modes',
  [
    body('cashEnabled').optional().isBoolean(),
    body('onlineEnabled').optional().isBoolean(),
  ],
  validateRequest,
  settings.updatePaymentModes,
)

router.patch(
  '/simulated-opportunities-toggle',
  [
    body('simulatedOpportunitiesEnabled').isBoolean().withMessage('simulatedOpportunitiesEnabled must be a boolean'),
  ],
  validateRequest,
  settings.updateSimulatedOpportunitiesToggle,
)

router.post(
  '/branding',
  uploadMediaMulter,
  [
    body('type').isIn(['logo', 'favicon']).withMessage('type must be logo or favicon'),
  ],
  validateRequest,
  settings.uploadBranding
)

router.delete(
  '/branding/:type',
  settings.deleteBranding
)

export default router
