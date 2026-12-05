import { LabourService } from '../models/LabourService.js'
import { LabourSubcategory } from '../models/LabourSubcategory.js'

/**
 * Which of a provider's chosen services need a practical trial.
 *
 * A service needs a trial unless the admin has switched it off (requiresTrial === false).
 * If the provider's selection cannot be resolved to any service, the trial stays required.
 */
export async function getProviderTrialRequirement(user) {
  const profile = user?.labourProfile || {}
  const idOf = (v) => String(v?._id || v)

  const serviceIds = (profile.serviceIds || []).map(idOf)
  const subcategoryIds = (profile.subcategoryIds || []).map(idOf)
  const categoryIds = (profile.categoryIds || []).map(idOf)

  const fields = 'name requiresTrial subcategoryId'
  let services = []
  if (serviceIds.length > 0) {
    services = await LabourService.find({ _id: { $in: serviceIds } }).select(fields).lean()
  }

  if (services.length === 0) {
    let subIds = subcategoryIds
    if (subIds.length === 0 && categoryIds.length > 0) {
      const subs = await LabourSubcategory.find({ categoryId: { $in: categoryIds } }).select('_id').lean()
      subIds = subs.map(idOf)
    }
    if (subIds.length > 0) {
      services = await LabourService.find({ subcategoryId: { $in: subIds }, isActive: true }).select(fields).lean()
    }
  }

  if (services.length === 0) {
    return { required: true, services: [] }
  }

  const needing = services
    .filter((s) => s.requiresTrial !== false)
    .map((s) => ({ _id: String(s._id), name: s.name }))

  return { required: needing.length > 0, services: needing }
}

/** The welcome kit has been paid for, so the provider is already past the trial stage. */
export function isPastTrialStage(user) {
  const kit = user?.welcomeKit
  return Boolean(kit?.paidAt || (kit?.status && kit.status !== 'PENDING_PAYMENT'))
}

/**
 * A slot with no serviceIds is open to every service.
 * Otherwise it must cover at least one of the provider's trial services.
 */
export function slotMatchesServices(slot, trialServices) {
  const slotServiceIds = (slot.serviceIds || []).map(String)
  if (slotServiceIds.length === 0 || !trialServices || trialServices.length === 0) return true
  return trialServices.some((s) => slotServiceIds.includes(String(s._id)))
}
