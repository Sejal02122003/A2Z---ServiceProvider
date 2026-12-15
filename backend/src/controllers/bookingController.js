import { Booking } from '../models/Booking.js'
import { LabourSubcategory } from '../models/LabourSubcategory.js'
import { LabourService } from '../models/LabourService.js'
import { ServicePackage } from '../models/ServicePackage.js'
import { SystemSetting } from '../models/SystemSetting.js'
import { Zone } from '../models/Zone.js'
import { isValidCoords, resolveBookingZone } from '../utils/zoneGeo.js'
import { Wallet } from '../models/Wallet.js'
import { AdminWallet } from '../models/AdminWallet.js'
import { Invoice } from '../models/Invoice.js'
import { INVOICE_STATUS } from '../constants/workforceConstants.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { getBookingLabourPool } from '../utils/labourShare.js'
import {
  computeBookingCharges,
  resolveCategoryGstPercentage,
  getBookingTotalAdminRecovery,
  evaluateMinimumBookingAmount,
} from '../utils/chargeCalculator.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { parseISTDateTime } from '../utils/dateHelper.js'
import { recordLateFeeIncident, recordBounceIncident } from '../services/penaltyService.js'
import {
  getCustomerCancellationEligibility,
  processCustomerCancellation,
  checkCustomerBookingRestriction,
} from '../services/bookingCancellationService.js'
import { getMultipleLaboursStats } from '../services/labourStatsService.js'
import { queueReferralCheck } from '../services/referralService.js'
import { providerIdsOf } from '../utils/referralRules.js'
import { getSpecialOfferEligibilityForUser } from '../services/specialOfferService.js'
import {
  resolveServiceChargePrice,
  isHourlyChargeService,
  resolveServiceBillingHours,
} from '../utils/serviceCharge.js'

/** How this user relates to the booking: 'PROVIDER' (doing the job), 'ADMIN' or 'CUSTOMER' */
function bookingActorRole(booking, user) {
  const uid = String(user._id)
  const assigned =
    providerIdsOf(booking).includes(uid) ||
    booking.acceptedLabourIds?.some((id) => String(id) === uid)
  if (assigned) return 'PROVIDER'
  return user.role === 'admin' ? 'ADMIN' : 'CUSTOMER'
}

export function formatDurationHuman(mins) {
  const m = Math.max(1, Math.round(Number(mins) || 45))
  const hrs = Math.floor(m / 60)
  const remainingMins = m % 60
  if (hrs > 0 && remainingMins > 0) {
    return `${hrs} hr ${remainingMins} mins (${m} mins)`
  }
  if (hrs > 0 && remainingMins === 0) {
    return `${hrs} hr${hrs > 1 ? 's' : ''} (${m} mins)`
  }
  return `${m} mins`
}

export const calculateBill = asyncHandler(async (req, res) => {
  const { serviceId, subServiceId, packageId, hours: rawHours = 1, quantity = 1, address, contractorServices } = req.body
  const hours = parseFloat(rawHours) || 1 // supports 0.5 = 30 min

  let matchedZone = null
  if (address) {
    const activeZones = await Zone.find({ isActive: true }).lean()
    matchedZone = activeZones.find(z => address.toLowerCase().includes(z.city.toLowerCase()))
  }

  let settings = await SystemSetting.findOne({ configKey: 'master_config' })
  if (!settings) {
    settings = await SystemSetting.create({ configKey: 'master_config' })
  }

  const specialOfferEligibility = await getSpecialOfferEligibilityForUser(req.user?._id, settings)

  // ----------------------------------------------------
  // CASE 1: Predefined Service Package Pricing
  // ----------------------------------------------------
  if (packageId) {
    const pkg = await ServicePackage.findById(packageId).lean()
    if (!pkg) {
      return sendError(res, { message: 'Service package not found', statusCode: HTTP_STATUS.NOT_FOUND })
    }
    if (pkg.status !== 'ACTIVE') {
      return sendError(res, { message: 'Selected package is not active or available', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    const now = new Date()
    if (pkg.validFrom && new Date(pkg.validFrom) > now) {
      return sendError(res, { message: 'This package offer has not started yet', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    if (pkg.validUntil && new Date(pkg.validUntil) < now) {
      return sendError(res, { message: 'This package offer has expired', statusCode: HTTP_STATUS.BAD_REQUEST })
    }

    // Zone validation if address is supplied
    if (matchedZone && !pkg.isAllZones && pkg.zones && pkg.zones.length > 0) {
      const zoneMatch = pkg.zones.some(z => String(z) === String(matchedZone._id))
      if (!zoneMatch) {
        return sendError(res, { message: 'This package is not available in your selected location', statusCode: HTTP_STATUS.BAD_REQUEST })
      }
    }

    // Verify all inclusion services are currently active
    for (const inc of (pkg.inclusions || [])) {
      if (inc.serviceId) {
        const srv = await LabourService.findById(inc.serviceId).lean()
        if (!srv || !srv.isActive) {
          return sendError(res, {
            message: `Package inclusion "${inc.name || 'Service'}" is currently unavailable`,
            statusCode: HTTP_STATUS.BAD_REQUEST
          })
        }
      }
    }

    const packagePrice = Number(pkg.price) || 0
    const originalPrice = Number(pkg.originalPrice) || packagePrice
    const serviceDiscount = Math.max(0, originalPrice - packagePrice)
    const subTotal = packagePrice
    const originalSubTotal = originalPrice
    const basePrice = subTotal
    const maxHourDiscount = 0

    let gstPercentage = 0
    if (pkg.categoryId) {
      const { LabourCategory } = await import('../models/LabourCategory.js')
      const category = await LabourCategory.findById(pkg.categoryId)
      gstPercentage = resolveCategoryGstPercentage(category, settings)
    } else {
      gstPercentage = resolveCategoryGstPercentage(null, settings)
    }

    const charges = computeBookingCharges({
      basePrice,
      settings,
      gstPercentage,
    })
    const platformFee = charges.platformFee
    const taxes = charges.taxes
    const userCommissionAmount = charges.userCommissionAmount
    const totalAmount = charges.totalAmount
    const commissionAmount = charges.commissionAmount
    const laborShare = charges.laborShare

    let walletInfo = {
      enabled: false,
      walletBalance: 0,
      availableBalance: 0,
      maxWalletDiscount: 0,
      actualWalletDiscount: 0,
      discountPercentage: 0,
      percentage: 0,
      minimumBookingAmount: 0,
    }
    if (req.user?._id) {
      try {
        const { calculateWalletDiscount } = await import('../services/userWalletService.js')
        walletInfo = await calculateWalletDiscount(req.user._id, totalAmount)
      } catch (err) {
        console.error('[WALLET_ERROR] Error in calculateBill wallet calculation:', err)
      }
    }

    const breakdown = (pkg.inclusions || []).map(inc => ({
      serviceId: inc.serviceId,
      name: inc.name,
      brand: inc.brand || '',
      quantity: inc.quantity || 1,
      duration: inc.duration || '',
      description: inc.description || '',
      hourlyRate: 0,
      subTotal: 0,
      savings: 0,
    }))

    const minimumBooking = evaluateMinimumBookingAmount(totalAmount, settings)

    return sendSuccess(res, {
      data: {
        isPackage: true,
        package: {
          _id: pkg._id,
          name: pkg.name,
          slug: pkg.slug,
          price: pkg.price,
          originalPrice: pkg.originalPrice,
          savings: serviceDiscount,
          inclusions: pkg.inclusions,
          exclusions: pkg.exclusions,
          termsAndConditions: pkg.termsAndConditions,
          badge: pkg.badge,
          imageUrl: pkg.imageUrl,
          estimatedDurationMins: pkg.estimatedDurationMins,
        },
        originalSubTotal,
        serviceDiscount,
        subTotal,
        maxHourDiscount: 0,
        totalSavings: serviceDiscount,
        basePrice,
        platformFee,
        providerPlatformFee: charges.providerPlatformFee,
        taxes,
        providerTaxes: charges.providerTaxes,
        userCommissionAmount,
        totalAmount,
        minimumBooking,
        specialOffer: specialOfferEligibility,
        totalDurationMins: Number(pkg.estimatedDurationMins || 60) * (Number(quantity) || 1),
        formattedDuration: formatDurationHuman(Number(pkg.estimatedDurationMins || 60) * (Number(quantity) || 1)),
        estimatedDurationMins: Number(pkg.estimatedDurationMins || 60) * (Number(quantity) || 1),
        commissionAmount,
        laborShare,
        chargeConfig: charges.config,
        paymentModes: settings.paymentModes || { cashEnabled: true, onlineEnabled: true },
        breakdown,
        walletInfo,
        checkout: {
          eligibleOrderAmount: totalAmount,
          minimumBooking,
          walletBalance: walletInfo?.walletBalance ?? 0,
          walletUsagePercentage: walletInfo?.walletUsagePercentage ?? walletInfo?.percentage ?? 0,
          maxWalletUsage: walletInfo?.maxWalletUsage ?? walletInfo?.maxWalletDiscount ?? 0,
          walletDeduction: walletInfo?.walletDeduction ?? walletInfo?.actualWalletDiscount ?? 0,
          remainingPayable: walletInfo?.remainingPayable ?? Math.max(0, totalAmount - (walletInfo?.walletDeduction ?? 0)),
        },
        restriction: await checkCustomerBookingRestriction(req.user?._id),
      }
    })
  }

  // ----------------------------------------------------
  // CASE 2: Individual / Contractor Standard Services
  // ----------------------------------------------------
  const resolveHourlyRate = async (sId, ssId = subServiceId) => {
    const service = await LabourService.findById(sId)
    let hourlyRate = 0
    let originalHourlyRate = 0
    let discountType = 'PERCENTAGE'
    let discountValue = 0
    let offerBadge = ''
    let name = ''
    let categoryId = null
    if (service) {
      const serviceFallbackPrice = resolveServiceChargePrice(service)
      let hasExplicitSubDiscount = false
      if (ssId && Array.isArray(service.subServices)) {
        const foundSub = service.subServices.find(ss => String(ss._id) === String(ssId))
        if (foundSub) {
          name = `${service.name} (${foundSub.name})`
          const subPrice = Number(foundSub.price) || 0
          const subOrigPrice = Number(foundSub.originalPrice) || 0
          if (subOrigPrice > subPrice && subPrice > 0) {
            if (specialOfferEligibility.isEligible) {
              originalHourlyRate = subOrigPrice
              hourlyRate = subPrice
              hasExplicitSubDiscount = true
              discountValue = Math.round(((subOrigPrice - subPrice) / subOrigPrice) * 100)
              discountType = 'PERCENTAGE'
            } else {
              originalHourlyRate = subOrigPrice
            }
          } else if (subPrice > 0) {
            originalHourlyRate = subPrice
          } else {
            originalHourlyRate = serviceFallbackPrice
          }
        } else {
          originalHourlyRate = serviceFallbackPrice
          name = service.name
        }
      } else {
        originalHourlyRate = serviceFallbackPrice
        name = service.name
      }
      if (!hasExplicitSubDiscount) {
        discountType = service.discountType || 'PERCENTAGE'
        discountValue = specialOfferEligibility.isEligible ? Number(service.discountValue || 0) : 0
      }
      offerBadge = specialOfferEligibility.isEligible ? (service.offerBadge || '') : ''
      const sub = await LabourSubcategory.findById(service.subcategoryId)
      if (sub) categoryId = sub.categoryId
      if (matchedZone && service.zones && service.zones.length > 0 && !ssId) {
        const zonePricing = service.zones.find(z => String(z.zone) === String(matchedZone._id))
        if (zonePricing && typeof zonePricing.price === 'number' && Number(zonePricing.price) > 0) {
          originalHourlyRate = Number(zonePricing.price)
        }
      }
      if (!originalHourlyRate || originalHourlyRate <= 0) {
        originalHourlyRate = serviceFallbackPrice
      }
      if (!hasExplicitSubDiscount) {
        if (discountValue > 0) {
          if (discountType === 'PERCENTAGE') {
            hourlyRate = Math.max(0, Math.round(originalHourlyRate * (1 - discountValue / 100)))
          } else {
            hourlyRate = Math.max(0, originalHourlyRate - discountValue)
          }
        } else {
          hourlyRate = originalHourlyRate
        }
      }
      if (!hourlyRate || hourlyRate <= 0) {
        hourlyRate = originalHourlyRate
      }
    } else {
      const subcategory = await LabourSubcategory.findById(sId)
      if (subcategory) {
        originalHourlyRate = subcategory.basePrice || 800
        hourlyRate = originalHourlyRate
        name = subcategory.name
        categoryId = subcategory.categoryId
      } else {
        const { LabourCategory } = await import('../models/LabourCategory.js')
        const category = await LabourCategory.findById(sId)
        if (category) {
          originalHourlyRate = 800
          hourlyRate = originalHourlyRate
          name = category.name
          categoryId = category._id
        } else {
          return { error: 'Service or Category not found' }
        }
      }
    }
    return {
      hourlyRate,
      originalHourlyRate,
      discountType,
      discountValue,
      offerBadge,
      name,
      categoryId,
      subcategoryId: service?.subcategoryId,
      iconUrl: service?.iconUrl,
      chargeType: service?.chargeType || 'PER_HOUR',
      unitName: service?.unitName || '',
      minHours: Number(service?.minHours) || 0,
      maxHours: Number(service?.maxHours) || 0,
      service,
      estimatedDurationMins: (() => {
        const subDuration = ssId && Array.isArray(service?.subServices)
          ? service.subServices.find(ss => String(ss._id) === String(ssId))?.estimatedDurationMins
          : null
        if (Number(subDuration) > 0) return Number(subDuration)
        if (Number(service?.estimatedDurationMins) > 0) return Number(service.estimatedDurationMins)
        return null
      })(),
    }
  }

  let subTotal = 0
  let originalSubTotal = 0
  let serviceDiscount = 0
  let breakdown = []

  const isMultiService = Array.isArray(req.body.items) && req.body.items.length > 0
  const servicesToCalculate = isMultiService
    ? req.body.items
    : (contractorServices && contractorServices.length > 0
      ? contractorServices
      : [{ serviceId, subServiceId, quantity, hours }])

  let primaryCategoryId = null
  let itemTaxesTotal = 0
  let totalDurationMins = 0

  for (const item of servicesToCalculate) {
    if (!item.serviceId) continue
    const rawItemHours = Number(item.hours) || hours || 1
    const itemQty = Number(item.quantity) || 1
    const {
      hourlyRate,
      originalHourlyRate,
      discountType,
      discountValue,
      offerBadge,
      name,
      categoryId,
      subcategoryId,
      iconUrl,
      chargeType,
      unitName,
      service: resolvedServiceDoc,
      estimatedDurationMins: resolvedDurationMins,
      error,
    } = await resolveHourlyRate(item.serviceId, item.subServiceId)
    if (error) return sendError(res, { message: error, statusCode: HTTP_STATUS.NOT_FOUND })

    if (!primaryCategoryId && categoryId) primaryCategoryId = categoryId

    const itemHours = resolvedServiceDoc
      ? resolveServiceBillingHours(resolvedServiceDoc, rawItemHours)
      : rawItemHours
    const rawItemDuration = Number(item.estimatedDurationMins) > 0
      ? Number(item.estimatedDurationMins)
      : (Number(resolvedDurationMins) > 0 ? Number(resolvedDurationMins) : null)
    const itemDurationIsSet = rawItemDuration != null
    const itemUnitDuration = rawItemDuration || 45
    const itemTotalDuration = itemUnitDuration * itemQty
    totalDurationMins += itemTotalDuration

    const itemOriginalTotal = (originalHourlyRate || hourlyRate) * itemHours * itemQty
    const itemTotal = hourlyRate * itemHours * itemQty
    const itemDiscount = Math.max(0, itemOriginalTotal - itemTotal)

    originalSubTotal += itemOriginalTotal
    subTotal += itemTotal
    serviceDiscount += itemDiscount

    // Calculate category GST for this item (with global default fallback; master toggle applied in computeBookingCharges)
    let catDoc = null
    if (categoryId) {
      const { LabourCategory } = await import('../models/LabourCategory.js')
      catDoc = await LabourCategory.findById(categoryId)
    }
    const itemGst = resolveCategoryGstPercentage(catDoc, settings)
    const itemTax = itemGst > 0 ? (itemTotal * itemGst) / 100 : 0
    itemTaxesTotal += itemTax

    breakdown.push({
      serviceId: item.serviceId,
      subServiceId: item.subServiceId || undefined,
      name,
      iconUrl,
      chargeType,
      unitName,
      originalHourlyRate: originalHourlyRate || hourlyRate,
      hourlyRate,
      discountType,
      discountValue,
      offerBadge,
      hours: itemHours,
      quantity: itemQty,
      estimatedDurationMins: itemUnitDuration,
      durationIsSet: itemDurationIsSet,
      totalDurationMins: itemTotalDuration,
      formattedDuration: formatDurationHuman(itemTotalDuration),
      subTotal: itemTotal,
      savings: itemDiscount,
      taxes: itemTax,
      categoryId,
      subcategoryId,
    })
  }

  // Calculate Subtotal (Hourly Rate * Hours * Quantity)
  let maxHourDiscount = 0
  const hasHourlyBreakdownItem = breakdown.some((b) => b.chargeType === 'PER_HOUR')
  if (hasHourlyBreakdownItem && hours >= 8 && settings.maxHourDiscountPercentage > 0 && !isMultiService) {
    maxHourDiscount = (subTotal * settings.maxHourDiscountPercentage) / 100
  }

  let basePrice = subTotal - maxHourDiscount

  let gstPercentage = 0
  if (!isMultiService) {
    let category = null
    if (primaryCategoryId) {
      const { LabourCategory } = await import('../models/LabourCategory.js')
      category = await LabourCategory.findById(primaryCategoryId)
    }
    gstPercentage = resolveCategoryGstPercentage(category, settings)
  }

  const charges = computeBookingCharges({
    basePrice,
    settings,
    gstPercentage,
    rawGstAmount: isMultiService ? itemTaxesTotal : null,
  })
  const platformFee = charges.platformFee
  const taxes = charges.taxes
  const userCommissionAmount = charges.userCommissionAmount
  const totalAmount = charges.totalAmount
  const commissionAmount = charges.commissionAmount
  const laborShare = charges.laborShare

  // Reflect global user GST toggle in multi-service breakdown rows as well
  if (!charges.config.gst.applyToUser) {
    breakdown.forEach((b) => {
      b.taxes = 0
    })
  }

  // Calculate wallet discount options if user is authenticated
  let walletInfo = {
    enabled: false,
    walletBalance: 0,
    availableBalance: 0,
    maxWalletDiscount: 0,
    actualWalletDiscount: 0,
    discountPercentage: 0,
    percentage: 0,
    minimumBookingAmount: 0,
  }
  if (req.user?._id) {
    try {
      const { calculateWalletDiscount } = await import('../services/userWalletService.js')
      walletInfo = await calculateWalletDiscount(req.user._id, totalAmount)
    } catch (err) {
      console.error('[WALLET_ERROR] Error in calculateBill wallet calculation:', err)
    }
  }

  const minimumBooking = evaluateMinimumBookingAmount(totalAmount, settings)

  return sendSuccess(res, {
    data: {
      originalSubTotal,
      serviceDiscount,
      subTotal,
      maxHourDiscount,
      totalSavings: serviceDiscount + maxHourDiscount,
      basePrice,
      platformFee,
      providerPlatformFee: charges.providerPlatformFee,
      taxes,
      providerTaxes: charges.providerTaxes,
      userCommissionAmount,
      totalAmount,
      minimumBooking,
      specialOffer: specialOfferEligibility,
      totalDurationMins,
      formattedDuration: formatDurationHuman(totalDurationMins),
      estimatedDurationMins: totalDurationMins,
      hasSetDuration: breakdown.some((b) => b.durationIsSet),
      totalQuantity: servicesToCalculate.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0),
      commissionAmount, // Provider-side commission preview
      laborShare,
      chargeConfig: charges.config,
      paymentModes: settings.paymentModes || { cashEnabled: true, onlineEnabled: true },
      breakdown,
      isMultiService,
      itemsCount: breakdown.length,
      walletInfo,
      checkout: {
        eligibleOrderAmount: totalAmount,
        minimumBooking,
        walletBalance: walletInfo?.walletBalance ?? 0,
        walletUsagePercentage: walletInfo?.walletUsagePercentage ?? walletInfo?.percentage ?? 0,
        maxWalletUsage: walletInfo?.maxWalletUsage ?? walletInfo?.maxWalletDiscount ?? 0,
        walletDeduction: walletInfo?.walletDeduction ?? walletInfo?.actualWalletDiscount ?? 0,
        remainingPayable: walletInfo?.remainingPayable ?? Math.max(0, totalAmount - (walletInfo?.walletDeduction ?? 0)),
      },
      restriction: await checkCustomerBookingRestriction(req.user?._id),
    }
  })
})

export const createBooking = asyncHandler(async (req, res) => {
  // Check customer booking restriction under repeat cancellation policy
  const restrictionStatus = await checkCustomerBookingRestriction(req.user._id)
  if (restrictionStatus?.isRestricted) {
    return sendError(res, {
      message:
        restrictionStatus.restriction?.reason ||
        'Your account is currently restricted from creating new bookings due to repeated cancellations under our cancellation policy.',
      statusCode: HTTP_STATUS.FORBIDDEN,
      data: {
        isRestricted: true,
        restrictedUntil: restrictionStatus.restriction?.restrictedUntil,
        reason: restrictionStatus.restriction?.reason,
        restrictedBy: restrictionStatus.restriction?.restrictedBy,
      },
    })
  }

  const {
    serviceId,
    packageId,
    type,
    scheduledAt,
    timeSlot,
    endTime,
    locationText,
    lat,
    lng,
    paymentMethod,
    notes,
    hours: rawHours = 1,
    quantity = 1,
    imageNames = [],
    contractorInfo
  } = req.body
  const bookingNotes = (notes || req.body.instructions || req.body.userInstructions || req.body.instruction || '').toString().trim() || undefined
  const hours = parseFloat(rawHours) || 1 // supports 0.5 = 30 min

  const isMultiService = (Array.isArray(req.body.items) && req.body.items.length > 0)

  if ((!serviceId && !packageId && !isMultiService) || !type || !locationText || !paymentMethod) {
    return sendError(res, { message: 'Missing required fields', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (lat === undefined || lng === undefined) {
    return sendError(res, { message: 'Latitude and Longitude are required for accurate matching', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (type === 'SCHEDULED' && (!scheduledAt || !timeSlot)) {
    return sendError(res, { message: 'scheduledAt date and timeSlot (startTime) are required for SCHEDULED bookings', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const parsedLng = parseFloat(lng)
  const parsedLat = parseFloat(lat)

  if (!isValidCoords(parsedLat, parsedLng)) {
    return sendError(res, { message: 'Please select your exact service location on the map.', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  // Enforce Zone matching: by coordinates for zones with a boundary, by address text otherwise
  const activeZones = await Zone.find({ isActive: true })
  const matchingZone = resolveBookingZone(activeZones, { lat: parsedLat, lng: parsedLng, locationText })

  if (activeZones.length > 0 && !matchingZone) {
    return sendError(res, { message: 'We currently do not provide service in this area (Zone not found).', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  let settings = await SystemSetting.findOne({ configKey: 'master_config' })
  if (!settings) {
    settings = await SystemSetting.create({ configKey: 'master_config' })
  }

  const specialOfferEligibility = await getSpecialOfferEligibilityForUser(req.user?._id, settings)

  let bookingSubcategoryId = null
  let bookingServiceId = null
  let bookingServiceName = null
  let subTotal = 0
  let maxHourDiscount = 0
  let packageBookingData = null
  let multiServiceBookingData = null
  let multiServiceTaxes = 0
  let totalQuantity = quantity
  let bookingHours = hours
  let computedTotalDurationMins = 60

  if (isMultiService) {
    // ----------------------------------------------------
    // CASE 0: Multi-Service Unified Booking
    // ----------------------------------------------------
    const rawItems = req.body.items
    const processedItems = []
    let computedSubTotal = 0
    const { LabourCategory } = await import('../models/LabourCategory.js')

    for (const itm of rawItems) {
      if (!itm.serviceId) continue
      const srv = await LabourService.findById(itm.serviceId)
      if (!srv || !srv.isActive) {
        return sendError(res, {
          message: `Service "${itm.serviceName || itm.serviceId}" is unavailable or inactive`,
          statusCode: HTTP_STATUS.BAD_REQUEST,
        })
      }

      let subServiceDoc = null
      let subServiceName = undefined
      let subServicePrice = null
      let subServiceOrigPrice = null
      let hasExplicitSubOffer = false
      if (itm.subServiceId && Array.isArray(srv.subServices)) {
        subServiceDoc = srv.subServices.find(ss => String(ss._id) === String(itm.subServiceId))
        if (subServiceDoc) {
          subServiceName = subServiceDoc.name
          if (Number(subServiceDoc.price) > 0) {
            subServicePrice = Number(subServiceDoc.price)
            if (Number(subServiceDoc.originalPrice) > subServicePrice) {
              subServiceOrigPrice = Number(subServiceDoc.originalPrice)
              hasExplicitSubOffer = true
            }
          }
        }
      }

      const srvFallback = resolveServiceChargePrice(srv)
      let baseRate = subServiceOrigPrice || (subServicePrice !== null ? subServicePrice : srvFallback)

      if (matchingZone && srv.zones && srv.zones.length > 0 && !itm.subServiceId) {
        const zonePricing = srv.zones.find(z => String(z.zone) === String(matchingZone._id))
        if (zonePricing && typeof zonePricing.price === 'number' && Number(zonePricing.price) > 0) {
          baseRate = Number(zonePricing.price)
        }
      }
      if (!baseRate || baseRate <= 0) baseRate = srvFallback

      let unitPrice = baseRate
      if (specialOfferEligibility.isEligible) {
        unitPrice = hasExplicitSubOffer ? subServicePrice : baseRate
        if (!hasExplicitSubOffer && srv.discountValue > 0) {
          if (srv.discountType === 'PERCENTAGE') {
            unitPrice = Math.max(0, Math.round(baseRate * (1 - srv.discountValue / 100)))
          } else {
            unitPrice = Math.max(0, baseRate - srv.discountValue)
          }
        }
      }
      if (!unitPrice || unitPrice <= 0) unitPrice = baseRate

      const itemQty = Number(itm.quantity) || 1
      const itemHours = resolveServiceBillingHours(srv, Number(itm.hours) || hours || 1)
      const itemUnitDuration = Number(subServiceDoc?.estimatedDurationMins || srv.estimatedDurationMins || itm.estimatedDurationMins || 45)
      const itemTotalDuration = itemUnitDuration * itemQty
      computedTotalDurationMins = (computedTotalDurationMins === 60 && processedItems.length === 0 ? 0 : computedTotalDurationMins) + itemTotalDuration

      const itemTotal = unitPrice * itemHours * itemQty
      computedSubTotal += itemTotal

      let catDoc = null
      let subDoc = null
      if (srv.subcategoryId) {
        subDoc = await LabourSubcategory.findById(srv.subcategoryId).lean()
        if (subDoc?.categoryId) {
          catDoc = await LabourCategory.findById(subDoc.categoryId).lean()
        }
      }

      const itmGst = resolveCategoryGstPercentage(catDoc, settings)
      if (itmGst > 0) {
        multiServiceTaxes += (itemTotal * itmGst) / 100
      }

      const itemStartOtp = Math.floor(1000 + Math.random() * 9000).toString()
      const itemCompletionOtp = Math.floor(1000 + Math.random() * 9000).toString()

      processedItems.push({
        serviceId: srv._id,
        subServiceId: itm.subServiceId || undefined,
        serviceName: srv.name,
        subServiceName: subServiceName || itm.subServiceName || undefined,
        categoryId: catDoc?._id || undefined,
        subcategoryId: subDoc?._id || srv.subcategoryId || undefined,
        categoryName: catDoc?.name || undefined,
        subcategoryName: subDoc?.name || undefined,
        iconUrl: srv.iconUrl || undefined,
        unitPrice,
        originalPrice: baseRate,
        quantity: itemQty,
        hours: itemHours,
        estimatedDurationMins: itemUnitDuration,
        totalDurationMins: itemTotalDuration,
        formattedDuration: formatDurationHuman(itemTotalDuration),
        itemTotal,
        status: 'PENDING',
        startOtp: itemStartOtp,
        completionOtp: itemCompletionOtp,
      })
    }

    if (processedItems.length === 0) {
      return sendError(res, {
        message: 'No valid services provided for multi-service booking',
        statusCode: HTTP_STATUS.BAD_REQUEST,
      })
    }

    bookingServiceId = processedItems[0].serviceId
    bookingSubcategoryId = processedItems[0].subcategoryId
    bookingServiceName = processedItems.map(it => (it.subServiceName ? `${it.serviceName} (${it.subServiceName})` : it.serviceName)).join(', ')
    subTotal = computedSubTotal
    totalQuantity = processedItems.reduce((acc, it) => acc + it.quantity, 0)
    bookingHours = Math.max(0.5, parseFloat((computedTotalDurationMins / 60).toFixed(1)))
    maxHourDiscount = 0
    multiServiceBookingData = {
      isMultiService: true,
      items: processedItems,
    }
  } else if (packageId) {
    // ----------------------------------------------------
    // CASE 1: Predefined Service Package Booking
    // ----------------------------------------------------
    const pkg = await ServicePackage.findById(packageId)
    if (!pkg || pkg.status !== 'ACTIVE') {
      return sendError(res, { message: 'Selected package is invalid or no longer active', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    const now = new Date()
    if (pkg.validFrom && new Date(pkg.validFrom) > now) {
      return sendError(res, { message: 'This package offer has not started yet', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    if (pkg.validUntil && new Date(pkg.validUntil) < now) {
      return sendError(res, { message: 'This package offer has expired', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    if (!pkg.isAllZones && pkg.zones && pkg.zones.length > 0) {
      const zoneMatch = pkg.zones.some(z => String(z) === String(matchingZone._id))
      if (!zoneMatch) {
        return sendError(res, { message: 'This package is not available in your service area', statusCode: HTTP_STATUS.BAD_REQUEST })
      }
    }

    // Validate each inclusion service is available
    for (const inc of (pkg.inclusions || [])) {
      if (inc.serviceId) {
        const srv = await LabourService.findById(inc.serviceId).lean()
        if (!srv || !srv.isActive) {
          return sendError(res, {
            message: `Package inclusion "${inc.name || 'Service'}" is currently unavailable or disabled`,
            statusCode: HTTP_STATUS.BAD_REQUEST
          })
        }
      }
    }

    // Determine primary service and subcategory for labour partner assignment
    bookingServiceId = (pkg.inclusions && pkg.inclusions[0]?.serviceId) || serviceId
    if (bookingServiceId) {
      const primarySrv = await LabourService.findById(bookingServiceId)
      if (primarySrv) {
        bookingSubcategoryId = pkg.subcategoryId || primarySrv.subcategoryId
      }
    }
    if (!bookingSubcategoryId) {
      bookingSubcategoryId = pkg.subcategoryId
    }
    bookingServiceName = pkg.name

    subTotal = Number(pkg.price) || 0
    maxHourDiscount = 0
    totalQuantity = 1
    const pkgDuration = Number(pkg.estimatedDurationMins || 60) * (Number(quantity) || 1)
    computedTotalDurationMins = pkgDuration
    bookingHours = Math.max(0.5, parseFloat((pkgDuration / 60).toFixed(1)))

    const packageOriginalPrice = Number(pkg.originalPrice) || subTotal
    const packageSavings = Math.max(0, packageOriginalPrice - subTotal)

    packageBookingData = {
      isPackage: true,
      packageId: pkg._id,
      categoryId: pkg.categoryId,
      subcategoryId: pkg.subcategoryId,
      packageName: pkg.name,
      packageSlug: pkg.slug,
      packagePrice: pkg.price,
      originalPrice: packageOriginalPrice,
      savings: packageSavings,
      inclusions: (pkg.inclusions || []).map(inc => ({
        serviceId: inc.serviceId,
        name: inc.name,
        brand: inc.brand || '',
        quantity: inc.quantity || 1,
        duration: inc.duration || '',
        description: inc.description || ''
      })),
      snapshot: {
        name: pkg.name,
        slug: pkg.slug,
        description: pkg.description,
        shortDescription: pkg.shortDescription,
        images: pkg.images || [],
        imageUrl: pkg.imageUrl,
        badge: pkg.badge,
        termsAndConditions: pkg.termsAndConditions,
        exclusions: pkg.exclusions,
        estimatedDurationMins: pkg.estimatedDurationMins,
        price: pkg.price,
        originalPrice: packageOriginalPrice,
        bookedAtPrice: pkg.price,
        bookedAtDate: new Date(),
      }
    }
  } else {
    // ----------------------------------------------------
    // CASE 2: Standard Single / Contractor Service Booking
    // ----------------------------------------------------
    const service = await LabourService.findById(serviceId)
    if (!service || !service.isActive) {
      return sendError(res, { message: 'Valid and active Service required', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    bookingSubcategoryId = service.subcategoryId
    bookingServiceId = service._id
    bookingServiceName = req.body.subServiceName
      ? (service.name !== req.body.subServiceName ? `${service.name} (${req.body.subServiceName})` : req.body.subServiceName)
      : service.name

    const resolveHourlyRate = async (sId, ssId = req.body.subServiceId) => {
      let hrRate = 0
      const srv = await LabourService.findById(sId)
      if (srv) {
        const srvFallback = resolveServiceChargePrice(srv)
        let baseRate = srvFallback
        if (ssId && Array.isArray(srv.subServices)) {
          const foundSub = srv.subServices.find(ss => String(ss._id) === String(ssId))
          if (foundSub && Number(foundSub.price) > 0) {
            const subPrice = Number(foundSub.price)
            const subOrig = Number(foundSub.originalPrice) || 0
            if (subOrig > subPrice) {
              // Special offer only applies on eligible first-N orders; fall back to regular originalPrice otherwise
              return { rate: specialOfferEligibility.isEligible ? subPrice : subOrig, service: srv }
            }
            baseRate = subPrice
          } else {
            baseRate = srvFallback
          }
        } else if (matchingZone && srv.zones && srv.zones.length > 0) {
          const zonePricing = srv.zones.find(z => String(z.zone) === String(matchingZone._id))
          if (zonePricing && typeof zonePricing.price === 'number' && Number(zonePricing.price) > 0) {
            baseRate = Number(zonePricing.price)
          }
        }
        if (!baseRate || baseRate <= 0) {
          baseRate = srvFallback
        }
        if (specialOfferEligibility.isEligible && srv.discountValue > 0) {
          if (srv.discountType === 'PERCENTAGE') {
            hrRate = Math.max(0, Math.round(baseRate * (1 - srv.discountValue / 100)))
          } else {
            hrRate = Math.max(0, baseRate - srv.discountValue)
          }
        } else {
          hrRate = baseRate
        }
        if (!hrRate || hrRate <= 0) {
          hrRate = baseRate
        }
      }
      return { rate: hrRate, service: srv }
    }

    let hasHourlyItem = false
    if (contractorInfo && contractorInfo.services && contractorInfo.services.length > 0) {
      let contractorDuration = 0
      for (const item of contractorInfo.services) {
        const { rate: hrRate, service: srvDoc } = await resolveHourlyRate(item.serviceId)
        if (isHourlyChargeService(srvDoc)) hasHourlyItem = true
        const itemBillingHours = resolveServiceBillingHours(srvDoc, hours)
        item.price = hrRate // Store the unit rate
        subTotal += hrRate * itemBillingHours * (item.quantity || 1)
        contractorDuration += Number(srvDoc?.estimatedDurationMins || 60) * (item.quantity || 1)
      }
      totalQuantity = contractorInfo.services.reduce((acc, curr) => acc + (curr.quantity || 1), 0)
      computedTotalDurationMins = contractorDuration || (hours * 60)
      bookingHours = Math.max(0.5, parseFloat((computedTotalDurationMins / 60).toFixed(1)))
    } else {
      const { rate: hrRate, service: resolvedSvc } = await resolveHourlyRate(serviceId)
      hasHourlyItem = isHourlyChargeService(resolvedSvc || service)
      const effectiveHours = resolveServiceBillingHours(resolvedSvc || service, hours)
      subTotal = hrRate * effectiveHours * quantity
      totalQuantity = quantity
      // A chosen sub-service has its own duration (e.g. 30 min); only fall back to the parent service
      const chosenSub = req.body.subServiceId && Array.isArray(service.subServices)
        ? service.subServices.find((ss) => String(ss._id) === String(req.body.subServiceId))
        : null
      const srvUnitDuration = Number(chosenSub?.estimatedDurationMins || service.estimatedDurationMins || 60)
      computedTotalDurationMins = srvUnitDuration * (Number(quantity) || 1)
      bookingHours = isHourlyChargeService(resolvedSvc || service)
        ? effectiveHours
        : Math.max(0.5, parseFloat((computedTotalDurationMins / 60).toFixed(1)))
    }

    if (hasHourlyItem && hours >= 8 && settings?.maxHourDiscountPercentage > 0) {
      maxHourDiscount = (subTotal * settings.maxHourDiscountPercentage) / 100
    }
  }

  const basePrice = subTotal - maxHourDiscount

  let gstPercentage = 0
  if (!isMultiService) {
    let category = null
    if (bookingSubcategoryId) {
      const subcategory = await LabourSubcategory.findById(bookingSubcategoryId)
      if (subcategory) {
        const { LabourCategory } = await import('../models/LabourCategory.js')
        category = await LabourCategory.findById(subcategory.categoryId)
      }
    }
    gstPercentage = resolveCategoryGstPercentage(category, settings)
  }

  const charges = computeBookingCharges({
    basePrice,
    settings,
    gstPercentage,
    rawGstAmount: isMultiService ? multiServiceTaxes : null,
  })
  const platformFee = charges.platformFee
  const taxes = charges.taxes
  const userCommissionAmount = charges.userCommissionAmount

  // Customer pays basePrice + platformFee + taxes + userCommissionAmount
  const rawTotalAmount = charges.totalAmount

  // Enforce admin-configured minimum booking amount before processing wallet/booking creation
  const minimumBookingCheck = evaluateMinimumBookingAmount(rawTotalAmount, settings)
  if (!minimumBookingCheck.isMet) {
    return sendError(res, {
      message: minimumBookingCheck.message,
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'MINIMUM_BOOKING_AMOUNT_NOT_MET',
      data: {
        minimumBooking: minimumBookingCheck,
      },
    })
  }

  let finalPayableAmount = rawTotalAmount
  let walletDiscountData = { applied: false, amount: 0, percentage: 0, eligibleAmount: 0, walletTransactionId: null }

  // Wallet: only a limited share of the customer's wallet balance (admin %, 5% by default) can be used
  // on a booking. Whatever is left of the bill is paid by Cash / Online.
  const wantsWalletPayment = Boolean(req.body.useWallet) || String(req.body.paymentMethod || '').toUpperCase() === 'WALLET'
  if (wantsWalletPayment && req.user?._id) {
    const { calculateWalletDiscount, deductWalletForBooking } = await import('../services/userWalletService.js')
    const walletCalc = await calculateWalletDiscount(req.user._id, rawTotalAmount)
    if (!(walletCalc.walletDeduction > 0)) {
      const why = !walletCalc.enabled
        ? 'Wallet payment is currently unavailable.'
        : walletCalc.meetsMinimum === false
          ? `Wallet payment needs a minimum order of ₹${walletCalc.minimumBookingAmount}.`
          : 'Your wallet balance is too low to be used on this booking.'
      return sendError(res, { message: why, statusCode: HTTP_STATUS.BAD_REQUEST, code: 'WALLET_INSUFFICIENT' })
    }
    try {
      const deductionRes = await deductWalletForBooking({
        userId: req.user._id,
        bookingId: null,
        eligibleBillAmount: rawTotalAmount,
        requestedUseWallet: true,
        frozenWalletDeduction: walletCalc.walletDeduction,
      })
      if (!deductionRes.applied || !(deductionRes.amount > 0)) {
        return sendError(res, {
          message: 'Insufficient wallet balance.',
          statusCode: HTTP_STATUS.BAD_REQUEST,
          code: 'WALLET_INSUFFICIENT',
        })
      }
      walletDiscountData = {
        applied: true,
        amount: deductionRes.amount,
        percentage: walletCalc.percentage,
        eligibleAmount: rawTotalAmount,
        walletTransactionId: deductionRes.walletTransactionId,
      }
      finalPayableAmount = Math.max(0, Math.round((rawTotalAmount - deductionRes.amount) * 100) / 100)
    } catch (err) {
      console.error('[WALLET_ERROR] Error applying wallet to booking:', err)
      return sendError(res, { message: 'Could not process the wallet payment. Please try again.', statusCode: HTTP_STATUS.SERVER_ERROR })
    }
  }

  const commissionAmount = charges.commissionAmount
  const laborShare = charges.laborShare

  const startOtp = Math.floor(1000 + Math.random() * 9000).toString()
  const completionOtp = Math.floor(1000 + Math.random() * 9000).toString()

  let booking
  try {
    booking = await Booking.create({
      zoneId: matchingZone?._id,
      zoneName: matchingZone?.name,
      userId: req.user._id,
      subcategoryId: bookingSubcategoryId,
      serviceId: bookingServiceId,
      serviceName: bookingServiceName || undefined,
      subServiceId: req.body.subServiceId || undefined,
      subServiceName: req.body.subServiceName || undefined,
      type,
      scheduledAt: type === 'SCHEDULED' ? parseISTDateTime(scheduledAt, timeSlot) : undefined,
      timeSlot: type === 'SCHEDULED' ? timeSlot : (type === 'INSTANT' ? timeSlot : undefined),
      endTime: type === 'SCHEDULED' ? endTime : undefined,
      images: Array.isArray(imageNames) ? imageNames : [],
      notes: bookingNotes,
      hours: bookingHours,
      quantity: totalQuantity,
      totalDurationMins: computedTotalDurationMins,
      formattedDuration: formatDurationHuman(computedTotalDurationMins),
      contractorInfo,
      maxHourDiscount,
      packageBooking: packageBookingData,
      multiServiceBooking: multiServiceBookingData,
      address: {
        locationText,
        coordinates: {
          type: 'Point',
          coordinates: [parsedLng, parsedLat] // GeoJSON uses [longitude, latitude]
        }
      },
      basePrice,
      platformFee,
      providerPlatformFee: charges.providerPlatformFee,
      taxes,
      providerTaxes: charges.providerTaxes,
      walletDiscount: walletDiscountData,
      totalAmount: finalPayableAmount,
      commissionAmount,
      userCommissionAmount,
      laborShare,
      chargeConfigSnapshot: {
        ...charges.chargeConfigSnapshot,
        specialOffer: {
          ...specialOfferEligibility,
          appliedOnBooking: Boolean(specialOfferEligibility.isEligible),
        },
      },
      // The wallet only covers part of a bill (admin % limit). WALLET is a valid method only when it pays
      // everything; if anything is left to pay it must be collected as Cash (or Online) - never as 'WALLET'.
      paymentMethod: finalPayableAmount === 0 && (walletDiscountData.applied || paymentMethod === 'WALLET')
        ? 'WALLET'
        : (paymentMethod === 'WALLET' ? 'CASH' : paymentMethod),
      paymentStatus: finalPayableAmount === 0 && (walletDiscountData.applied || paymentMethod === 'WALLET') ? 'PAID' : 'PENDING',
      status: 'CREATED',
      startOtp,
      completionOtp
    })
  } catch (createErr) {
    // Critical rollback: if wallet deduction was already made, refund customer wallet immediately
    if (walletDiscountData.applied && walletDiscountData.amount > 0) {
      try {
        const { refundWalletForBooking } = await import('../services/userWalletService.js')
        await refundWalletForBooking({
          userId: req.user._id,
          bookingId: null,
          amount: walletDiscountData.amount,
          reason: 'Rollback due to booking creation failure',
        })
      } catch (rollbackErr) {
        console.error('[WALLET_ROLLBACK_ERROR] Failed to rollback wallet deduction on booking creation failure:', rollbackErr)
      }
    }
    throw createErr
  }

  // Increment booking count on the package if applicable
  if (packageId) {
    ServicePackage.findByIdAndUpdate(packageId, { $inc: { bookingCount: 1 } }).catch(err => {
      console.error('[PACKAGE_COUNT_ERROR] Failed to increment booking count on package:', err)
    })
  }

  // Link transaction referenceId & bookingId to created booking
  if (walletDiscountData.walletTransactionId) {
    import('../models/WalletTransaction.js').then(({ WalletTransaction }) => {
      WalletTransaction.findByIdAndUpdate(walletDiscountData.walletTransactionId, {
        bookingId: booking._id,
        referenceId: booking._id,
        description: `Wallet deduction of ₹${walletDiscountData.amount} (${walletDiscountData.percentage}% of booking price) applied on booking #${String(booking._id).slice(-6).toUpperCase()}`,
      }).catch(err => console.error('Error linking wallet tx reference:', err))
    })
  }


  // Phase 3: Trigger the Broadcast Engine asynchronously
  // Trigger immediately for INSTANT bookings OR SCHEDULED bookings that are already within the 1-hour window (<= 60 mins)
  const isScheduled = type === 'SCHEDULED' || type === 'scheduled'
  const isInstant = type === 'INSTANT' || type === 'instant'

  const scheduledAtDate = booking.scheduledAt ? new Date(booking.scheduledAt) : null
  const nowMs = Date.now()
  const minutesUntilScheduled = scheduledAtDate ? Math.round((scheduledAtDate.getTime() - nowMs) / 60000) : 0

  console.log(`[FLOW: 1_USER_CREATE_BOOKING] Booking ${booking._id} created: type=${booking.type}, scheduledAt=${booking.scheduledAt}, timeSlot="${booking.timeSlot}", minutesUntilJob=${minutesUntilScheduled} mins, amount=₹${booking.totalAmount}`)

  const shortBookingId = String(booking._id).slice(-6).toUpperCase()
  const customerName = req.user?.fullName || req.user?.phone || 'Customer'
  const bookingServiceTitle = booking.packageBooking?.packageName || booking.subServiceName || 'Service'

  // Phase 3: Trigger the Broadcast Engine asynchronously.
  // SCHEDULED jobs further ahead than the admin's broadcastLeadMinutes setting get an immediate
  // "soft offer" pass instead (longer accept window, no urgency) so the customer gets an early
  // match attempt instead of silence until the final hour. broadcastCron.js retries the soft pass
  // periodically and switches to the urgent near-time broadcast once within broadcastLeadMinutes.
  const broadcastLeadMinutes = Number(settings?.broadcastLeadMinutes) > 0 ? Number(settings.broadcastLeadMinutes) : 65
  const CRON_BROADCAST_LEAD_MS = broadcastLeadMinutes * 60 * 1000
  const isFarOutSchedule =
    isScheduled &&
    scheduledAtDate &&
    !isNaN(scheduledAtDate.getTime()) &&
    scheduledAtDate.getTime() - nowMs > CRON_BROADCAST_LEAD_MS

  if (isFarOutSchedule) {
    const earlyOfferTimeoutMinutes = Number(settings?.earlyOfferTimeoutMinutes) > 0 ? Number(settings.earlyOfferTimeoutMinutes) : 10
    console.log(`[FLOW: 1_SOFT_BROADCAST_TRIGGERED] Booking ${booking._id} is scheduled ${minutesUntilScheduled} mins ahead; starting an early soft-offer pass (${earlyOfferTimeoutMinutes}m window).`)
    import('../services/broadcastService.js').then(({ startBroadcastCycle }) => {
      startBroadcastCycle(booking._id, { timeoutMs: earlyOfferTimeoutMinutes * 60 * 1000, isSoftOffer: true })
        .catch(err => console.error('[FLOW: SOFT_BROADCAST_ERROR]', err))
    })
  } else {
    console.log(`[FLOW: 1_BROADCAST_TRIGGERED] Triggering immediate broadcast for booking ${booking._id} (type=${booking.type})`)
    import('../services/broadcastService.js').then(({ startBroadcastCycle }) => {
      startBroadcastCycle(booking._id).catch(err => console.error('[FLOW: BROADCAST_ERROR]', err))
    })
  }

  // 1. Immediate Push Notification & In-App Notification to Customer
  import('../utils/pushNotificationHelper.js').then(async ({ sendNotificationToUser, sendNotificationToAdmins }) => {
    // Customer In-App Notification
    try {
      const { InAppNotification } = await import('../models/InAppNotification.js')
      await InAppNotification.create({
        userId: booking.userId,
        title: 'Booking Placed Successfully! 🔍',
        body: `Your booking #${shortBookingId} is confirmed. Searching for verified nearby service providers...`,
        type: 'BOOKING_STATUS',
        bookingId: booking._id,
        deliveryStatus: 'SENT',
        metadata: {
          bookingId: booking._id,
          link: `/user/tracking/${booking._id}`,
          status: 'CREATED',
        }
      })
    } catch (inAppErr) {
      console.warn('[FLOW: Customer InAppNotification Warning]', inAppErr?.message)
    }

    // Customer Push Notification
    sendNotificationToUser(booking.userId, {
      title: 'Booking Placed Successfully! 🔍',
      body: `Your booking #${shortBookingId} is confirmed. Searching for verified nearby service providers...`,
      link: `/user/tracking/${booking._id}`,
      data: {
        type: 'BOOKING_CREATED',
        bookingId: String(booking._id),
        link: `/user/tracking/${booking._id}`,
      }
    }).then(res => {
      console.log(`[FLOW: 1_CUSTOMER_PUSH_DISPATCHED] Booking #${shortBookingId} push sent to customer ${booking.userId}: success=${res?.success}, successCount=${res?.successCount}`)
    }).catch(err => console.warn('[BOOKING_CREATE Push Error]', err?.message))

    // 2. Immediate Push Notification to Admin Panel
    sendNotificationToAdmins({
      title: `🚨 New Booking Alert: #${shortBookingId}`,
      body: `${customerName} booked ${bookingServiceTitle} for ₹${booking.totalAmount}. Tap to view in Admin Panel.`,
      link: '/admin/bookings',
      data: {
        type: 'NEW_BOOKING_ADMIN',
        bookingId: String(booking._id),
        customerName: String(customerName),
        serviceTitle: String(bookingServiceTitle),
        amount: String(booking.totalAmount),
        link: '/admin/bookings',
      }
    }).then(adminRes => {
      console.log(`[FLOW: 1_ADMIN_PUSH_DISPATCHED] Booking #${shortBookingId} push sent to admins: success=${adminRes?.success}, successCount=${adminRes?.successCount}/${adminRes?.totalAdmins}`)
    }).catch(err => console.warn('[BOOKING_CREATE Admin Push Error]', err?.message))

  }).catch((err) => console.error('[BOOKING_CREATE Push Import Error]', err))

  // 3. Socket Emits to Customer and Admins
  import('../socket.js').then(({ emitToUser, emitToAdmins }) => {
    emitToUser(booking.userId, 'BOOKING_CREATED', {
      bookingId: booking._id,
      shortBookingId,
      status: 'CREATED',
      type: booking.type,
      totalAmount: booking.totalAmount,
    })

    emitToAdmins('NEW_BOOKING_ALERT', {
      bookingId: booking._id,
      shortBookingId,
      customerName,
      customerPhone: req.user?.phone,
      serviceTitle: bookingServiceTitle,
      amount: booking.totalAmount,
      type: booking.type,
      scheduledAt: booking.scheduledAt,
      address: booking.address?.locationText,
      createdAt: booking.createdAt,
    })
    console.log(`[FLOW: 1_ADMIN_SOCKET_ALERT] Emitted NEW_BOOKING_ALERT to admins for #${shortBookingId}`)
  }).catch(err => console.error('[Socket Alert Error on Create]', err))


  if (isScheduled) {
    import('../socket.js').then(({ emitToUser }) => {
      emitToUser(booking.userId, 'BOOKING_SCHEDULED_QUEUED', { bookingId: booking._id, scheduledAt: booking.scheduledAt })
    }).catch(err => console.error(err))

    // Schedule automated Date & Time reminder notifications
    import('../services/bookingReminderService.js').then(({ scheduleRemindersForBooking }) => {
      scheduleRemindersForBooking(booking._id).catch(err => console.error('[Reminder Scheduling Error on Create]', err))
    }).catch(err => console.error('[Import Error]', err))
  }

  // Save the address for future use if requested
  if (req.body.saveAddress) {
    import('../models/User.js').then(({ User }) => {
      User.findByIdAndUpdate(req.user._id, {
        'savedAddress.text': locationText,
        'savedAddress.lat': lat,
        'savedAddress.lng': lng
      }).catch(err => console.error('Update savedAddress error:', err))
    })
  }

  return sendSuccess(res, { message: 'Booking created successfully', statusCode: HTTP_STATUS.CREATED, data: { booking } })
})

export const getBookingStatus = asyncHandler(async (req, res) => {
  const booking = await Booking.findById(req.params.id)
    .populate('subcategoryId')
    .populate('serviceId').populate('contractorInfo.services.serviceId')
    .populate('packageBooking.packageId')
    .populate('packageBooking.inclusions.serviceId')
    .populate('multiServiceBooking.items.serviceId')
    .populate('multiServiceBooking.items.assignedLabourId', 'fullName phone profileImageUrl labourProfile rating experienceYears')
    .populate('laborId', 'fullName phone profileImageUrl labourProfile rating experienceYears')
    .populate('acceptedLabourId', 'fullName phone profileImageUrl labourProfile rating experienceYears')
    .populate('userId', 'fullName phone')
    .populate('assignments.labourId', 'fullName phone profileImageUrl serviceIds labourProfile rating experienceYears')
    .populate('cancellationRecordId', 'reason reasonCategory cancellationStatus reBroadcasted completedAt')
    .lean()

  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  // Hide OTPs from labourer
  if (['labour', 'contractor'].includes(req.user.role)) {
    if (String(req.user._id) !== String(booking.userId?._id || booking.userId)) {
      delete booking.startOtp
      delete booking.completionOtp
      if (booking.assignments) {
        booking.assignments.forEach(a => {
          delete a.startOtp;
          delete a.completionOtp;
        })
      }
      if (booking.multiServiceBooking?.items) {
        booking.multiServiceBooking.items.forEach(item => {
          if (String(item.assignedLabourId?._id || item.assignedLabourId) !== String(req.user._id)) {
            delete item.startOtp
            delete item.completionOtp
          }
        })
      }
    }
  }

  // Collect all assigned labour IDs to enrich with real reviews and completed bookings stats
  const labourIds = []
  if (booking.laborId) labourIds.push(booking.laborId._id || booking.laborId)
  if (booking.acceptedLabourId) labourIds.push(booking.acceptedLabourId._id || booking.acceptedLabourId)
  if (booking.assignments) {
    booking.assignments.forEach((a) => {
      if (a.labourId) labourIds.push(a.labourId._id || a.labourId)
    })
  }
  if (booking.multiServiceBooking?.items) {
    booking.multiServiceBooking.items.forEach((item) => {
      if (item.assignedLabourId) labourIds.push(item.assignedLabourId._id || item.assignedLabourId)
    })
  }

  if (labourIds.length > 0) {
    const statsMap = await getMultipleLaboursStats(labourIds)
    const enrich = (target) => {
      if (target && typeof target === 'object') {
        const s = statsMap[String(target._id)]
        if (s) {
          target.rating = s.rating || target.labourProfile?.rating || target.rating || null
          target.totalReviews = s.totalReviews || 0
          target.completedBookingsCount = s.completedBookingsCount || 0
        }
      }
    }
    enrich(booking.laborId)
    enrich(booking.acceptedLabourId)
    if (booking.assignments) {
      booking.assignments.forEach((a) => enrich(a.labourId))
    }
    if (booking.multiServiceBooking?.items) {
      booking.multiServiceBooking.items.forEach((item) => enrich(item.assignedLabourId))
    }
  }

  return sendSuccess(res, { data: { booking } })
})

function resolveProviderBookingState(booking, userId) {
  const uidStr = String(userId?._id || userId || '')
  const idOf = (v) => String(v?._id || v || '')
  if (!uidStr || !booking) return { released: false, reason: '' }

  const hasActiveWorkerSlot =
    idOf(booking.laborId) === uidStr ||
    idOf(booking.acceptedLabourId) === uidStr ||
    (Array.isArray(booking.acceptedLabourIds) &&
      booking.acceptedLabourIds.some((id) => idOf(id) === uidStr)) ||
    (Array.isArray(booking.assignments) &&
      booking.assignments.some((a) => idOf(a.labourId) === uidStr && a.status !== 'CANCELLED')) ||
    (booking.multiServiceBooking?.isMultiService &&
      Array.isArray(booking.multiServiceBooking.items) &&
      booking.multiServiceBooking.items.some(
        (it) => idOf(it.assignedLabourId) === uidStr && it.status !== 'CANCELLED'
      ))

  if (hasActiveWorkerSlot) return { released: false, reason: '' }

  const releaseEntry = Array.isArray(booking.releasedProviders)
    ? booking.releasedProviders.find((rp) => idOf(rp.vendorId) === uidStr)
    : null
  const cancelledAssignment = Array.isArray(booking.assignments)
    ? booking.assignments.find((a) => idOf(a.labourId) === uidStr && a.status === 'CANCELLED')
    : null
  const inRejected =
    Array.isArray(booking.rejectedBy) && booking.rejectedBy.some((id) => idOf(id) === uidStr)
  const upperStatus = String(booking.status || '').toUpperCase()
  const isUnassignedWaiting = ['CREATED', 'BROADCASTING', 'FAILED', 'CANCELLED'].includes(upperStatus)

  if (!releaseEntry && !cancelledAssignment && !inRejected && !isUnassignedWaiting) {
    return { released: false, reason: '' }
  }

  return {
    released: true,
    reason:
      releaseEntry?.reason ||
      cancelledAssignment?.cancellationReason ||
      booking.cancellationReason ||
      'Cancelled by service provider',
  }
}

export const getMyBookings = asyncHandler(async (req, res) => {
  const { role, _id } = req.user
  const portal = String(req.query?.portal || '').trim().toLowerCase()

  let query = {}
  if (role === 'customer') {
    query = { userId: _id }
  } else if (role === 'labour' || role === 'contractor') {
    if (portal === 'customer') {
      query = { userId: _id }
    } else {
      const providerClauses = [
        { laborId: _id, status: { $in: ['ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED', 'COMPLETED', 'CANCELLED'] } },
        { acceptedLabourId: _id },
        { 'assignments.labourId': _id },
        { acceptedLabourIds: _id },
        { 'multiServiceBooking.items.assignedLabourId': _id },
        { 'releasedProviders.vendorId': _id },
      ]
      query = {
        $or: portal === 'provider' ? providerClauses : [{ userId: _id }, ...providerClauses],
      }
    }
  } else {
    return sendError(res, { message: 'Unauthorized role for fetching bookings', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  const bookings = await Booking.find(query)
    .populate('subcategoryId')
    .populate('serviceId').populate('contractorInfo.services.serviceId')
    .populate('packageBooking.packageId')
    .populate('packageBooking.inclusions.serviceId')
    .populate('multiServiceBooking.items.serviceId')
    .populate('multiServiceBooking.items.assignedLabourId', 'fullName phone profileImageUrl')
    .populate('userId', 'fullName phone')
    .populate('laborId', 'fullName phone profileImageUrl')
    .populate('acceptedLabourId', 'fullName phone profileImageUrl')
    .populate('assignments.labourId', 'fullName phone profileImageUrl serviceIds labourProfile')
    .populate('cancellationRecordId', 'reason reasonCategory cancellationStatus reBroadcasted completedAt')
    .sort({ createdAt: -1 })
    .lean()

  bookings.forEach(b => {
    if (role === 'labour' || role === 'contractor') {
      const providerState = resolveProviderBookingState(b, _id)
      if (providerState.released) {
        b.providerCancelled = true
        b.providerEffectiveStatus = 'CANCELLED'
        if (portal === 'provider') {
          b.status = 'CANCELLED'
          b.cancelledBy = b.cancelledBy || 'LABOUR'
          b.cancellationReason = providerState.reason
        }
      }
    }

    // Hide OTPs if the requesting user is NOT the customer
    if (String(_id) !== String(b.userId?._id || b.userId)) {
      delete b.startOtp
      delete b.completionOtp
      if (b.assignments) {
        b.assignments.forEach(a => {
          delete a.startOtp;
          delete a.completionOtp;
        })
      }
      if (b.multiServiceBooking?.items) {
        b.multiServiceBooking.items.forEach(item => {
          if (String(item.assignedLabourId?._id || item.assignedLabourId) !== String(_id)) {
            delete item.startOtp
            delete item.completionOtp
          }
        })
      }
    }

    // Recover display amount if booking was stored with 0 totalAmount
    if ((!b.totalAmount || Number(b.totalAmount) <= 0) && b.serviceId) {
      const srv = b.serviceId
      const base = resolveServiceChargePrice(srv)
      if (base > 0) {
        const discVal = Number(srv.discountValue || 0)
        let discounted = base
        if (discVal > 0) {
          if (srv.discountType === 'PERCENTAGE') {
            discounted = Math.max(0, Math.round(base * (1 - discVal / 100)))
          } else {
            discounted = Math.max(0, base - discVal)
          }
        }
        const effectiveHrs = isHourlyChargeService(srv) ? (b.hours || 1) : 1
        b.basePrice = discounted * effectiveHrs * (b.quantity || 1)
        b.totalAmount = b.basePrice + Number(b.platformFee || 0) + Number(b.taxes || 0) + Number(b.userCommissionAmount || 0)
      }
    }
  })

  // Enrich bookings with labour stats
  const allLabourIds = []
  bookings.forEach((b) => {
    if (b.laborId) allLabourIds.push(b.laborId._id || b.laborId)
    if (b.assignments) {
      b.assignments.forEach((a) => {
        if (a.labourId) allLabourIds.push(a.labourId._id || a.labourId)
      })
    }
  })
  if (allLabourIds.length > 0) {
    const statsMap = await getMultipleLaboursStats(allLabourIds)
    const enrich = (target) => {
      if (target && typeof target === 'object') {
        const s = statsMap[String(target._id)]
        if (s) {
          target.rating = s.rating || target.labourProfile?.rating || target.rating || null
          target.totalReviews = s.totalReviews || 0
          target.completedBookingsCount = s.completedBookingsCount || 0
        }
      }
    }
    bookings.forEach((b) => {
      enrich(b.laborId)
      if (b.assignments) b.assignments.forEach((a) => enrich(a.labourId))
    })
  }

  return sendSuccess(res, { data: { bookings } })
})

// @desc    Update booking payment method
// @route   PATCH /api/v1/bookings/:id/payment-method
// @access  Private (User)
export const updatePaymentMethod = asyncHandler(async (req, res) => {
  const { paymentMethod } = req.body
  const booking = await Booking.findById(req.params.id)

  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  // Only allow updating if it belongs to the user
  if (booking.userId.toString() !== req.user.id) {
    return sendError(res, { message: 'Not authorized', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  // Only Cash / Online can be chosen for an amount still to be paid. WALLET is set at booking time and
  // only when the wallet paid the whole bill, so it can't be applied to (or removed from) a booking later.
  if (!['CASH', 'ONLINE'].includes(paymentMethod)) {
    return sendError(res, { message: 'Payment method must be CASH or ONLINE', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (booking.paymentStatus === 'PAID') {
    return sendError(res, { message: 'This booking is already paid', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (booking.status === 'CANCELLED') {
    return sendError(res, { message: 'This booking is cancelled', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (booking.paymentMethod === paymentMethod) {
    return res.json({ success: true, paymentMethod })
  }

  // Once a provider has confirmed receiving cash, the rest of the bill must stay on cash
  if (booking.assignments?.some(a => a.paymentStatus === 'PAID')) {
    return sendError(res, { message: 'Cash has already been collected for part of this booking', statusCode: HTTP_STATUS.BAD_REQUEST })
  }
  if (paymentMethod === 'CASH' && booking.contractorInfo?.services?.length > 0) {
    return sendError(res, { message: 'Contractor bookings can only be paid online', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const settings = await SystemSetting.findOne({ configKey: 'master_config' })
  const isModeDisabled = paymentMethod === 'CASH'
    ? settings?.paymentModes?.cashEnabled === false
    : settings?.paymentModes?.onlineEnabled === false
  if (isModeDisabled) {
    return sendError(res, { message: `${paymentMethod === 'CASH' ? 'Cash' : 'Online'} payment is currently unavailable`, statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  booking.paymentMethod = paymentMethod
  await booking.save()

  // If the work is already done, tell the provider(s) whether they now need to collect cash
  notifyProvidersOfPaymentMethodChange(booking).catch(err => console.warn('[Payment method change notification error]', err?.message))

  res.json({ success: true, paymentMethod })
})

async function notifyProvidersOfPaymentMethodChange(booking) {
  const assignments = (booking.assignments || []).filter(a => a.status !== 'CANCELLED' && a.labourId)
  const completedProviderIds = assignments.length > 0
    ? assignments.filter(a => a.status === 'COMPLETED').map(a => a.labourId)
    : (booking.status === 'COMPLETED' ? [booking.laborId || booking.acceptedLabourId] : [])
  const providerIds = [...new Set(completedProviderIds.filter(Boolean).map(String))]
  if (providerIds.length === 0) return

  const { sendNotificationToUser } = await import('../utils/pushNotificationHelper.js')
  const { InAppNotification } = await import('../models/InAppNotification.js')
  const { emitToUser } = await import('../socket.js')

  const shortBookingId = String(booking._id).slice(-6).toUpperCase()
  const isCash = booking.paymentMethod === 'CASH'
  const isTeam = assignments.length > 1
  const title = isCash ? 'Collect Cash from Customer' : 'Customer Will Pay Online'
  const body = isCash
    ? `The customer chose to pay cash for job #${shortBookingId}. Please collect ${isTeam ? 'your share' : `₹${booking.totalAmount}`} and confirm it in the app.`
    : `The customer switched to online payment for job #${shortBookingId}. Do not collect cash.`
  const link = `/serviceprovider/active-job/${booking._id}`
  const data = { type: 'JOB_STATUS_UPDATE', status: String(booking.status), bookingId: String(booking._id), link }

  await Promise.all(providerIds.map(async (providerId) => {
    const inApp = await InAppNotification.create({
      userId: providerId,
      title,
      body,
      type: 'BOOKING_STATUS',
      bookingId: booking._id,
      deliveryStatus: 'SENT',
      metadata: { bookingId: booking._id, status: String(booking.status), link },
    })
    emitToUser(providerId, 'NEW_IN_APP_NOTIFICATION', inApp)
    await sendNotificationToUser(providerId, { title, body, link, data })
  }))
}

export const updateBookingStatus = asyncHandler(async (req, res) => {
  const { id } = req.params
  const { status, otp, startWorkImage, endWorkImage, beforeImage, afterImage } = req.body
  const booking = await Booking.findById(id)

  if (!booking) return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })

  const isLabourer = String(req.user._id) !== String(booking.userId);
  const labourIdStr = String(req.user._id);

  if (isLabourer && !booking.acceptedLabourIds?.includes(labourIdStr) && String(booking.laborId) !== labourIdStr) {
    return sendError(res, { message: 'Unauthorized', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  if (status === 'CANCELLED' && isLabourer) {
    try {
      const { processVendorCancellation } = await import('../services/bookingCancellationService.js')
      const cancelResult = await processVendorCancellation({
        bookingId: booking._id,
        vendorId: req.user._id,
        reason: req.body.reason || 'Cancelled by service provider',
        reasonCategory: req.body.reasonCategory || 'Health or Personal Issue',
      })
      return sendSuccess(res, {
        message:
          cancelResult.status === 'CANCELLATION_REQUESTED'
            ? 'Cancellation requested. Sent to Admin Dashboard for approval.'
            : cancelResult.penaltyDeducted > 0
              ? `Booking cancelled. A late penalty of ₹${cancelResult.penaltyDeducted} was deducted.`
              : 'Booking cancelled. Booking will be re-broadcast to nearby service providers.',
        data: cancelResult,
      })
    } catch (err) {
      return sendError(res, { message: err.message, statusCode: HTTP_STATUS.BAD_REQUEST })
    }
  }

  const validTransitions = {
    'ACCEPTED': ['EN_ROUTE', 'CANCELLED'],
    'EN_ROUTE': ['STARTED', 'CANCELLED'],
    'STARTED': ['COMPLETED']
  }

  // Only the provider doing the job (or the admin) may move work forward. The customer can see the
  // start/completion OTPs, so without this they could complete their own booking.
  const actorRole = bookingActorRole(booking, req.user)
  if (['EN_ROUTE', 'STARTED', 'COMPLETED'].includes(status) && actorRole === 'CUSTOMER') {
    return sendError(res, { message: 'Only the assigned service provider can update the work status', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  // Find specific assignment if bulk booking
  let assignment = booking.assignments?.find(a => String(a.labourId) === labourIdStr);
  const currentStatus = assignment ? assignment.status : booking.status;

  if (currentStatus === status) {
    return sendSuccess(res, { message: `Status is already ${status}`, data: { booking } })
  }

  if (!validTransitions[currentStatus]?.includes(status)) {
    return sendError(res, { message: `Invalid transition from ${currentStatus} to ${status}`, statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  // Scheduled jobs: the provider may start the journey only within 30 minutes of the scheduled time
  if (status === 'EN_ROUTE' && booking.type === 'SCHEDULED' && booking.scheduledAt) {
    const msToStart = new Date(booking.scheduledAt).getTime() - Date.now()
    if (!isNaN(msToStart) && msToStart > 30 * 60 * 1000) {
      return sendError(res, { message: 'You can start your journey only 30 minutes before the scheduled time.', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
  }

  const startOtp = assignment ? assignment.startOtp : booking.startOtp;
  const completionOtp = assignment ? assignment.completionOtp : booking.completionOtp;

  // OTP Verification
  if (status === 'STARTED') {
    if (!otp) return sendError(res, { message: 'OTP is required to start the job', statusCode: HTTP_STATUS.BAD_REQUEST })
    if (otp !== startOtp) return sendError(res, { message: 'Invalid Start OTP', statusCode: HTTP_STATUS.BAD_REQUEST })
    const finalStartImg = startWorkImage || beforeImage

    if (assignment) {
      if (finalStartImg) assignment.startWorkImage = finalStartImg;
      assignment.startedAt = new Date();
    } else {
      if (finalStartImg) booking.startWorkImage = finalStartImg;
      booking.startedAt = new Date();
    }

    // Verify and record Late Fee Incident if partner arrived past grace period
    recordLateFeeIncident({
      booking,
      vendorId: req.user._id,
      arrivalTime: new Date(),
    }).catch((err) => console.warn('[Late Fee Hook Warning]', err?.message))
  }

  if (status === 'COMPLETED') {
    if (!otp) return sendError(res, { message: 'OTP is required to complete the job', statusCode: HTTP_STATUS.BAD_REQUEST })
    if (otp !== completionOtp) return sendError(res, { message: 'Invalid Completion OTP', statusCode: HTTP_STATUS.BAD_REQUEST })
    const finalEndImg = endWorkImage || afterImage

    if (assignment) {
      if (finalEndImg) assignment.endWorkImage = finalEndImg;
      assignment.completedAt = new Date();
    } else {
      if (finalEndImg) booking.endWorkImage = finalEndImg;
      booking.completedAt = new Date();
    }
    booking.completedBy = { userId: req.user._id, role: actorRole, at: new Date() }
  }

  if (assignment) {
    assignment.status = status;
  } else {
    booking.status = status;
  }

  // Sync multiServiceBooking item status if applicable
  if (booking.multiServiceBooking?.isMultiService && Array.isArray(booking.multiServiceBooking.items)) {
    const multiItems = booking.multiServiceBooking.items.filter(it =>
      String(it.assignedLabourId) === labourIdStr ||
      (assignment && String(it.serviceId) === String(assignment.serviceId))
    )
    multiItems.forEach(multiItem => {
      multiItem.status = status
      if (status === 'STARTED') multiItem.startedAt = new Date()
      if (status === 'COMPLETED') multiItem.completedAt = new Date()
    })

    const activeItems = booking.multiServiceBooking.items.filter(it => it.status !== 'CANCELLED')
    const itemStatuses = activeItems.map(it => it.status)
    if (itemStatuses.length > 0 && itemStatuses.every(s => s === 'COMPLETED')) {
      booking.status = 'COMPLETED'
    } else if (itemStatuses.some(s => s === 'COMPLETED')) {
      booking.status = 'PARTIALLY_COMPLETED'
    } else if (itemStatuses.some(s => s === 'STARTED')) {
      booking.status = 'STARTED'
    } else if (itemStatuses.some(s => s === 'EN_ROUTE')) {
      booking.status = 'EN_ROUTE'
    } else if (itemStatuses.length > 0 && itemStatuses.every(s => s === 'ACCEPTED')) {
      booking.status = 'ACCEPTED'
    } else if (itemStatuses.some(s => s === 'ACCEPTED')) {
      booking.status = 'PARTIALLY_ACCEPTED'
    }
  } else if (booking.assignments && booking.assignments.length > 0) {
    // Calculate top-level booking status based on assignments if it's a bulk booking
    const allStatuses = booking.assignments.map(a => a.status);
    const expectedQuantity = booking.quantity || 1;
    if (allStatuses.length > 0 && allStatuses.every(s => s === 'COMPLETED')) {
      booking.status = 'COMPLETED';
    } else if (allStatuses.some(s => s === 'STARTED' || s === 'COMPLETED')) {
      booking.status = 'STARTED';
    } else if (allStatuses.some(s => s === 'EN_ROUTE')) {
      booking.status = 'EN_ROUTE';
    } else if (allStatuses.length === expectedQuantity && allStatuses.every(s => s === 'ACCEPTED')) {
      booking.status = 'ACCEPTED';
    }
  } else if (!assignment) {
    booking.status = status;
  }

  await booking.save()

  // Phase 4: Handle Commission & Split Payouts upon Completion
  if (status === 'COMPLETED') {
    if (booking.paymentMethod === 'CASH') {
      // NOTE: For CASH bookings, settlement and marking paymentStatus as 'PAID'
      // is performed when the service provider or customer explicitly confirms cash collection via confirmCashPayment.
      if (booking.paymentStatus === 'PAID' || assignment?.paymentStatus === 'PAID') {
        try {
          const { settleCashBookingPayment } = await import('../services/labourWalletService.js')
          await settleCashBookingPayment({
            bookingId: booking._id,
            labourId: assignment ? req.user._id : null,
          })
        } catch (settleErr) {
          console.error('[Cash Settlement Error in updateBookingStatus]:', settleErr)
        }
      }
    } else if (booking.paymentMethod === 'ONLINE' || booking.paymentMethod === 'WALLET') {
      // ONLY payout if the customer has actually completed the online payment.
      // If they haven't paid yet, the paymentController will handle this payout later once they pay.
      if (booking.paymentStatus === 'PAID') {
        try {
          const { creditOnlineBookingPayout } = await import('../services/labourWalletService.js')
          await creditOnlineBookingPayout({ booking })
        } catch (payoutErr) {
          console.error('[Online Split Payout Error in updateBookingStatus]:', payoutErr)
        }

        // Settle booking commission reservation after payout updates AdminWallet status
        import('../services/walletEligibilityService.js').then(({ settleBookingCommission }) => {
          settleBookingCommission({ bookingId: booking._id }).catch(err => console.error('[Online Settlement Error]:', err))
        }).catch(() => { })
      }

      // Trigger Rewards & Incentives evaluation for participating vendors
      import('../services/rewardEvaluationService.js').then(({ evaluateVendorRewardsOnEvent }) => {
        const targetVendors = []
        if (booking.laborId) targetVendors.push(booking.laborId)
        if (booking.acceptedLabourId) targetVendors.push(booking.acceptedLabourId)
        if (booking.assignments && booking.assignments.length > 0) {
          booking.assignments.forEach(a => {
            if (a.labourId) targetVendors.push(typeof a.labourId === 'object' ? a.labourId._id : a.labourId)
          })
        }
        const uniqueVendors = [...new Set(targetVendors.map(String))]
        uniqueVendors.forEach(vId => {
          evaluateVendorRewardsOnEvent({ vendorId: vId, bookingId: booking._id })
        })
      }).catch(err => console.error('Reward evaluation on booking completion error:', err))

      // Cancel any pending reminders for completed booking
      import('../services/bookingReminderService.js').then(({ cancelRemindersForBooking }) => {
        cancelRemindersForBooking(booking._id, 'Booking completed').catch(console.error)
      }).catch(() => { })
    }

    // Award automatic 15% (or configured %) service completion credit to customer wallet
    if (booking.paymentStatus === 'PAID') {
      import('../services/userWalletService.js')
        .then(({ awardServiceCompletionWalletCredit }) => {
          awardServiceCompletionWalletCredit(booking._id).catch((creditErr) =>
            console.error('[Service Completion Wallet Credit Error in updateBookingStatus]:', creditErr)
          )
        })
        .catch((err) => console.error(err))
    }

    queueReferralCheck(booking._id)
  }

  // Phase 5: Handle Bounce Penalty if Labourer cancels an accepted/en-route booking
  let penaltyDeducted = 0
  if (status === 'CANCELLED') {
    const { reason = '', waivePenalty = false } = req.body
    booking.cancellationReason = reason || 'Cancelled'
    booking.cancelledAt = new Date()

    if (isLabourer) {
      booking.cancelledBy = 'LABOUR'
      if (assignment) {
        assignment.cancellationReason = reason || 'Cancelled by worker'
      }

      // Check if reason is an exempt fake/bogus customer alert
      const lowerReason = String(reason).toLowerCase()
      const isExempt = Boolean(waivePenalty) ||
        lowerReason.includes('fake') ||
        lowerReason.includes('unreachable') ||
        lowerReason.includes('wrong address') ||
        lowerReason.includes('customer requested') ||
        lowerReason.includes('customer cancelled')

      if (!isExempt) {
        // Record Bounce Penalty through central engine (supports review vs auto-deduct, audit, precedence)
        recordBounceIncident({
          booking,
          vendorId: req.user._id,
          reason: reason || 'Worker cancellation',
          cancelledBy: 'LABOUR',
          isExempt,
        }).then((res) => {
          if (res?.created && res.penalty?.deductedAmount) {
            booking.penaltyDeducted = res.penalty.deductedAmount
            if (assignment) assignment.penaltyDeducted = res.penalty.deductedAmount
          }
        }).catch((err) => console.warn('[Bounce Penalty Hook Warning]', err?.message))
      }
    } else {
      booking.cancelledBy = 'CUSTOMER'
    }

    // Refund customer wallet discount if booking cancelled
    if (booking.walletDiscount?.applied && booking.walletDiscount?.amount > 0) {
      import('../services/userWalletService.js').then(({ refundWalletForBooking }) => {
        refundWalletForBooking({
          userId: booking.userId,
          bookingId: booking._id,
          amount: booking.walletDiscount.amount,
          reason: `Refund for cancelled booking #${String(booking._id).slice(-6).toUpperCase()}`,
        }).catch(err => console.error('Error refunding customer wallet on cancellation:', err))
      })
    }

    // Release commission reservation hold
    import('../services/walletEligibilityService.js').then(({ releaseBookingCommissionReservation }) => {
      releaseBookingCommissionReservation({ bookingId: booking._id, reason: `Booking cancelled by ${booking.cancelledBy || 'User'}` })
        .catch(err => console.error('Error releasing commission reservation on cancellation:', err))
    }).catch(() => { })

    // Release held cash charges reservation for labourer if cash booking
    if (booking.paymentMethod === 'CASH') {
      const labourIdToRelease = booking.laborId || booking.acceptedLabourId || (assignment ? assignment.labourId : null)
      const expectedCharges = getBookingTotalAdminRecovery(booking)
      if (labourIdToRelease && expectedCharges > 0) {
        import('../services/labourWalletService.js').then(({ releaseCashBookingCharges }) => {
          releaseCashBookingCharges({ labourId: labourIdToRelease, bookingId: booking._id, amount: expectedCharges })
            .catch(err => console.error('Error releasing reservation on cancellation:', err))
        }).catch(() => { })
      }
    }

    // Cancel any scheduled reminders for this cancelled booking
    import('../services/bookingReminderService.js').then(({ cancelRemindersForBooking }) => {
      cancelRemindersForBooking(booking._id, `Booking cancelled by ${booking.cancelledBy || 'User'}: ${booking.cancellationReason || 'Cancelled'}`).catch(console.error)
    }).catch(err => console.error('[Import Error]', err))

    await booking.save()
    queueReferralCheck(booking._id)
  }

  // Notify customer
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_STATUS_UPDATE', {
      bookingId: booking._id,
      status,
      cancelledBy: booking.cancelledBy,
      cancellationReason: booking.cancellationReason,
      penaltyDeducted
    })
    if (booking.assignments && booking.assignments.length > 0) {
      booking.assignments.forEach(a => {
        const lid = typeof a.labourId === 'object' ? a.labourId._id : a.labourId;
        if (lid) emitToUser(lid, 'BOOKING_STATUS_UPDATE', {
          bookingId: booking._id,
          status,
          cancelledBy: booking.cancelledBy,
          cancellationReason: booking.cancellationReason,
          penaltyDeducted
        })
      });
    }
  }).catch(err => console.error(err))

  // Also send Push Notification & In-App Notification
  import('../utils/pushNotificationHelper.js').then(async ({ sendNotificationToUser, sendNotificationToAdmins }) => {
    // To Customer
    const shortBookingId = String(booking._id).slice(-6).toUpperCase()
    let customerTitle = 'Booking Update'
    let customerBody = `Your booking status is now ${status}`
    if (status === 'EN_ROUTE') {
      customerTitle = 'Service Partner On The Way! 🚗'
      customerBody = `Your assigned professional is heading towards your location for booking #${shortBookingId}.`
    } else if (status === 'STARTED') {
      customerTitle = 'Service Started! ⏱️'
      customerBody = `Work on booking #${shortBookingId} has started.`
    } else if (status === 'COMPLETED') {
      customerTitle = 'Service Completed! 🎉'
      customerBody = `Work on booking #${shortBookingId} is complete. Tap to view invoice and rate your provider.`
    } else if (status === 'CANCELLED') {
      customerTitle = 'Booking Cancelled'
      customerBody = `Booking #${shortBookingId} was cancelled: ${booking.cancellationReason || 'Cancelled'}`
    }

    // Customer In-App Notification Feed
    try {
      const { InAppNotification } = await import('../models/InAppNotification.js')
      const customerInApp = await InAppNotification.create({
        userId: booking.userId,
        title: customerTitle,
        body: customerBody,
        type: 'BOOKING_STATUS',
        bookingId: booking._id,
        deliveryStatus: 'SENT',
        metadata: {
          bookingId: booking._id,
          status: String(status),
          link: `/user/tracking/${booking._id}`,
        },
      })
      const { emitToUser } = await import('../socket.js')
      emitToUser(booking.userId, 'NEW_IN_APP_NOTIFICATION', customerInApp)
    } catch (inAppErr) {
      console.warn('[Customer InAppNotification status update error]', inAppErr?.message)
    }

    sendNotificationToUser(booking.userId, {
      title: customerTitle,
      body: customerBody,
      link: `/user/tracking/${booking._id}`,
      data: {
        type: 'BOOKING_STATUS_UPDATE',
        status: String(status),
        bookingId: String(booking._id),
        link: `/user/tracking/${booking._id}`,
      },
    }).catch((pushErr) => console.warn('[Customer status push error]', pushErr?.message))

    // Helper to notify assigned labourers (Push + InAppNotification)
    const notifyAssignedLabour = async (lid) => {
      if (!lid) return
      const provTitle = status === 'CANCELLED' && penaltyDeducted > 0 ? 'Bounce Penalty Applied' : 'Job Status Update'
      const provBody =
        status === 'CANCELLED' && penaltyDeducted > 0
          ? `Bounce penalty of ₹${penaltyDeducted} deducted for cancelling job #${shortBookingId}`
          : `Job #${shortBookingId} status is now ${status}`

      try {
        const { InAppNotification } = await import('../models/InAppNotification.js')
        const labourInApp = await InAppNotification.create({
          userId: lid,
          title: provTitle,
          body: provBody,
          type: 'BOOKING_STATUS',
          bookingId: booking._id,
          deliveryStatus: 'SENT',
          metadata: {
            bookingId: booking._id,
            status: String(status),
            link: '/serviceprovider',
          },
        })
        const { emitToUser } = await import('../socket.js')
        emitToUser(lid, 'NEW_IN_APP_NOTIFICATION', labourInApp)
      } catch (provInAppErr) {
        console.warn('[Provider InAppNotification status update error]', provInAppErr?.message)
      }

      sendNotificationToUser(lid, {
        title: provTitle,
        body: provBody,
        link: '/serviceprovider',
        data: {
          type: 'JOB_STATUS_UPDATE',
          status: String(status),
          bookingId: String(booking._id),
          link: '/serviceprovider',
        },
      }).catch((provPushErr) => console.warn('[Provider status push error]', provPushErr?.message))
    }

    // To Labourers
    if (booking.assignments && booking.assignments.length > 0) {
      for (const a of booking.assignments) {
        const lid = typeof a.labourId === 'object' ? a.labourId._id : a.labourId
        if (lid) await notifyAssignedLabour(lid)
      }
    } else if (booking.laborId) {
      await notifyAssignedLabour(booking.laborId)
    }

    // To Admins
    sendNotificationToAdmins({
      title: `📋 Booking #${shortBookingId} Update`,
      body: `Booking #${shortBookingId} status updated to ${status}.`,
      link: '/admin/bookings',
      data: {
        type: 'BOOKING_STATUS_UPDATE_ADMIN',
        status: String(status),
        bookingId: String(booking._id),
        link: '/admin/bookings',
      }
    }).catch(err => console.warn('[Admin Status Push Error]', err?.message))

    // Socket alert to Admins
    import('../socket.js').then(({ emitToAdmins }) => {
      emitToAdmins('BOOKING_STATUS_UPDATE_ADMIN', {
        bookingId: booking._id,
        shortBookingId,
        status,
      })
    }).catch(() => { })
  }).catch(err => console.error(err))

  return sendSuccess(res, {
    message: penaltyDeducted > 0
      ? `Booking marked as ${status}. Bounce penalty of ₹${penaltyDeducted} has been deducted.`
      : `Booking marked as ${status}`,
    data: { booking, penaltyDeducted }
  })
})

export const confirmCashPayment = asyncHandler(async (req, res) => {
  const { id } = req.params

  const booking = await Booking.findById(id)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  const isCustomer = booking.userId && booking.userId.toString() === req.user._id.toString()
  const isAssignedLabour =
    (booking.laborId && booking.laborId.toString() === req.user._id.toString()) ||
    booking.acceptedLabourIds?.some(id => String(id) === String(req.user._id)) ||
    booking.assignments?.some(a => {
      const lid = typeof a.labourId === 'object' ? a.labourId?._id : a.labourId
      return lid && String(lid) === String(req.user._id)
    })
  const isAdmin = req.user.role === 'admin'

  if (!isCustomer && !isAssignedLabour && !isAdmin) {
    return sendError(res, { message: 'Unauthorized to confirm cash payment for this booking', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  if (!['STARTED', 'PARTIALLY_COMPLETED', 'COMPLETED'].includes(booking.status)) {
    return sendError(res, { message: 'Booking must be started or completed before confirming cash payment', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (booking.paymentMethod !== 'CASH') {
    return sendError(res, { message: 'Not a cash booking', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const cashActorRole = isAssignedLabour ? 'PROVIDER' : isAdmin ? 'ADMIN' : 'CUSTOMER'
  // A provider/admin confirmation is stronger evidence than the customer's own, so it is never overwritten
  const recordCashConfirmation = () => {
    if (!['PROVIDER', 'ADMIN'].includes(booking.cashConfirmedBy?.role)) {
      booking.cashConfirmedBy = { userId: req.user._id, role: cashActorRole, at: new Date() }
    }
  }

  if (booking.paymentStatus === 'PAID') {
    if (cashActorRole !== 'CUSTOMER') {
      recordCashConfirmation()
      await booking.save()
      queueReferralCheck(booking._id)
    }
    try {
      await booking.populate('assignments.labourId', 'fullName phone profileImageUrl serviceIds labourProfile rating experienceYears')
    } catch (popErr) {
      console.error('[confirmCashPayment populate error]:', popErr)
    }
    return sendSuccess(res, { message: 'Already paid', data: { booking } })
  }

  const hasAssignments = Array.isArray(booking.assignments) && booking.assignments.length > 0
  const liveAssignments = hasAssignments ? booking.assignments.filter(a => a.status !== 'CANCELLED') : []
  const reqUid = String(req.user._id)

  let settleTargetLabourId = null
  if (hasAssignments && isAssignedLabour && !isCustomer && !isAdmin) {
    liveAssignments.forEach((a) => {
      const lid = String(typeof a.labourId === 'object' ? a.labourId?._id : a.labourId)
      if (lid === reqUid) {
        a.paymentStatus = 'PAID'
      }
    })
    const allPaid = liveAssignments.length > 0 && liveAssignments.every(a => a.paymentStatus === 'PAID')
    if (allPaid) {
      booking.paymentStatus = 'PAID'
    }
    settleTargetLabourId = req.user._id
  } else {
    liveAssignments.forEach((a) => {
      a.paymentStatus = 'PAID'
    })
    booking.paymentStatus = 'PAID'
  }
  recordCashConfirmation()
  await booking.save()

  // Perform atomic cash booking settlement (recovering proportional commission + platform fee + taxes)
  try {
    const { settleCashBookingPayment } = await import('../services/labourWalletService.js')
    await settleCashBookingPayment({ bookingId: booking._id, labourId: settleTargetLabourId })
  } catch (err) {
    console.error('[Cash Settlement Error in confirmCashPayment]:', err)
  }

  // Award automatic 15% (or configured %) service completion credit to customer wallet once fully paid
  if (booking.paymentStatus === 'PAID') {
    try {
      const { awardServiceCompletionWalletCredit } = await import('../services/userWalletService.js')
      await awardServiceCompletionWalletCredit(booking._id)
    } catch (creditErr) {
      console.error('[Service Completion Wallet Credit Error in confirmCashPayment]:', creditErr)
    }
  }
  queueReferralCheck(booking._id)

  // Notify relevant parties
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: booking.paymentStatus })
    if (hasAssignments) {
      booking.assignments.forEach(a => {
        const lid = typeof a.labourId === 'object' ? a.labourId._id : a.labourId;
        if (lid && (!settleTargetLabourId || String(lid) === String(settleTargetLabourId) || booking.paymentStatus === 'PAID')) {
          emitToUser(lid, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: a.paymentStatus || booking.paymentStatus })
        }
      });
    } else if (booking.laborId) {
      emitToUser(booking.laborId, 'BOOKING_STATUS_UPDATE', { bookingId: booking._id, status: booking.status, paymentStatus: booking.paymentStatus })
    }
  }).catch(err => console.error(err))

  // Populate team member details so clients can render names after payment
  try {
    await booking.populate('assignments.labourId', 'fullName phone profileImageUrl serviceIds labourProfile rating experienceYears')
  } catch (popErr) {
    console.error('[confirmCashPayment populate error]:', popErr)
  }

  return sendSuccess(res, { message: 'Cash payment confirmed', data: { booking } })
})

export const addExtraTime = asyncHandler(async (req, res) => {
  const { id } = req.params
  const { extraHours: rawExtra, assignmentId } = req.body
  const extraHours = parseFloat(rawExtra) || 0 // supports 0.5 = 30 min

  if (extraHours < 0.5) {
    return sendError(res, { message: 'Extra time must be at least 30 minutes (0.5)', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const booking = await Booking.findById(id)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  if (booking.userId.toString() !== req.user._id.toString()) {
    return sendError(res, { message: 'Unauthorized', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  if (!['ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED'].includes(booking.status)) {
    return sendError(res, { message: 'Cannot add extra time at this status', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (booking.paymentStatus === 'PAID') {
    return sendError(res, { message: 'Booking is already paid', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const totalExtraAmount = (booking.assignments && booking.assignments.length > 0)
    ? booking.assignments.reduce((sum, a) => sum + (a.extraAmount || 0), 0)
    : (booking.extraAmount || 0)

  const originalBasePrice = booking.basePrice - totalExtraAmount

  let totalProfessionals = booking.quantity || 1
  if (booking.contractorInfo && booking.contractorInfo.services && booking.contractorInfo.services.length > 0) {
    totalProfessionals = booking.contractorInfo.services.reduce((sum, s) => sum + (s.quantity || 1), 0)
  }

  let hourlyRate = originalBasePrice / (booking.hours * totalProfessionals)

  // If specific assignment is provided, try to find its exact service rate
  if (assignmentId && booking.assignments && booking.contractorInfo && booking.contractorInfo.services) {
    const assignment = booking.assignments.find(a => String(a.labourId) === String(assignmentId) || String(a._id) === String(assignmentId))
    if (assignment && assignment.serviceId) {
      const serviceInfo = booking.contractorInfo.services.find(s => String(s.serviceId) === String(assignment.serviceId))
      if (serviceInfo && serviceInfo.price) {
        hourlyRate = serviceInfo.price
      }
    }
  }

  const addedBasePrice = extraHours * hourlyRate

  let newBasePrice = booking.basePrice + addedBasePrice

  const settings = await SystemSetting.findOne({ configKey: 'master_config' })

  let gstPercentage = 0
  if (booking.subcategoryId) {
    const subcategory = await LabourSubcategory.findById(booking.subcategoryId)
    if (subcategory) {
      const { LabourCategory } = await import('../models/LabourCategory.js')
      const category = await LabourCategory.findById(subcategory.categoryId)
      gstPercentage = resolveCategoryGstPercentage(category, settings)
    } else {
      gstPercentage = resolveCategoryGstPercentage(null, settings)
    }
  } else {
    gstPercentage = resolveCategoryGstPercentage(null, settings)
  }

  const charges = computeBookingCharges({
    basePrice: newBasePrice,
    settings,
    gstPercentage,
  })

  // Update specific assignment or the whole booking
  if (assignmentId && booking.assignments && booking.assignments.length > 0) {
    const assignment = booking.assignments.find(a => String(a.labourId) === String(assignmentId) || String(a._id) === String(assignmentId))
    if (!assignment) return sendError(res, { message: 'Assignment not found', statusCode: HTTP_STATUS.NOT_FOUND })
    assignment.extraHours = (assignment.extraHours || 0) + extraHours
    assignment.extraAmount = (assignment.extraAmount || 0) + addedBasePrice
  } else {
    booking.extraHours = (booking.extraHours || 0) + extraHours
    booking.extraAmount = (booking.extraAmount || 0) + addedBasePrice
  }

  booking.basePrice = newBasePrice
  booking.platformFee = charges.platformFee
  booking.providerPlatformFee = charges.providerPlatformFee
  booking.taxes = charges.taxes
  booking.providerTaxes = charges.providerTaxes
  // Keep the amount already paid from the wallet off the customer's payable total
  const walletPaid = booking.walletDiscount?.applied ? Number(booking.walletDiscount.amount) || 0 : 0
  booking.totalAmount = Math.max(0, charges.totalAmount - walletPaid)
  booking.commissionAmount = charges.commissionAmount
  booking.userCommissionAmount = charges.userCommissionAmount
  booking.laborShare = charges.laborShare
  booking.chargeConfigSnapshot = charges.chargeConfigSnapshot

  await booking.save()

  // Notify socket
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_UPDATED', { bookingId: booking._id })
  }).catch(err => console.error(err))

  return sendSuccess(res, { message: 'Extra time added successfully', data: { booking } })
})

function generateInvoiceNumber() {
  return `INV-${Math.random().toString(36).substring(2, 10).toUpperCase()}`
}

export const generateMyInvoice = asyncHandler(async (req, res) => {
  const { id } = req.params

  const booking = await Booking.findById(id)
    .populate('subcategoryId')
    .populate('serviceId').populate('contractorInfo.services.serviceId')
    .populate('laborId', 'fullName phone profileImageUrl')
    .populate('userId', 'fullName phone')
    .populate('assignments.labourId', 'fullName phone profileImageUrl serviceIds labourProfile')
    .lean()

  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  // Ensure it's the user's booking
  if (String(booking.userId._id || booking.userId) !== String(req.user._id)) {
    return sendError(res, { message: 'Unauthorized', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  let invoice = await Invoice.findOne({ requestId: id }).lean()

  // Repair invoices generated before platform fee or user commission was stored on them.
  const repairSet = {}
  if (
    invoice &&
    !Number(invoice.platformFee) &&
    Number(booking.platformFee) > 0 &&
    !(booking.contractorInfo?.services?.length > 0)
  ) {
    repairSet.platformFee = Number(booking.platformFee)
  }
  if (
    invoice &&
    !Number(invoice.userCommissionAmount) &&
    Number(booking.userCommissionAmount) > 0 &&
    !(booking.contractorInfo?.services?.length > 0)
  ) {
    repairSet.userCommissionAmount = Number(booking.userCommissionAmount)
  }
  if (Object.keys(repairSet).length > 0) {
    const nextPf = repairSet.platformFee !== undefined ? repairSet.platformFee : (invoice.platformFee || 0)
    const nextUc = repairSet.userCommissionAmount !== undefined ? repairSet.userCommissionAmount : (invoice.userCommissionAmount || 0)
    repairSet.total = (invoice.subtotal || 0) + (invoice.gstTotal || 0) + nextPf + nextUc
    invoice = await Invoice.findByIdAndUpdate(
      invoice._id,
      { $set: repairSet },
      { new: true },
    ).lean()
  }

  if (!invoice) {
    let lines = []
    if (booking.contractorInfo?.services?.length > 0) {
      const services = booking.contractorInfo.services || []
      const assignments = booking.assignments || []
      const bookingHours = booking.duration || booking.hours || 1

      let subtotal = 0
      lines = services.map((s, idx) => {
        const sId = s.serviceId?._id ? String(s.serviceId._id) : String(s.serviceId || '')
        let matched = assignments.filter(a => {
          const aSvcId = a.serviceId?._id ? String(a.serviceId._id) : String(a.serviceId || '')
          return aSvcId && aSvcId === sId
        })
        if (matched.length === 0 && assignments.length > 0) {
          let offset = 0
          for (let i = 0; i < idx; i++) offset += Number(services[i].quantity) || 1
          matched = assignments.slice(offset, offset + (Number(s.quantity) || 1))
        }

        const completedAssignments = matched.filter(a => a.status === 'COMPLETED')
        const completedCount = completedAssignments.length
        const extraHours = completedAssignments.reduce((acc, a) => acc + (Number(a.extraHours) || 0), 0)
        const lineAmount = ((s.price || 0) * bookingHours * completedCount) + ((s.price || 0) * extraHours)
        subtotal += lineAmount

        return {
          description: `Service - ${s.serviceId?.name || 'Contractor Service'} (${completedCount}/${s.quantity || 1} completed)`,
          categoryId: booking.subcategoryId,
          billableUnits: completedCount,
          ratePerUnit: s.price || 0,
          amount: lineAmount,
          gstAmount: 0,
        }
      })

      const originalBase = booking.basePrice || subtotal
      const ratio = originalBase > 0 ? subtotal / originalBase : 0
      const gstTotal = Math.round((booking.taxes || 0) * ratio)
      const platformFee = subtotal > 0 ? (booking.platformFee || 0) : 0
      const userCommissionAmount = subtotal > 0 ? Math.round((booking.userCommissionAmount || 0) * ratio) : 0
      const total = subtotal + gstTotal + platformFee + userCommissionAmount

      invoice = await Invoice.create({
        invoiceNumber: generateInvoiceNumber(),
        contractorId: booking.contractorInfo?.services ? booking.userId._id || booking.userId : undefined,
        requestId: booking._id,
        type: 'attendance',
        billingMode: 'postpaid',
        status: INVOICE_STATUS.ISSUED,
        lines,
        subtotal,
        gstTotal,
        platformFee,
        userCommissionAmount,
        total,
        issuedAt: new Date(),
        dueDate: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
      })
    } else {
      lines = [
        {
          description: `Service - ${booking.serviceId?.name || 'Booking Service'}`,
          categoryId: booking.subcategoryId,
          billableUnits: booking.quantity || 1,
          ratePerUnit: booking.basePrice || 0,
          amount: booking.basePrice || 0,
          gstAmount: booking.taxes || 0,
        }
      ]

      // Gross bill = base + platform fee + taxes + userCommission. (booking.totalAmount is the amount still payable,
      // which is 0 for wallet-paid bookings, so it can't be used as the invoice total.)
      const normalPlatformFee = Number(booking.platformFee || 0)
      const normalUserComm = Number(booking.userCommissionAmount || 0)
      invoice = await Invoice.create({
        invoiceNumber: generateInvoiceNumber(),
        contractorId: undefined,
        requestId: booking._id,
        type: 'attendance',
        billingMode: 'postpaid',
        status: INVOICE_STATUS.ISSUED,
        lines,
        subtotal: booking.basePrice || 0,
        gstTotal: booking.taxes || 0,
        platformFee: normalPlatformFee,
        userCommissionAmount: normalUserComm,
        total: (booking.basePrice || 0) + normalPlatformFee + (booking.taxes || 0) + normalUserComm,
        issuedAt: new Date(),
        dueDate: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
      })
    }
  }

  // Hide OTPs
  delete booking.startOtp
  delete booking.completionOtp
  if (booking.assignments) {
    booking.assignments.forEach(a => {
      delete a.startOtp;
      delete a.completionOtp;
    })
  }

  return sendSuccess(res, { data: { invoice, booking }, statusCode: HTTP_STATUS.CREATED })
})

export const getCustomerCancellationEligibilityController = asyncHandler(async (req, res) => {
  const { id } = req.params
  const eligibility = await getCustomerCancellationEligibility(id, req.user._id)
  return sendSuccess(res, { data: eligibility })
})

export const cancelCustomerBooking = asyncHandler(async (req, res) => {
  const { id } = req.params
  const { reason, reasonNote, forceCancel } = req.body

  if (!reason || !String(reason).trim()) {
    return sendError(res, {
      message: 'Cancellation reason is required',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  const result = await processCustomerCancellation({
    bookingId: id,
    customerId: req.user._id,
    reason: String(reason).trim(),
    reasonNote: reasonNote ? String(reasonNote).trim() : '',
    forceCancel: Boolean(forceCancel),
  })

  return sendSuccess(res, {
    message: result.message || 'Booking cancelled successfully',
    data: result,
  })
})

export const cancelBookingItem = asyncHandler(async (req, res) => {
  const { id, itemId } = req.params
  const { reason, reasonNote } = req.body

  const booking = await Booking.findById(id)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  // Authorization check: must be the booking owner
  if (String(booking.userId) !== String(req.user._id)) {
    return sendError(res, { message: 'Unauthorized to cancel items on this booking', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  if (!booking.multiServiceBooking?.isMultiService || !Array.isArray(booking.multiServiceBooking.items)) {
    return sendError(res, { message: 'This booking is not a multi-service booking', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  const item = booking.multiServiceBooking.items.find(it => String(it._id) === String(itemId))
  if (!item) {
    return sendError(res, { message: 'Service item not found in booking', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  if (item.status === 'CANCELLED') {
    return sendError(res, { message: 'This service item is already cancelled', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  if (item.status === 'COMPLETED') {
    return sendError(res, { message: 'Completed services cannot be cancelled', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  // Check cancellation penalty applicability for individual item
  const { getBookingCancellationSettings } = await import('../services/bookingCancellationService.js')
  const settings = await getBookingCancellationSettings()
  const { calculatePenaltyAmount, prepareCancellationPenaltyRecord, hasPaidCancellationPenalty } = await import('../services/cancellationPenaltyService.js')
  const calc = calculatePenaltyAmount({ booking, settings, itemId })

  // The penalty can only be skipped if it has actually been paid (verified server-side),
  // never through a client-supplied flag.
  const penaltyAlreadyPaid = calc.penaltyApplicable ? await hasPaidCancellationPenalty(booking._id, itemId) : false

  if (calc.penaltyApplicable && !penaltyAlreadyPaid) {
    const penaltyRes = await prepareCancellationPenaltyRecord({
      booking,
      customerId: req.user._id,
      settings,
      itemId,
      reason,
      reasonNote,
    })
    return sendSuccess(res, {
      message: 'Cancellation penalty payment is required to cancel this service item. Once paid, the policy will restart.',
      data: {
        penaltyRequired: true,
        status: 'PENALTY_PENDING',
        itemId,
        penalty: penaltyRes.penalty,
        billingSummary: penaltyRes.billingSummary,
        cycle: penaltyRes.cycle,
      },
    })
  }

  // Mark item as cancelled
  item.status = 'CANCELLED'
  item.cancellationReason = [reason, reasonNote].filter(Boolean).join(': ')
  item.cancelledAt = new Date()

  // Update corresponding assignment if assigned
  let notifiedLabourId = null
  if (item.assignedLabourId) {
    notifiedLabourId = item.assignedLabourId
    if (Array.isArray(booking.assignments)) {
      const assignment = booking.assignments.find(a =>
        String(a.labourId) === String(item.assignedLabourId) &&
        String(a.serviceId) === String(item.serviceId)
      )
      if (assignment) {
        assignment.status = 'CANCELLED'
        assignment.cancellationReason = item.cancellationReason
      }
    }
  }

  // Recalculate parent booking status
  const activeItems = booking.multiServiceBooking.items.filter(it => it.status !== 'CANCELLED')
  if (activeItems.length === 0) {
    booking.status = 'CANCELLED'
    booking.cancelledBy = 'CUSTOMER'
    booking.cancelledAt = new Date()
    booking.cancellationReason = item.cancellationReason
  } else {
    const activeStatuses = activeItems.map(it => it.status)
    if (activeStatuses.every(s => s === 'COMPLETED')) {
      booking.status = 'COMPLETED'
    } else if (activeStatuses.some(s => s === 'COMPLETED')) {
      booking.status = 'PARTIALLY_COMPLETED'
    } else if (activeStatuses.some(s => s === 'STARTED')) {
      booking.status = 'STARTED'
    } else if (activeStatuses.some(s => s === 'EN_ROUTE')) {
      booking.status = 'EN_ROUTE'
    } else if (activeStatuses.every(s => s === 'ACCEPTED')) {
      booking.status = 'ACCEPTED'
    } else if (activeStatuses.some(s => s === 'ACCEPTED')) {
      booking.status = 'PARTIALLY_ACCEPTED'
    } else {
      booking.status = 'PARTIALLY_CANCELLED'
    }
  }

  // Calculate refund if paid
  let refundAmount = 0
  if (booking.paymentStatus === 'PAID') {
    refundAmount = Number(item.itemTotal) || 0
    if (refundAmount > 0) {
      try {
        let wallet = await Wallet.findOne({ userId: booking.userId })
        if (!wallet) wallet = new Wallet({ userId: booking.userId })
        const balanceBefore = Number(wallet.balance || wallet.selfBalance || 0)
        const balanceAfter = balanceBefore + refundAmount
        wallet.balance = (wallet.balance || 0) + refundAmount
        wallet.selfBalance = (wallet.selfBalance || 0) + refundAmount
        await wallet.save()

        const { WalletTransaction } = await import('../models/WalletTransaction.js')
        const shortCode = String(booking._id).slice(-6).toUpperCase()
        await WalletTransaction.create({
          walletId: wallet._id,
          userId: booking.userId,
          type: 'CREDIT',
          amount: refundAmount,
          balanceBefore,
          balanceAfter,
          description: `Refund for cancelled service "${item.serviceName}" on booking #${shortCode}`,
          context: 'REFUND',
          referenceType: 'BOOKING',
          referenceId: booking._id,
          status: 'COMPLETED',
        })
      } catch (err) {
        console.error('[ITEM_REFUND_ERROR] Failed to credit wallet for item cancellation:', err)
      }
    }
  }

  await booking.save()
  queueReferralCheck(booking._id)

  // Notify assigned labourer if applicable
  if (notifiedLabourId) {
    import('../utils/pushNotificationHelper.js').then(({ sendNotificationToUser }) => {
      sendNotificationToUser(notifiedLabourId, {
        title: 'Service Item Cancelled',
        body: `Customer has cancelled service "${item.serviceName}" on booking #${String(booking._id).slice(-6).toUpperCase()}`,
        data: { bookingId: String(booking._id), itemId: String(itemId) }
      }).catch(err => console.error('Push notification error on item cancel:', err))
    })
  }

  // Socket notification
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_ITEM_CANCELLED', {
      bookingId: booking._id,
      itemId,
      status: item.status,
      parentStatus: booking.status,
      refundAmount,
    })
  }).catch(err => console.error('Socket error on item cancel:', err))

  return sendSuccess(res, {
    message: `Service "${item.serviceName}" cancelled successfully`,
    data: { booking, item, refundAmount }
  })
})

export const rescheduleBookingController = asyncHandler(async (req, res) => {
  const { id } = req.params
  const { scheduledAt, timeSlot, endTime, reason, reasonNote } = req.body

  if (!scheduledAt) {
    return sendError(res, {
      message: 'New scheduled date is required to reschedule',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  const booking = await Booking.findById(id)
    .populate('serviceId', 'name')
    .populate('subcategoryId', 'name')
    .populate('packageBooking.packageId', 'name')

  if (!booking) {
    return sendError(res, {
      message: 'Booking not found',
      statusCode: HTTP_STATUS.NOT_FOUND,
    })
  }

  // Authorization check: must be owner, contractor, or admin
  const isOwner = String(booking.userId) === String(req.user._id)
  const isAdmin = req.user.role === 'admin'
  const isContractor = req.user.role === 'contractor' && String(booking.userId) === String(req.user._id)

  if (!isOwner && !isAdmin && !isContractor) {
    return sendError(res, {
      message: 'Unauthorized to reschedule this booking',
      statusCode: HTTP_STATUS.FORBIDDEN,
    })
  }

  // Allowed statuses
  const reschedulableStatuses = ['CREATED', 'BROADCASTING', 'ACCEPTED', 'ASSIGNED', 'PARTIALLY_ACCEPTED']
  if (!reschedulableStatuses.includes(booking.status)) {
    return sendError(res, {
      message: `Cannot reschedule booking in status "${booking.status}". Only upcoming/pending bookings can be rescheduled.`,
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  const effectiveSlot = timeSlot || booking.timeSlot || '09:00 AM'
  const newScheduledDate = parseISTDateTime(scheduledAt, effectiveSlot)

  if (!newScheduledDate || isNaN(newScheduledDate.getTime())) {
    return sendError(res, {
      message: 'Invalid date or time slot provided',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  // Ensure scheduled time is not in the deep past (allow 10 minute buffer for local clock differences)
  if (newScheduledDate.getTime() < Date.now() - 10 * 60 * 1000) {
    return sendError(res, {
      message: 'Cannot reschedule to a past date or time. Please select an upcoming slot.',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  const oldScheduledAt = booking.scheduledAt || booking.createdAt
  const oldTimeSlot = booking.timeSlot || ''
  const effectiveReason = [reason, reasonNote].filter(Boolean).join(': ') || 'Customer requested reschedule'
  const rescheduledByRole = isAdmin ? 'ADMIN' : (req.user.role === 'contractor' ? 'CONTRACTOR' : 'CUSTOMER')

  const historyEntry = {
    rescheduledAt: new Date(),
    rescheduledBy: rescheduledByRole,
    oldScheduledAt,
    newScheduledAt: newScheduledDate,
    oldTimeSlot,
    newTimeSlot: effectiveSlot,
    reason: effectiveReason,
  }

  // Update booking fields
  booking.scheduledAt = newScheduledDate
  booking.timeSlot = effectiveSlot
  if (endTime) booking.endTime = endTime
  booking.type = 'SCHEDULED'
  booking.date = typeof scheduledAt === 'string' ? scheduledAt.split('T')[0] : newScheduledDate.toISOString().split('T')[0]
  booking.isRescheduled = true
  booking.rescheduledAt = new Date()
  booking.rescheduledBy = rescheduledByRole
  booking.rescheduleReason = effectiveReason
  booking.rescheduleCount = (booking.rescheduleCount || 0) + 1
  if (!Array.isArray(booking.rescheduleHistory)) {
    booking.rescheduleHistory = []
  }
  booking.rescheduleHistory.push(historyEntry)

  await booking.save()

  // Reschedule reminder jobs asynchronously
  import('../services/bookingReminderService.js')
    .then(({ rescheduleRemindersForBooking }) => {
      rescheduleRemindersForBooking(booking._id).catch(err => {
        console.error('[REMINDER_ENGINE] Failed to reschedule reminders for booking:', err)
      })
    })
    .catch(err => console.error('Failed to import bookingReminderService:', err))

  const shortCode = String(booking._id).slice(-6).toUpperCase()
  const formattedTimeStr = newScheduledDate.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }) + (effectiveSlot ? ` (${effectiveSlot})` : '')

  // Create In-App Notification for customer
  import('../models/InAppNotification.js')
    .then(async ({ InAppNotification }) => {
      await InAppNotification.create({
        userId: booking.userId,
        title: 'Booking Rescheduled 📅',
        body: `Your booking #${shortCode} has been rescheduled to ${formattedTimeStr}.`,
        type: 'BOOKING_UPDATE',
        metadata: { bookingId: booking._id, action: 'RESCHEDULED', newScheduledAt: newScheduledDate },
      }).catch(e => console.warn('InAppNotification error:', e.message))
    })
    .catch(err => console.error(err))

  // Notify assigned labourer/partners if present
  const assignedPartnerIds = new Set()
  if (booking.laborId) assignedPartnerIds.add(String(booking.laborId._id || booking.laborId))
  if (booking.acceptedLabourId) assignedPartnerIds.add(String(booking.acceptedLabourId))
  if (Array.isArray(booking.assignments)) {
    booking.assignments.forEach(a => {
      const lid = a.labourId?._id || a.labourId
      if (lid) assignedPartnerIds.add(String(lid))
    })
  }

  if (assignedPartnerIds.size > 0) {
    import('../utils/pushNotificationHelper.js')
      .then(({ sendNotificationToUser }) => {
        for (const partnerId of assignedPartnerIds) {
          sendNotificationToUser(partnerId, {
            title: 'Customer Rescheduled Booking ⏰',
            body: `Job #${shortCode} has been rescheduled to ${formattedTimeStr}. Please check your calendar.`,
            data: { type: 'booking_rescheduled', bookingId: String(booking._id) },
          }).catch(err => console.error('Push error on reschedule:', err))
        }
      })
      .catch(err => console.error(err))

    import('../models/InAppNotification.js')
      .then(async ({ InAppNotification }) => {
        for (const partnerId of assignedPartnerIds) {
          await InAppNotification.create({
            userId: partnerId,
            title: 'Job Rescheduled By Customer ⏰',
            body: `Booking #${shortCode} rescheduled to ${formattedTimeStr}.`,
            type: 'BOOKING_UPDATE',
            metadata: { bookingId: booking._id, action: 'RESCHEDULED', newScheduledAt: newScheduledDate },
          }).catch(e => console.warn('InAppNotification error for partner:', e.message))
        }
      })
      .catch(err => console.error(err))
  }

  // Socket notification
  import('../socket.js')
    .then(({ emitToUser }) => {
      emitToUser(booking.userId, 'BOOKING_RESCHEDULED', {
        bookingId: booking._id,
        scheduledAt: newScheduledDate,
        timeSlot: effectiveSlot,
        date: booking.date,
        isRescheduled: true,
      })
      for (const partnerId of assignedPartnerIds) {
        emitToUser(partnerId, 'BOOKING_RESCHEDULED', {
          bookingId: booking._id,
          scheduledAt: newScheduledDate,
          timeSlot: effectiveSlot,
          date: booking.date,
          isRescheduled: true,
        })
      }
    })
    .catch(err => console.error('Socket error on reschedule:', err))

  return sendSuccess(res, {
    message: `Booking successfully rescheduled to ${formattedTimeStr}`,
    data: {
      booking,
      scheduledAt: newScheduledDate,
      timeSlot: effectiveSlot,
      formattedTimeStr,
    },
  })
})




/**
 * POST /bookings/:id/research
 * Customer presses "Search again" after no service provider accepted (booking FAILED/expired).
 * Restarts the broadcast for the SAME booking instead of creating a new one.
 */
export const researchBooking = asyncHandler(async (req, res) => {
  const booking = await Booking.findById(req.params.id)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }
  if (String(booking.userId) !== String(req.user._id)) {
    return sendError(res, { message: 'You can only search again for your own booking', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  const status = String(booking.status || '').toUpperCase()
  if (status === 'BROADCASTING') {
    return sendSuccess(res, { message: 'Search is already in progress', data: { booking, alreadySearching: true } })
  }
  if (status !== 'FAILED') {
    return sendError(res, {
      message: 'Search again is only available when no service provider has accepted the booking',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }
  if (booking.laborId || booking.acceptedLabourId || (booking.acceptedLabourIds && booking.acceptedLabourIds.length > 0)) {
    return sendError(res, { message: 'A service provider has already accepted this booking', statusCode: HTTP_STATUS.BAD_REQUEST })
  }

  // Fresh search: let providers who earlier declined see it again, then restart the cycle
  booking.status = 'CREATED'
  booking.rejectedBy = []
  booking.broadcastedTo = []
  await booking.save()

  const { startBroadcastCycle } = await import('../services/broadcastService.js')
  startBroadcastCycle(booking._id).catch((err) => console.error('[RESEARCH_BROADCAST_ERROR]', err))

  return sendSuccess(res, {
    message: 'Searching for service providers again',
    data: { booking: { ...booking.toObject(), status: 'BROADCASTING' } },
  })
})
