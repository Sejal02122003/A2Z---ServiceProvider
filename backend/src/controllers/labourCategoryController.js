import { LabourCategoryGroup, LABOUR_GROUP_KIND } from '../models/LabourCategoryGroup.js'
import { LabourCategory } from '../models/LabourCategory.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { sendSuccess } from '../utils/apiResponse.js'

/** GET /labour-categories/grouped — active catalogue for worker UI & admin */
export const listGrouped = asyncHandler(async (req, res) => {
  const { lat, lng, city, address } = req.query
  let userZoneId = null
  console.log('listGrouped hit! query:', req.query);

  const Zone = (await import('../models/Zone.js')).Zone

  if (city) {
    const zone = await Zone.findOne({
      isActive: true,
      city: { $regex: new RegExp(`^${city}$`, 'i') }
    }).lean()
    if (zone) {
      userZoneId = String(zone._id)
    }
  }
  
  if (!userZoneId && address) {
    // Fallback: Check if address contains the zone's city name
    const activeZones = await Zone.find({ isActive: true }).lean()
    const matchedZone = activeZones.find(z => address.toLowerCase().includes(z.city.toLowerCase()))
    if (matchedZone) {
      userZoneId = String(matchedZone._id)
    }
  }

  const categories = await LabourCategory.find({ isActive: true })
    .sort({ sortOrder: 1, name: 1 })
    .lean()

  const subcats = await import('../models/LabourSubcategory.js').then(m => m.LabourSubcategory.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean())
  
  const serviceFilter = { isActive: true }
  if (userZoneId) {
    serviceFilter.$or = [
      { isAllZones: true },
      { "zones.zone": userZoneId },
      { isAllZones: { $ne: false } },
      { zones: { $size: 0 } },
      { zones: { $exists: false } },
      { basePrice: { $gt: 0 } },
      { hourlyPrice: { $gt: 0 } },
      { pricePerUnit: { $gt: 0 } },
    ]
  }
  
  const rawServices = await import('../models/LabourService.js').then(m => m.LabourService.find(serviceFilter).sort({ sortOrder: 1, name: 1 }).lean())
  const [{ SystemSetting }, { WalletSetting }, { resolveFirstUserOfferPopupConfig }, { getSpecialOfferEligibilityForUser, applySpecialOfferEligibilityToServices }] = await Promise.all([
    import('../models/SystemSetting.js'),
    import('../models/WalletSetting.js'),
    import('../utils/chargeCalculator.js'),
    import('../services/specialOfferService.js'),
  ])
  const [masterSettings, walletSettings] = await Promise.all([
    SystemSetting.findOne({ configKey: 'master_config' }).lean(),
    WalletSetting.findOne({ configKey: 'master_wallet_config' }).select('enabled welcomeBonusEnabled welcomeBonusAmount').lean(),
  ])
  const specialOfferEligibility = await getSpecialOfferEligibilityForUser(req.user?._id, masterSettings)
  const firstUserOfferPopup = resolveFirstUserOfferPopupConfig(masterSettings)
  const welcomeBonus = {
    enabled: walletSettings?.enabled !== false && walletSettings?.welcomeBonusEnabled !== false,
    amount: Number(walletSettings?.welcomeBonusAmount ?? 1000),
  }
  const services = applySpecialOfferEligibilityToServices(rawServices, specialOfferEligibility)

  const servicesBySubcat = new Map()
  for (const s of services) {
    if (Array.isArray(s.subServices)) {
      s.subServices.sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
    }
    if (userZoneId && s.zones && s.zones.length > 0) {
      const zonePricing = s.zones.find(z => String(z.zone) === userZoneId)
      if (zonePricing && typeof zonePricing.price === 'number' && Number(zonePricing.price) > 0) {
        const zp = Number(zonePricing.price)
        if (s.chargeType === 'UNIT_WISE') {
          s.pricePerUnit = zp
        } else if (s.chargeType === 'NONE') {
          s.basePrice = zp
        } else {
          s.hourlyPrice = zp
        }
      }
    }

    const k = String(s.subcategoryId)
    if (!servicesBySubcat.has(k)) servicesBySubcat.set(k, [])
    servicesBySubcat.get(k).push(s)
  }
  
  const subcatsByCat = new Map()
  for (const sc of subcats) {
    sc.services = servicesBySubcat.get(String(sc._id)) ?? []
    const k = String(sc.categoryId)
    if (!subcatsByCat.has(k)) subcatsByCat.set(k, [])
    subcatsByCat.get(k).push({
      _id: sc._id,
      name: sc.name,
      slug: sc.slug || sc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      subtitle: sc.description || '',
      imageUrl: sc.iconUrl || '',
      sortOrder: sc.sortOrder || 0,
      services: sc.services
    })
  }

  const data = {
    groups: categories.map((c) => ({
      _id: c._id,
      name: c.name,
      slug: c.slug,
      description: c.subtitle || '',
      helperText: '',
      kind: LABOUR_GROUP_KIND.TRADE, // Mock as trade so frontend picks it up
      sortOrder: c.sortOrder,
      imageUrl: c.imageUrl || '',
      gstPercentage: c.gstPercentage || 0,
      isGstActive: c.isGstActive !== false,
      categories: subcatsByCat.get(String(c._id)) ?? [],
    })),
    meta: {
      profileKind: LABOUR_GROUP_KIND.PROFILE,
      tradeKind: LABOUR_GROUP_KIND.TRADE,
      specialOffer: specialOfferEligibility,
      firstUserOfferPopup,
      welcomeBonus,
    },
  }

  return sendSuccess(res, { data })
})
