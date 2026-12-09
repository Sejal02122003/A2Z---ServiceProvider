import { LabourCategoryGroup } from '../models/LabourCategoryGroup.js'
import { LabourCategory } from '../models/LabourCategory.js'
import { LabourSubcategory } from '../models/LabourSubcategory.js'
import { LabourService } from '../models/LabourService.js'
import { LABOUR_GROUP_KIND } from '../models/LabourCategoryGroup.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { slugify } from '../utils/slugify.js'
import { normalizeStoredMediaUrl } from '../utils/mediaUrl.js'

function normalizeImageUrl(value) {
  if (value == null) return undefined
  const normalized = normalizeStoredMediaUrl(value)
  if (normalized === null) return null
  return normalized
}

function toNonNegativeNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

function normalizeOptionalDurationMins(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

function resolveIsolatedChargeFields({
  chargeType = 'PER_HOUR',
  unitName = '',
  pricePerUnit = 0,
  basePrice = 0,
  hourlyPrice = 0,
  minHours = 0,
  maxHours = 0,
} = {}) {
  const validType = ['PER_HOUR', 'UNIT_WISE', 'NONE'].includes(chargeType) ? chargeType : 'PER_HOUR'
  if (validType === 'UNIT_WISE') {
    return {
      chargeType: 'UNIT_WISE',
      unitName: String(unitName || '').trim(),
      pricePerUnit: toNonNegativeNumber(pricePerUnit),
      basePrice: 0,
      hourlyPrice: 0,
      minHours: 0,
      maxHours: 0,
    }
  }
  if (validType === 'NONE') {
    return {
      chargeType: 'NONE',
      unitName: '',
      pricePerUnit: 0,
      basePrice: toNonNegativeNumber(basePrice),
      hourlyPrice: 0,
      minHours: 0,
      maxHours: 0,
    }
  }
  return {
    chargeType: 'PER_HOUR',
    unitName: '',
    pricePerUnit: 0,
    basePrice: 0,
    hourlyPrice: toNonNegativeNumber(hourlyPrice),
    minHours: toNonNegativeNumber(minHours),
    maxHours: toNonNegativeNumber(maxHours),
  }
}

function normalizeSubServicesList(subServices, includeId = false) {
  if (!Array.isArray(subServices)) return []
  return subServices
    .filter((ss) => ss && typeof ss.name === 'string' && ss.name.trim())
    .map((ss) => ({
      ...(includeId && ss._id ? { _id: ss._id } : {}),
      name: ss.name.trim(),
      description: String(ss.description || '').trim(),
      price: Number(ss.price || 0),
      originalPrice: Number(ss.originalPrice || ss.price || 0),
      estimatedDurationMins: normalizeOptionalDurationMins(ss.estimatedDurationMins),
      iconUrl: String(ss.iconUrl || '').trim(),
      isActive: ss.isActive !== false,
      sortOrder: Number(ss.sortOrder || 0),
    }))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
}

export const listAllCategories = asyncHandler(async (_req, res) => {
  const cats = await LabourCategory.find().sort({ sortOrder: 1, name: 1 }).lean()
  const subcats = await LabourSubcategory.find().sort({ sortOrder: 1, name: 1 }).lean()
  const services = await LabourService.find().sort({ sortOrder: 1, name: 1 }).lean()

  const servicesBySubcat = new Map()
  for (const s of services) {
    if (Array.isArray(s.subServices)) {
      s.subServices.sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))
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
    subcatsByCat.get(k).push(sc)
  }

  return sendSuccess(res, {
    data: {
      categories: cats.map((c) => ({
        ...c,
        subcategories: subcatsByCat.get(String(c._id)) ?? [],
      })),
    },
  })
})

export const createGroup = asyncHandler(async (req, res) => {
  const {
    name,
    slug: rawSlug,
    description = '',
    helperText = '',
    kind = LABOUR_GROUP_KIND.TRADE,
    sortOrder = 99,
    imageUrl,
  } = req.body
  const slug = rawSlug ? slugify(rawSlug) : slugify(name)
  const exists = await LabourCategoryGroup.findOne({ slug })
  if (exists) {
    return sendError(res, { message: 'Group slug already exists', statusCode: HTTP_STATUS.CONFLICT, code: 'DUPLICATE' })
  }
  let image = ''
  if (imageUrl != null) {
    const normalized = normalizeImageUrl(imageUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'imageUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    image = normalized
  }
  const g = await LabourCategoryGroup.create({
    name: name.trim(),
    slug,
    description,
    helperText,
    kind,
    sortOrder,
    imageUrl: image,
    isActive: true,
  })
  return sendSuccess(res, { message: 'Group created', statusCode: HTTP_STATUS.CREATED, data: { group: g } })
})

export const patchGroup = asyncHandler(async (req, res) => {
  const g = await LabourCategoryGroup.findById(req.params.id)
  if (!g) {
    return sendError(res, { message: 'Group not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const { name, description, helperText, kind, sortOrder, isActive, imageUrl } = req.body
  if (name != null) g.name = String(name).trim()
  if (description != null) g.description = String(description)
  if (helperText != null) g.helperText = String(helperText)
  if (kind != null) g.kind = kind
  if (sortOrder != null) g.sortOrder = Number(sortOrder)
  if (isActive != null) g.isActive = Boolean(isActive)
  if (imageUrl !== undefined) {
    const normalized = normalizeImageUrl(imageUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'imageUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    g.imageUrl = normalized
  }
  await g.save()
  return sendSuccess(res, { message: 'Group updated', data: { group: g } })
})

export const createCategory = asyncHandler(async (req, res) => {
  const { name, subtitle = '', sortOrder = 0, imageUrl, gstPercentage = 0, isGstActive = true } = req.body
  const base = slugify(name)
  let slug = `${base}-${sortOrder}`
  let n = 0
  while (await LabourCategory.findOne({ slug })) {
    n += 1
    slug = `${base}-${sortOrder}-${n}`
  }
  let image = ''
  if (imageUrl != null) {
    const normalized = normalizeImageUrl(imageUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'imageUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    image = normalized
  }

  const c = await LabourCategory.create({
    name: name.trim(),
    slug,
    subtitle,
    imageUrl: image,
    sortOrder,
    isActive: true,
    gstPercentage: Number(gstPercentage) || 0,
    isGstActive: isGstActive !== false,
  })
  return sendSuccess(res, { message: 'Category created', statusCode: HTTP_STATUS.CREATED, data: { category: c } })
})

export const getCategory = asyncHandler(async (req, res) => {
  const c = await LabourCategory.findById(req.params.id)
  if (!c) {
    return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  return sendSuccess(res, { data: { category: c } })
})

export const patchCategory = asyncHandler(async (req, res) => {
  const c = await LabourCategory.findById(req.params.id)
  if (!c) {
    return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const { name, subtitle, sortOrder, isActive, imageUrl, gstPercentage, isGstActive } = req.body
  if (name != null) c.name = String(name).trim()
  if (subtitle != null) c.subtitle = String(subtitle)
  if (sortOrder != null) c.sortOrder = Number(sortOrder)
  if (isActive != null) c.isActive = Boolean(isActive)
  if (gstPercentage !== undefined) c.gstPercentage = Math.max(0, Math.min(100, Number(gstPercentage) || 0))
  if (isGstActive !== undefined) c.isGstActive = Boolean(isGstActive)
  if (imageUrl !== undefined) {
    const normalized = normalizeImageUrl(imageUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'imageUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    c.imageUrl = normalized
  }
  await c.save()
  return sendSuccess(res, { message: 'Category updated', data: { category: c } })
})

export const putCategory = asyncHandler(async (req, res) => {
  const c = await LabourCategory.findById(req.params.id)
  if (!c) {
    return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const { name, subtitle, sortOrder, isActive, imageUrl, gstPercentage, isGstActive } = req.body
  if (name != null) c.name = String(name).trim()
  if (subtitle != null) c.subtitle = String(subtitle)
  if (sortOrder != null) c.sortOrder = Number(sortOrder)
  if (isActive != null) c.isActive = Boolean(isActive)
  if (gstPercentage !== undefined) c.gstPercentage = Math.max(0, Math.min(100, Number(gstPercentage) || 0))
  if (isGstActive !== undefined) c.isGstActive = Boolean(isGstActive)
  if (imageUrl !== undefined) {
    const normalized = normalizeImageUrl(imageUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'imageUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    c.imageUrl = normalized
  }
  await c.save()
  return sendSuccess(res, { message: 'Category replaced/updated', data: { category: c } })
})

export const createSubcategory = asyncHandler(async (req, res) => {
  const { categoryId, name, description = '', sortOrder = 0, iconUrl } = req.body
  const cat = await LabourCategory.findById(categoryId)
  if (!cat) {
    return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const exists = await LabourSubcategory.findOne({ categoryId: cat._id, name: name.trim() })
  if (exists) {
    return sendError(res, { message: 'Subcategory name already exists in this category', statusCode: HTTP_STATUS.CONFLICT, code: 'DUPLICATE' })
  }
  let image = ''
  if (iconUrl != null) {
    const normalized = normalizeImageUrl(iconUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'iconUrl must be empty or a valid https:// URL (upload via /uploads/media first)',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    image = normalized
  }
  const sc = await LabourSubcategory.create({
    categoryId: cat._id,
    name: name.trim(),
    description,
    sortOrder: Number(sortOrder) || 0,
    iconUrl: image,
    isActive: true,
  })
  return sendSuccess(res, { message: 'Subcategory created', statusCode: HTTP_STATUS.CREATED, data: { subcategory: sc } })
})

export const getSubcategory = asyncHandler(async (req, res) => {
  const sc = await LabourSubcategory.findById(req.params.id)
  if (!sc) {
    return sendError(res, { message: 'Subcategory not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const cat = await LabourCategory.findById(sc.categoryId)
  return sendSuccess(res, {
    data: {
      subcategory: {
        ...sc.toJSON(),
        categoryName: cat?.name || 'Unknown',
      },
    },
  })
})

export const patchSubcategory = asyncHandler(async (req, res) => {
  const sc = await LabourSubcategory.findById(req.params.id)
  if (!sc) {
    return sendError(res, { message: 'Subcategory not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const { name, categoryId, description, sortOrder, isActive, iconUrl } = req.body

  let targetCategory = null
  if (categoryId && String(categoryId) !== String(sc.categoryId)) {
    targetCategory = await LabourCategory.findById(categoryId)
    if (!targetCategory) {
      return sendError(res, {
        message: 'Selected category does not exist',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'INVALID_CATEGORY',
      })
    }
  }

  const targetCategoryId = targetCategory ? targetCategory._id : sc.categoryId
  const targetName = name != null ? String(name).trim() : sc.name

  // Check duplicate name within target category if name or category changed
  if (name != null || targetCategory) {
    const duplicate = await LabourSubcategory.findOne({
      categoryId: targetCategoryId,
      name: { $regex: new RegExp(`^${targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      _id: { $ne: sc._id },
    })
    if (duplicate) {
      return sendError(res, {
        message: 'A subcategory with this name already exists in the selected category',
        statusCode: HTTP_STATUS.CONFLICT,
        code: 'DUPLICATE',
      })
    }
  }

  if (targetCategory) sc.categoryId = targetCategory._id
  if (name != null) sc.name = targetName
  if (description != null) sc.description = String(description)
  if (sortOrder != null) sc.sortOrder = Number(sortOrder) || 0
  if (isActive != null) sc.isActive = Boolean(isActive)
  if (iconUrl !== undefined) {
    const normalized = normalizeImageUrl(iconUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'iconUrl must be empty or a valid https:// URL',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    sc.iconUrl = normalized
  }
  await sc.save()
  return sendSuccess(res, { message: 'Subcategory updated', data: { subcategory: sc } })
})

export const createService = asyncHandler(async (req, res) => {
  const {
    subcategoryId,
    name,
    description = '',
    basePrice = 0,
    estimatedDurationMins = null,
    iconUrl,
    hourlyPrice = 0,
    minHours = 0,
    maxHours = 0,
    discountType = 'PERCENTAGE',
    discountValue = 0,
    offerBadge = '',
    offerDescription = '',
    isAllZones = true,
    zones = [],
    isActive,
    sortOrder = 0,
    chargeType = 'PER_HOUR',
    unitName = '',
    pricePerUnit = 0,
    subServices = [],
    inclusions = [],
    exclusions = [],
  } = req.body
  const subcat = await LabourSubcategory.findById(subcategoryId)
  if (!subcat) {
    return sendError(res, { message: 'Subcategory not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const exists = await LabourService.findOne({ subcategoryId: subcat._id, name: name.trim() })
  if (exists) {
    return sendError(res, { message: 'Service name already exists in this subcategory', statusCode: HTTP_STATUS.CONFLICT, code: 'DUPLICATE' })
  }
  let image = ''
  if (iconUrl != null) {
    const normalized = normalizeImageUrl(iconUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'iconUrl must be empty or a valid https:// URL',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    image = normalized
  }
  const normalizedSubServices = normalizeSubServicesList(subServices, false)

  const normalizedInclusions = Array.isArray(inclusions)
    ? inclusions.map(i => String(i).trim()).filter(Boolean)
    : typeof inclusions === 'string'
      ? inclusions.split(/[\n,]/).map(i => i.trim()).filter(Boolean)
      : []

  const normalizedExclusions = Array.isArray(exclusions)
    ? exclusions.map(e => String(e).trim()).filter(Boolean)
    : typeof exclusions === 'string'
      ? exclusions.split(/[\n,]/).map(e => e.trim()).filter(Boolean)
      : []

  const isolatedCharge = resolveIsolatedChargeFields({
    chargeType,
    unitName,
    pricePerUnit,
    basePrice,
    hourlyPrice,
    minHours,
    maxHours,
  })

  const s = await LabourService.create({
    subcategoryId: subcat._id,
    name: name.trim(),
    description,
    estimatedDurationMins: normalizeOptionalDurationMins(estimatedDurationMins),
    iconUrl: image,
    ...isolatedCharge,
    discountType,
    discountValue: toNonNegativeNumber(discountValue),
    offerBadge: String(offerBadge || '').trim(),
    offerDescription: String(offerDescription || '').trim(),
    isAllZones: Boolean(isAllZones),
    zones: Array.isArray(zones) ? zones : [],
    subServices: normalizedSubServices,
    inclusions: normalizedInclusions,
    exclusions: normalizedExclusions,
    sortOrder: Number(sortOrder) || 0,
    isActive: isActive !== undefined ? Boolean(isActive) : true,
  })
  return sendSuccess(res, { message: 'Service created', statusCode: HTTP_STATUS.CREATED, data: { service: s } })
})

export const getService = asyncHandler(async (req, res) => {
  const s = await LabourService.findById(req.params.id)
  if (!s) {
    return sendError(res, { message: 'Service not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const subcat = await LabourSubcategory.findById(s.subcategoryId)
  return sendSuccess(res, {
    data: {
      service: {
        ...s.toJSON(),
        subcategoryName: subcat?.name || 'Unknown',
      },
    },
  })
})

export const patchService = asyncHandler(async (req, res) => {
  const s = await LabourService.findById(req.params.id)
  if (!s) {
    return sendError(res, { message: 'Service not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  const { name, subcategoryId, description, basePrice, estimatedDurationMins, isActive, sortOrder, iconUrl, hourlyPrice, minHours, maxHours, discountType, discountValue, offerBadge, offerDescription, isAllZones, zones, chargeType, unitName, pricePerUnit, subServices } = req.body

  let targetSubcategory = null
  if (subcategoryId && String(subcategoryId) !== String(s.subcategoryId)) {
    targetSubcategory = await LabourSubcategory.findById(subcategoryId)
    if (!targetSubcategory) {
      return sendError(res, {
        message: 'Selected sub-category does not exist',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'INVALID_SUBCATEGORY',
      })
    }
  }

  const targetSubcategoryId = targetSubcategory ? targetSubcategory._id : s.subcategoryId
  const targetName = name != null ? String(name).trim() : s.name

  // Check duplicate name within target subcategory if name or subcategory changed
  if (name != null || targetSubcategory) {
    const duplicate = await LabourService.findOne({
      subcategoryId: targetSubcategoryId,
      name: { $regex: new RegExp(`^${targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      _id: { $ne: s._id },
    })
    if (duplicate) {
      return sendError(res, {
        message: 'A service with this name already exists in the selected sub-category',
        statusCode: HTTP_STATUS.CONFLICT,
        code: 'DUPLICATE',
      })
    }
  }

  if (targetSubcategory) s.subcategoryId = targetSubcategory._id
  if (name != null) s.name = targetName
  if (description != null) s.description = String(description)
  if (estimatedDurationMins !== undefined) s.estimatedDurationMins = normalizeOptionalDurationMins(estimatedDurationMins)
  if (sortOrder != null) s.sortOrder = Number(sortOrder) || 0
  if (isActive != null) s.isActive = Boolean(isActive)
  const hasChargeUpdate =
    chargeType !== undefined ||
    unitName !== undefined ||
    pricePerUnit !== undefined ||
    basePrice !== undefined ||
    hourlyPrice !== undefined ||
    minHours !== undefined ||
    maxHours !== undefined
  if (hasChargeUpdate) {
    const nextChargeType =
      chargeType != null && ['PER_HOUR', 'UNIT_WISE', 'NONE'].includes(chargeType)
        ? chargeType
        : (s.chargeType || 'PER_HOUR')
    const isolated = resolveIsolatedChargeFields({
      chargeType: nextChargeType,
      unitName: unitName !== undefined ? unitName : s.unitName,
      pricePerUnit: pricePerUnit !== undefined ? pricePerUnit : s.pricePerUnit,
      basePrice: basePrice !== undefined ? basePrice : s.basePrice,
      hourlyPrice: hourlyPrice !== undefined ? hourlyPrice : s.hourlyPrice,
      minHours: minHours !== undefined ? minHours : s.minHours,
      maxHours: maxHours !== undefined ? maxHours : s.maxHours,
    })
    Object.assign(s, isolated)
  }
  if (discountType != null) s.discountType = discountType
  if (discountValue != null) s.discountValue = toNonNegativeNumber(discountValue)
  if (offerBadge !== undefined) s.offerBadge = String(offerBadge || '').trim()
  if (offerDescription !== undefined) s.offerDescription = String(offerDescription || '').trim()
  if (isAllZones != null) s.isAllZones = Boolean(isAllZones)
  if (zones != null && Array.isArray(zones)) s.zones = zones
  if (subServices !== undefined) {
    s.subServices = normalizeSubServicesList(subServices, true)
  }
  if (iconUrl !== undefined) {
    const normalized = normalizeImageUrl(iconUrl)
    if (normalized === null) {
      return sendError(res, {
        message: 'iconUrl must be empty or a valid https:// URL',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: 'VALIDATION',
      })
    }
    s.iconUrl = normalized
  }
  if (req.body.inclusions !== undefined) {
    s.inclusions = Array.isArray(req.body.inclusions)
      ? req.body.inclusions.map(i => String(i).trim()).filter(Boolean)
      : typeof req.body.inclusions === 'string'
        ? req.body.inclusions.split(/[\n,]/).map(i => i.trim()).filter(Boolean)
        : []
  }
  if (req.body.exclusions !== undefined) {
    s.exclusions = Array.isArray(req.body.exclusions)
      ? req.body.exclusions.map(e => String(e).trim()).filter(Boolean)
      : typeof req.body.exclusions === 'string'
        ? req.body.exclusions.split(/[\n,]/).map(e => e.trim()).filter(Boolean)
        : []
  }
  await s.save()
  return sendSuccess(res, { message: 'Service updated', data: { service: s } })
})

export const deleteCategory = asyncHandler(async (req, res) => {
  const c = await LabourCategory.findByIdAndDelete(req.params.id)
  if (!c) {
    return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  return sendSuccess(res, { message: 'Category deleted successfully' })
})

export const deleteSubcategory = asyncHandler(async (req, res) => {
  const sc = await LabourSubcategory.findByIdAndDelete(req.params.id)
  if (!sc) {
    return sendError(res, { message: 'Subcategory not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  return sendSuccess(res, { message: 'Subcategory deleted successfully' })
})

export const deleteService = asyncHandler(async (req, res) => {
  const s = await LabourService.findByIdAndDelete(req.params.id)
  if (!s) {
    return sendError(res, { message: 'Service not found', statusCode: HTTP_STATUS.NOT_FOUND, code: 'NOT_FOUND' })
  }
  return sendSuccess(res, { message: 'Service deleted successfully' })
})

export const searchServices = asyncHandler(async (req, res) => {
  const { q = '', page = 1, limit = 10 } = req.query
  const query = {
    name: { $regex: q, $options: 'i' }
  }
  const skip = (Number(page) - 1) * Number(limit)
  
  const services = await LabourService.find(query)
    .populate('subcategoryId', 'name categoryId')
    .sort({ name: 1 })
    .skip(skip)
    .limit(Number(limit))
    .lean()

  const total = await LabourService.countDocuments(query)

  return sendSuccess(res, {
    data: {
      services,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        pages: Math.ceil(total / Number(limit))
      }
    }
  })
})

export const updateCategoryGst = asyncHandler(async (req, res) => {
  const { id } = req.params
  const { gstPercentage, isGstActive } = req.body

  const category = await LabourCategory.findById(id)
  if (!category) return sendError(res, { message: 'Category not found', statusCode: HTTP_STATUS.NOT_FOUND })

  category.gstPercentage = Number(gstPercentage)
  category.isGstActive = Boolean(isGstActive)
  await category.save()

  sendSuccess(res, {
    message: 'Category GST updated successfully',
    data: { category }
  })
})
