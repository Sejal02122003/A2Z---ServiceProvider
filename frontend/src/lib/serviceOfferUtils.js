/**
 * Service offer and discount computation utilities
 */

/**
 * Resolves the authoritative price for a service strictly from its active chargeType,
 * without cross-falling back between PER_HOUR, UNIT_WISE, and NONE (Fixed / Flat).
 * @param {Object | null | undefined} service
 * @returns {number}
 */
export function getServiceChargePrice(service) {
  if (!service) return 0
  const chargeType = service.chargeType || 'PER_HOUR'
  if (chargeType === 'UNIT_WISE') {
    return Number(service.pricePerUnit ?? 0)
  }
  if (chargeType === 'NONE') {
    return Number(service.basePrice ?? 0)
  }
  return Number(service.hourlyPrice ?? 0)
}

/**
 * Computes discount, discounted price, savings, and display badges for a service.
 * @param {Object} service - Service object from API or database
 * @returns {Object} Computed offer details
 */
export function getServiceOfferDetails(service) {
  if (!service) {
    return {
      hasOffer: false,
      originalPrice: 0,
      discountedPrice: 0,
      savings: 0,
      discountType: 'PERCENTAGE',
      discountValue: 0,
      offerBadge: '',
      offerDescription: '',
      unitLabel: '/hr',
      displayPrice: '₹0',
      displayOriginalPrice: '₹0',
      displaySavings: '₹0',
    }
  }

  const chargeType = service.chargeType || 'PER_HOUR'
  const unitName = service.unitName || ''

  let originalPrice
  let unitLabel
  let unitDivider = 1
  let isHalfHour = false

  if (chargeType === 'UNIT_WISE') {
    originalPrice = Number(service.pricePerUnit ?? 0)
    unitLabel = unitName ? `/${unitName}` : '/unit'
  } else if (chargeType === 'NONE') {
    originalPrice = Number(service.basePrice ?? 0)
    unitLabel = ''
  } else {
    // PER_HOUR
    originalPrice = Number(service.hourlyPrice ?? 0)
    isHalfHour = service.minHours === 0.5
    unitLabel = isHalfHour ? '/30min' : '/hr'
    unitDivider = isHalfHour ? 2 : 1
  }

  if (!originalPrice && !service.chargeType) {
    originalPrice = Number(service.price || service.rate || service.amount || 0)
  }

  const discountType = service.discountType || 'PERCENTAGE'
  const discountValue = Number(service.discountValue || 0)

  const hasOffer = discountValue > 0 && originalPrice > 0

  let discountedPrice = originalPrice
  if (hasOffer) {
    if (discountType === 'PERCENTAGE') {
      discountedPrice = Math.max(0, Math.round(originalPrice * (1 - discountValue / 100)))
    } else {
      discountedPrice = Math.max(0, originalPrice - discountValue)
    }
  }

  const savings = Math.max(0, originalPrice - discountedPrice)

  // Compute nice badge text
  let offerBadge = service.offerBadge
  if (!offerBadge && hasOffer) {
    offerBadge = discountType === 'PERCENTAGE' ? `${discountValue}% OFF` : `₹${discountValue} OFF`
  }

  const displayOriginalPrice = `₹${Math.round(originalPrice / unitDivider)}`
  const displayPrice = `₹${Math.round(discountedPrice / unitDivider)}`
  const displaySavings = `₹${Math.round(savings / unitDivider)}`

  return {
    hasOffer,
    originalPrice,
    discountedPrice,
    savings,
    discountType,
    discountValue,
    chargeType,
    unitName,
    offerBadge: offerBadge || '',
    offerDescription: service.offerDescription || '',
    isHalfHour,
    unitLabel,
    displayPrice: `${displayPrice}${unitLabel}`,
    rawDisplayPrice: displayPrice,
    displayOriginalPrice,
    displaySavings,
  }
}

/**
 * Extracts and sorts all discounted/special-offer services across grouped categories.
 * @param {Array} tradeGroups
 * @returns {Array}
 */
export function extractOfferedServices(tradeGroups = []) {
  if (!Array.isArray(tradeGroups)) return []
  const list = []
  for (const group of tradeGroups) {
    for (const cat of group?.categories || []) {
      for (const svc of cat?.services || []) {
        const offer = getServiceOfferDetails(svc)
        if (offer.hasOffer) {
          list.push({
            ...svc,
            parentCat: cat,
            groupName: group.name,
            offer,
          })
        }
      }
    }
  }
  return list.sort((a, b) => (b.offer.discountValue || 0) - (a.offer.discountValue || 0))
}
