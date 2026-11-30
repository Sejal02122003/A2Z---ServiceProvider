import { Booking } from '../models/Booking.js'
import { SystemSetting } from '../models/SystemSetting.js'
import { resolveSpecialOfferConfig } from '../utils/chargeCalculator.js'

// Voided / unfulfilled bookings do not consume a customer's limited special-offer orders
export const VOID_BOOKING_STATUSES = ['DRAFT', 'CANCELLED', 'REFUNDED', 'FAILED']

/**
 * Pure helper evaluating whether a user is eligible for promotional service offers
 * based on their valid booking count and admin-configured first-N-orders limit.
 */
export function evaluateSpecialOfferEligibility(usedOrdersCount = 0, settingsDoc = null) {
  const cfg = resolveSpecialOfferConfig(settingsDoc)
  const cleanUsed = Math.max(0, Math.floor(Number(usedOrdersCount) || 0))
  const currentOrderNumber = cleanUsed + 1

  if (!cfg.isActive) {
    return {
      isLimitEnabled: false,
      maxEligibleOrders: cfg.maxEligibleOrders,
      usedOrdersCount: cleanUsed,
      remainingOfferOrders: null,
      currentOrderNumber,
      isEligible: true,
      message: '',
    }
  }

  const maxOrders = cfg.maxEligibleOrders
  const remainingOfferOrders = Math.max(0, maxOrders - cleanUsed)
  const isEligible = cleanUsed < maxOrders

  let message = ''
  if (maxOrders === 0) {
    message = 'Special offers are currently paused by admin.'
  } else if (isEligible) {
    message = `Special offer valid on your first ${maxOrders} order${maxOrders === 1 ? '' : 's'} (Order ${currentOrderNumber} of ${maxOrders}).`
  } else {
    message = `Special offers apply only on your first ${maxOrders} order${maxOrders === 1 ? '' : 's'} (${cleanUsed} already placed). Standard rates apply.`
  }

  return {
    isLimitEnabled: true,
    maxEligibleOrders: maxOrders,
    usedOrdersCount: cleanUsed,
    remainingOfferOrders,
    currentOrderNumber,
    isEligible,
    message,
  }
}

/**
 * Resolve Special Offer eligibility for a specific user from SystemSetting + Booking count.
 */
export async function getSpecialOfferEligibilityForUser(userId, settingsDoc = null) {
  let settings = settingsDoc
  if (!settings) {
    settings = await SystemSetting.findOne({ configKey: 'master_config' }).lean()
  }

  let usedOrdersCount = 0
  if (userId) {
    usedOrdersCount = await Booking.countDocuments({
      userId,
      status: { $nin: VOID_BOOKING_STATUSES },
    })
  }

  return evaluateSpecialOfferEligibility(usedOrdersCount, settings)
}

/**
 * Strip promotional offer pricing fields from a service object when the customer is no longer eligible.
 */
export function stripServiceSpecialOffers(serviceDoc) {
  if (!serviceDoc) return serviceDoc
  const plain = serviceDoc?.toObject ? serviceDoc.toObject() : { ...serviceDoc }

  plain.discountValue = 0
  plain.offerBadge = ''
  plain.offerDescription = ''

  if (Array.isArray(plain.subServices) && plain.subServices.length > 0) {
    plain.subServices = plain.subServices.map((ss) => {
      const subOrig = Number(ss.originalPrice) || 0
      const subPrice = Number(ss.price) || 0
      const regularPrice = subOrig > subPrice && subOrig > 0 ? subOrig : subPrice
      return {
        ...ss,
        price: regularPrice,
        originalPrice: regularPrice,
      }
    })
  }

  return plain
}

/**
 * Apply special offer eligibility across an array of services.
 */
export function applySpecialOfferEligibilityToServices(services = [], eligibility = null) {
  if (!Array.isArray(services) || !eligibility || eligibility.isEligible) {
    return services
  }
  return services.map(stripServiceSpecialOffers)
}
