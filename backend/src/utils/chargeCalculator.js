/**
 * Central charge calculation & role-applicability resolver for Platform Fee, GST, and Commission.
 * Supports independent toggles for User (added to Customer bill) and Service Provider (deducted from Provider share).
 */

function toCleanNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clampPct(value, fallback = 0) {
  return Math.max(0, Math.min(100, toCleanNumber(value, fallback)))
}

/**
 * Normalize raw SystemSetting document into explicit role flags without breaking legacy records.
 */
export function resolveChargeConfig(settingsDoc) {
  const s = settingsDoc?.toObject ? settingsDoc.toObject() : (settingsDoc || {})
  const pf = s.platformFee || {}
  const gst = s.gst || {}
  const comm = s.commission || {}

  const pfApplyToUser =
    pf.applyToUser !== undefined
      ? Boolean(pf.applyToUser)
      : pf.isActive !== undefined
        ? Boolean(pf.isActive)
        : true
  const pfApplyToProvider =
    pf.applyToProvider !== undefined ? Boolean(pf.applyToProvider) : false

  const gstApplyToUser =
    gst.applyToUser !== undefined
      ? Boolean(gst.applyToUser)
      : gst.isActive !== undefined
        ? Boolean(gst.isActive)
        : true
  const gstApplyToProvider =
    gst.applyToProvider !== undefined ? Boolean(gst.applyToProvider) : false
  const gstDefaultPct = clampPct(gst.defaultPercentage ?? s.gstPercentage ?? 0, 0)

  const commApplyToUser =
    comm.applyToUser !== undefined ? Boolean(comm.applyToUser) : false
  const commApplyToProvider =
    comm.applyToProvider !== undefined
      ? Boolean(comm.applyToProvider)
      : comm.isActive !== undefined
        ? Boolean(comm.isActive)
        : true

  return {
    platformFee: {
      type: pf.type === 'percentage' ? 'percentage' : 'fixed',
      value: Math.max(0, toCleanNumber(pf.value, 0)),
      isActive: pfApplyToUser || pfApplyToProvider,
      applyToUser: pfApplyToUser,
      applyToProvider: pfApplyToProvider,
    },
    gst: {
      defaultPercentage: gstDefaultPct,
      isActive: gstApplyToUser || gstApplyToProvider,
      applyToUser: gstApplyToUser,
      applyToProvider: gstApplyToProvider,
    },
    commission: {
      type: comm.type || 'global',
      globalPercentage: clampPct(comm.globalPercentage ?? 10, 10),
      isActive: commApplyToUser || commApplyToProvider,
      applyToUser: commApplyToUser,
      applyToProvider: commApplyToProvider,
    },
  }
}

/**
 * Resolve effective GST percentage from category with global default fallback.
 * Note: global GST role toggles act as master switches in computeBookingCharges.
 */
export function resolveCategoryGstPercentage(category, settingsDocOrConfig) {
  const config =
    settingsDocOrConfig?.gst?.defaultPercentage !== undefined
      ? settingsDocOrConfig
      : resolveChargeConfig(settingsDocOrConfig)
  const fallbackPct = config.gst.defaultPercentage

  if (!category) return fallbackPct
  if (category.isGstActive === false) return 0
  const catPct = toCleanNumber(category.gstPercentage, 0)
  return catPct > 0 ? catPct : fallbackPct
}

/**
 * Calculate user-billed and provider-deducted charges for a booking.
 * - Customer pays: basePrice + platformFee + taxes + userCommissionAmount
 * - Service Provider earns (laborShare): basePrice - commissionAmount - providerPlatformFee - providerTaxes
 */
export function computeBookingCharges({
  basePrice,
  settings,
  gstPercentage = 0,
  rawGstAmount = null,
}) {
  const safeBase = Math.max(0, toCleanNumber(basePrice, 0))
  const config = resolveChargeConfig(settings)

  const rawPlatformFee =
    config.platformFee.type === 'fixed'
      ? config.platformFee.value
      : (safeBase * config.platformFee.value) / 100

  const platformFee = config.platformFee.applyToUser ? rawPlatformFee : 0
  const providerPlatformFee = config.platformFee.applyToProvider ? rawPlatformFee : 0

  const baseGst =
    rawGstAmount !== null && rawGstAmount !== undefined
      ? Math.max(0, toCleanNumber(rawGstAmount, 0))
      : gstPercentage > 0
        ? (safeBase * gstPercentage) / 100
        : 0

  const taxes = config.gst.applyToUser ? baseGst : 0
  const providerTaxes = config.gst.applyToProvider ? baseGst : 0

  const baseCommission =
    config.commission.type === 'global'
      ? (safeBase * config.commission.globalPercentage) / 100
      : 0

  const userCommissionAmount = config.commission.applyToUser ? baseCommission : 0
  const commissionAmount = config.commission.applyToProvider ? baseCommission : 0

  const totalAmount = safeBase + platformFee + taxes + userCommissionAmount
  const totalProviderDeductions =
    commissionAmount + providerPlatformFee + providerTaxes
  const laborShare = Math.round(Math.max(0, safeBase - totalProviderDeductions))

  const effectiveGstPct =
    safeBase > 0 && baseGst > 0
      ? Math.round((baseGst / safeBase) * 10000) / 100
      : clampPct(gstPercentage || config.gst.defaultPercentage, 0)

  return {
    config,
    rawPlatformFee,
    baseGst,
    baseCommission,
    platformFee,
    taxes,
    userCommissionAmount,
    totalAmount,
    providerPlatformFee,
    providerTaxes,
    commissionAmount,
    totalProviderDeductions,
    laborShare,
    chargeConfigSnapshot: {
      platformFee: {
        applyToUser: config.platformFee.applyToUser,
        applyToProvider: config.platformFee.applyToProvider,
        type: config.platformFee.type,
        value: config.platformFee.value,
      },
      gst: {
        applyToUser: config.gst.applyToUser,
        applyToProvider: config.gst.applyToProvider,
        percentage: effectiveGstPct,
      },
      commission: {
        applyToUser: config.commission.applyToUser,
        applyToProvider: config.commission.applyToProvider,
        percentage: config.commission.globalPercentage,
      },
    },
  }
}

/**
 * Total platform charges (user-billed collected in cash + provider-side deductions)
 * that Admin recovers when settling a cash booking or auditing collections.
 */
export function getBookingTotalAdminRecovery(booking) {
  if (!booking) return 0
  return (
    Math.max(0, toCleanNumber(booking.platformFee, 0)) +
    Math.max(0, toCleanNumber(booking.providerPlatformFee, 0)) +
    Math.max(0, toCleanNumber(booking.taxes, 0)) +
    Math.max(0, toCleanNumber(booking.providerTaxes, 0)) +
    Math.max(0, toCleanNumber(booking.commissionAmount, 0)) +
    Math.max(0, toCleanNumber(booking.userCommissionAmount, 0))
  )
}

/**
 * Normalize minimumBookingAmount configuration from SystemSetting (handles object or legacy number).
 */
export function resolveMinimumBookingConfig(settingsDoc) {
  const s = settingsDoc?.toObject ? settingsDoc.toObject() : (settingsDoc || {})
  const raw = s.minimumBookingAmount

  if (typeof raw === 'number' || typeof raw === 'string') {
    const amount = Math.max(0, Math.round(toCleanNumber(raw, 0) * 100) / 100)
    return {
      isActive: amount > 0,
      amount,
      effectiveMinimum: amount,
    }
  }

  const obj = raw && typeof raw === 'object' ? raw : {}
  const amount = Math.max(0, Math.round(toCleanNumber(obj.amount, 0) * 100) / 100)
  const isActive = obj.isActive !== undefined ? Boolean(obj.isActive) && amount > 0 : amount > 0

  return {
    isActive,
    amount,
    effectiveMinimum: isActive ? amount : 0,
  }
}

/**
 * Evaluate whether a booking total satisfies the admin-configured minimum booking amount.
 */
export function evaluateMinimumBookingAmount(bookingAmount, settingsDoc) {
  const cfg = resolveMinimumBookingConfig(settingsDoc)
  const currentAmount = Math.max(0, Math.round(toCleanNumber(bookingAmount, 0) * 100) / 100)
  const minimumAmount = cfg.effectiveMinimum

  if (!cfg.isActive || minimumAmount <= 0) {
    return {
      isActive: false,
      minimumAmount: 0,
      configuredAmount: cfg.amount,
      currentAmount,
      shortfall: 0,
      isMet: true,
      message: '',
    }
  }

  const shortfall = Math.max(0, Math.round((minimumAmount - currentAmount) * 100) / 100)
  const isMet = currentAmount + 1e-6 >= minimumAmount

  return {
    isActive: true,
    minimumAmount,
    configuredAmount: cfg.amount,
    currentAmount,
    shortfall: isMet ? 0 : shortfall,
    isMet,
    message: isMet
      ? ''
      : `Minimum booking amount of ₹${minimumAmount.toLocaleString('en-IN')} is required. Your booking amount is ₹${currentAmount.toLocaleString('en-IN')} — please add ₹${shortfall.toLocaleString('en-IN')} more to proceed.`,
  }
}

/**
 * Normalize specialOffer first-N-orders limit config from SystemSetting.
 * Default: { isActive: true, maxEligibleOrders: 3 } (applies special offers to customer's first 3 orders).
 */
export function resolveSpecialOfferConfig(settingsDoc) {
  const s = settingsDoc?.toObject ? settingsDoc.toObject() : (settingsDoc || {})
  const raw = s.specialOffer && typeof s.specialOffer === 'object' ? s.specialOffer : {}

  const isActive = raw.isActive !== undefined ? Boolean(raw.isActive) : true
  const parsedCount =
    raw.maxEligibleOrders !== undefined && raw.maxEligibleOrders !== null
      ? Math.max(0, Math.floor(toCleanNumber(raw.maxEligibleOrders, 3)))
      : 3

  return {
    isActive,
    maxEligibleOrders: parsedCount,
    effectiveMaxOrders: isActive ? parsedCount : null,
  }
}

export const DEFAULT_FIRST_USER_OFFER_POPUP = Object.freeze({
  isEnabled: true,
  badgeText: 'First-User Exclusive',
  title: 'Welcome! Your First-Order Offers Are Unlocked',
  subtitle: 'Enjoy your registration wallet bonus and exclusive discounted service deals from Admin.',
  highlights: [
    'Instant checkout savings from your A2Z Welcome Wallet Bonus',
    'Special discounted prices unlocked on your first orders',
    'Valid across Salon, Cleaning, AC, Electrical & more',
  ],
  bannerImageUrl: '',
  ctaText: 'Book & Claim Offer',
  secondaryCtaText: 'View Wallet',
  showWelcomeBonus: true,
  showDiscountedServices: true,
  maxServicesToShow: 6,
})

/**
 * Normalize Admin-configurable First-User Offers Popup content from SystemSetting.
 */
export function resolveFirstUserOfferPopupConfig(settingsDoc) {
  const s = settingsDoc?.toObject ? settingsDoc.toObject() : (settingsDoc || {})
  const raw =
    s.firstUserOfferPopup && typeof s.firstUserOfferPopup === 'object'
      ? s.firstUserOfferPopup
      : {}

  const title =
    raw.title !== undefined && String(raw.title).trim()
      ? String(raw.title).trim()
      : DEFAULT_FIRST_USER_OFFER_POPUP.title
  const subtitle =
    raw.subtitle !== undefined
      ? String(raw.subtitle).trim()
      : DEFAULT_FIRST_USER_OFFER_POPUP.subtitle
  const badgeText =
    raw.badgeText !== undefined
      ? String(raw.badgeText).trim()
      : DEFAULT_FIRST_USER_OFFER_POPUP.badgeText
  const ctaText =
    raw.ctaText !== undefined && String(raw.ctaText).trim()
      ? String(raw.ctaText).trim()
      : DEFAULT_FIRST_USER_OFFER_POPUP.ctaText
  const secondaryCtaText =
    raw.secondaryCtaText !== undefined
      ? String(raw.secondaryCtaText).trim()
      : DEFAULT_FIRST_USER_OFFER_POPUP.secondaryCtaText

  const highlights = Array.isArray(raw.highlights)
    ? raw.highlights.map((item) => String(item || '').trim()).filter(Boolean)
    : [...DEFAULT_FIRST_USER_OFFER_POPUP.highlights]

  const parsedLimit = Number(raw.maxServicesToShow)
  const maxServicesToShow = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(12, Math.floor(parsedLimit)))
    : DEFAULT_FIRST_USER_OFFER_POPUP.maxServicesToShow

  return {
    isEnabled: raw.isEnabled !== undefined ? Boolean(raw.isEnabled) : DEFAULT_FIRST_USER_OFFER_POPUP.isEnabled,
    badgeText,
    title,
    subtitle,
    highlights,
    bannerImageUrl: raw.bannerImageUrl !== undefined ? String(raw.bannerImageUrl || '').trim() : '',
    ctaText,
    secondaryCtaText,
    showWelcomeBonus:
      raw.showWelcomeBonus !== undefined
        ? Boolean(raw.showWelcomeBonus)
        : DEFAULT_FIRST_USER_OFFER_POPUP.showWelcomeBonus,
    showDiscountedServices:
      raw.showDiscountedServices !== undefined
        ? Boolean(raw.showDiscountedServices)
        : DEFAULT_FIRST_USER_OFFER_POPUP.showDiscountedServices,
    maxServicesToShow,
  }
}
