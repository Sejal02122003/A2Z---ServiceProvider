/**
 * Resolves the authoritative price for a LabourService strictly from its active chargeType,
 * keeping PER_HOUR (hourlyPrice), UNIT_WISE (pricePerUnit), and NONE/Fixed-Flat (basePrice) independent.
 * @param {object | null | undefined} service
 * @returns {number}
 */
export function resolveServiceChargePrice(service) {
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
 * Returns true only when the service bills on an hourly basis.
 * @param {object | null | undefined} service
 * @returns {boolean}
 */
export function isHourlyChargeService(service) {
  return (service?.chargeType || 'PER_HOUR') === 'PER_HOUR'
}

/**
 * Resolves effective billing hours for a service, honoring minHours/maxHours when PER_HOUR
 * and always returning 1 for Fixed / Flat (NONE) and Unit Wise (UNIT_WISE) services.
 * @param {object | null | undefined} service
 * @param {number | string} requestedHours
 * @returns {number}
 */
export function resolveServiceBillingHours(service, requestedHours = 1) {
  if (!isHourlyChargeService(service)) return 1
  const parsed = Number.parseFloat(requestedHours)
  let h = Number.isFinite(parsed) && parsed > 0 ? parsed : 1
  const minH = Number(service?.minHours) || 0
  const maxH = Number(service?.maxHours) || 0
  if (minH > 0 && h < minH) h = minH
  if (maxH > 0 && h > maxH) h = maxH
  return h
}
