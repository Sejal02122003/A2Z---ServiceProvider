/**
 * What the customer still has to pay for a booking, computed from the booking itself.
 * Never trust an amount sent by the app.
 *
 * Contractor bookings are billed only for the workers who completed; this mirrors
 * frontend/src/lib/completedBillingHelper.js, so change both together.
 */
export function getBookingAmountDue(booking) {
  const services = booking?.contractorInfo?.services || []
  if (services.length === 0) return Math.max(0, Number(booking?.totalAmount) || 0)

  const idOf = (v) => String(v?._id || v || '')
  const assignments = booking.assignments || []
  const hours = booking.duration || booking.hours || 1

  let completedBase = 0
  let requestedBase = 0
  let completedCount = 0

  services.forEach((svc, idx) => {
    const serviceId = idOf(svc.serviceId)
    const quantity = Number(svc.quantity) || 1
    const rate = Number(svc.price) || 0
    requestedBase += rate * hours * quantity

    let matched = assignments.filter((a) => idOf(a.serviceId) && idOf(a.serviceId) === serviceId)
    if (matched.length === 0 && assignments.length > 0) {
      const offset = services.slice(0, idx).reduce((sum, s) => sum + (Number(s.quantity) || 1), 0)
      matched = assignments.slice(offset, offset + quantity)
    }
    const done = matched.filter((a) => a.status === 'COMPLETED')
    completedCount += done.length
    const extraHours = done.reduce((sum, a) => sum + (Number(a.extraHours) || 0), 0)
    completedBase += rate * hours * done.length + rate * extraHours
  })

  const base = booking.basePrice || requestedBase
  const ratio = base > 0 ? completedBase / base : 0
  let platformFee = booking.platformFee || 0
  let taxes = booking.taxes || 0
  let commission = booking.userCommissionAmount || 0

  if (ratio === 0 && completedCount === 0) {
    platformFee = 0
    taxes = 0
    commission = 0
  } else if (ratio < 1) {
    taxes = Math.round(taxes * ratio)
    commission = Math.round(commission * ratio)
  }

  return Math.max(0, Math.round(completedBase + platformFee + taxes + commission))
}
