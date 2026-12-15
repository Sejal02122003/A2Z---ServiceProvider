import { Booking } from '../models/Booking.js'
import { User } from '../models/User.js'
import { LabourService } from '../models/LabourService.js'
import { LabourSubcategory } from '../models/LabourSubcategory.js'
import { asyncHandler } from '../utils/asyncHandler.js'
import { HTTP_STATUS, sendError, sendSuccess } from '../utils/apiResponse.js'
import { KYC_STATUS } from '../constants/roles.js'
import { BROADCAST_TIMEOUT_MS } from '../services/broadcastService.js'
import { getLabourStats } from '../services/labourStatsService.js'
import { incrementActiveSubscriptionStats } from '../services/subscriptionStatsService.js'
import { findActiveDurationSubscription, findActiveTimedSubscription } from '../services/subscriptionAccess.js'
import { getBookingLabourShareRate, getBookingLabourPool } from '../utils/labourShare.js'
import { resolvePackageScope, providerOffersPackage } from '../utils/packageMatch.js'
import { ServicePackage } from '../models/ServicePackage.js'
import { getProviderDistanceKm } from '../utils/providerDistance.js'

function formatDurationHuman(mins) {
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

/**
 * Validate that labour can receive/accept bookings.
 * Chain: KYC approved → trial OR subscription active → within hours → available
 */
async function validateLabourBookingAccess(labour) {
  const { SystemSetting } = await import('../models/SystemSetting.js')

  // 1. Account status check
  const isSuspendedOrRejected =
    labour.identityStatus === 'SUSPENDED' || labour.identityStatus === 'REJECTED' || labour.vendorStatus === 'BLOCKED'

  if (isSuspendedOrRejected) {
    return {
      allowed: false,
      code: 'KYC_NOT_APPROVED',
      message: 'Account is suspended or rejected. Cannot receive bookings.',
    }
  }

  // A running timed slot gives access for exactly the admin's hours
  const timedSubscription = await findActiveTimedSubscription(labour._id)
  if (timedSubscription) {
    return { allowed: true, subscription: timedSubscription }
  }

  const settings = await SystemSetting.findOne({ configKey: 'master_config' })
  const isSubEnabled = settings?.isUserSubscriptionEnabled ?? true
  const startHour = settings?.subscriptionStartHour ?? 8
  const endHour = settings?.subscriptionEndHour ?? 20

  // 2. Check free trial
  const trialEndsAt = labour.labourProfile?.trialEndsAt
  const now = new Date()
  const inTrial = trialEndsAt && new Date(trialEndsAt) > now

  // 3. If subscription feature is disabled — skip subscription check
  if (!isSubEnabled || inTrial) {
    return { allowed: true }
  }

  // 4. Check today's subscription
  const subscription = await findActiveDurationSubscription(labour._id)

  if (!subscription) {
    return {
      allowed: false,
      code: 'SUBSCRIPTION_REQUIRED',
      message: 'Daily subscription required to receive bookings.',
    }
  }

  // 5. Check operating window
  const currentHour = parseInt(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false })
  )
  if (currentHour < startHour || currentHour >= endHour) {
    return {
      allowed: false,
      code: 'OUTSIDE_OPERATING_HOURS',
      message: `Bookings are only available between ${startHour}:00 and ${endHour}:00.`,
    }
  }

  return { allowed: true, subscription }
}

export const acceptBroadcast = asyncHandler(async (req, res) => {
  const { bookingId } = req.params
  const labour = req.user

  // Subscription validation chain
  const accessCheck = await validateLabourBookingAccess(labour)
  if (!accessCheck.allowed) {
    return sendError(res, {
      message: accessCheck.message,
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: accessCheck.code,
    })
  }

  // Fetch booking first (can be CREATED, BROADCASTING or PARTIALLY_ACCEPTED for multi-service)
  let booking = await Booking.findOne({ _id: bookingId, status: { $in: ['CREATED', 'BROADCASTING', 'PARTIALLY_ACCEPTED'] } })

  if (!booking) {
    const currentBooking = await Booking.findById(bookingId)
    if (!currentBooking) {
      return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
    }

    // Check if this labourer already accepted this booking (e.g., status is ACCEPTED, EN_ROUTE, STARTED)
    const isAlreadyAcceptedByMe =
      currentBooking.acceptedLabourIds?.some((id) => String(id) === String(labour._id)) ||
      String(currentBooking.laborId) === String(labour._id) ||
      currentBooking.assignments?.some((a) => String(a.labourId) === String(labour._id))

    if (isAlreadyAcceptedByMe) {
      return sendSuccess(res, {
        message: 'You have already accepted this booking',
        data: { booking: currentBooking, bookingId: currentBooking._id },
        statusCode: HTTP_STATUS.OK,
      })
    }

    if (currentBooking.status === 'ACCEPTED' || ['EN_ROUTE', 'STARTED', 'COMPLETED'].includes(currentBooking.status)) {
      return sendError(res, { message: 'Booking was already accepted by another service provider', statusCode: HTTP_STATUS.CONFLICT })
    }
    if (currentBooking.status === 'CANCELLED') {
      return sendError(res, { message: 'Booking was cancelled by the customer', statusCode: HTTP_STATUS.BAD_REQUEST })
    }
    return sendError(res, {
      message: `Cannot accept booking. Current status is ${currentBooking.status}`,
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  // Block accepting a SCHEDULED booking that overlaps a job this labourer already holds.
  // Re-checked here (not just at broadcast time) to close the race where two overlapping
  // offers are broadcast before either is accepted.
  if (booking.type === 'SCHEDULED' && booking.scheduledAt) {
    const newStart = new Date(booking.scheduledAt).getTime()
    const newEnd = newStart + (Number(booking.totalDurationMins) || 60) * 60 * 1000
    const MAX_DURATION_MS = 72 * 60 * 60 * 1000 // covers multi_day bookings when scanning for candidates

    const myOverlappingBookings = await Booking.find({
      _id: { $ne: booking._id },
      type: 'SCHEDULED',
      status: { $in: ['ACCEPTED', 'ASSIGNED', 'PARTIALLY_ACCEPTED', 'EN_ROUTE', 'STARTED'] },
      scheduledAt: { $gte: new Date(newStart - MAX_DURATION_MS), $lt: new Date(newEnd) },
      $or: [
        { acceptedLabourId: labour._id },
        { laborId: labour._id },
        { acceptedLabourIds: labour._id },
      ],
    }).select('scheduledAt totalDurationMins').lean()

    const hasConflict = myOverlappingBookings.some((b) => {
      const existingStart = new Date(b.scheduledAt).getTime()
      const existingEnd = existingStart + (Number(b.totalDurationMins) || 60) * 60 * 1000
      return existingStart < newEnd && existingEnd > newStart
    })

    if (hasConflict) {
      return sendError(res, {
        message: 'You already have a scheduled booking that overlaps this time slot.',
        statusCode: HTTP_STATUS.CONFLICT,
        code: 'SCHEDULE_CONFLICT',
      })
    }
  }

  const isMultiServiceBooking = Boolean(
    booking.multiServiceBooking?.isMultiService &&
    Array.isArray(booking.multiServiceBooking?.items) &&
    booking.multiServiceBooking.items.length > 0
  )
  const isContractorBooking = Boolean(
    booking.contractorInfo?.services &&
    booking.contractorInfo.services.length > 0
  )

  // Dynamic Wallet Eligibility Check & Atomic Commission Reservation
  const { reserveBookingCommission } = await import('../services/walletEligibilityService.js')
  const reserveResult = await reserveBookingCommission({ providerId: labour._id, booking })
  if (!reserveResult.reserved) {
    return sendError(res, {
      message: reserveResult.message || 'Need to recharge first! Insufficient wallet balance to accept this booking.',
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: reserveResult.code || 'LOW_WALLET_BALANCE',
      data: reserveResult.data,
    })
  }

  // Check if labourer already accepted
  if (!isMultiServiceBooking && booking.acceptedLabourIds && booking.acceptedLabourIds.some(id => String(id) === String(labour._id))) {
    return sendSuccess(res, {
      message: 'You have already accepted this booking',
      data: { booking, bookingId: booking._id },
      statusCode: HTTP_STATUS.OK,
    })
  }

  // === Service Assignment Logic ===
  let assignedServiceId = booking.serviceId
  let assignedPricePerHour = 0
  let assignedServiceName = ''
  let assignedLabourShare = 0

  let chosenMultiItem = null
  let chosenMultiItems = []

  if (isMultiServiceBooking) {
    const openItems = booking.multiServiceBooking.items.filter(it => it.status === 'PENDING')
    if (openItems.length === 0) {
      return sendError(res, { message: 'All service slots for this booking are already filled', statusCode: HTTP_STATUS.CONFLICT })
    }

    const fullLabour = await User.findById(labour._id).lean()
    const labourServiceIds = (fullLabour?.labourProfile?.serviceIds || []).map(id => String(id))
    const labourSubcatIds = (fullLabour?.labourProfile?.subcategoryIds || []).map(id => String(id))

    // Match open items against provider skills
    const matchingOpen = openItems.filter(it =>
      labourServiceIds.length > 0
        ? labourServiceIds.includes(String(it.serviceId))
        : (it.subcategoryId && labourSubcatIds.includes(String(it.subcategoryId)))
    )

    if (matchingOpen.length === 0) {
      return sendError(res, {
        message: 'You cannot accept this booking because you do not offer any of the available services in it.',
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: 'SERVICE_NOT_OFFERED',
      })
    }

    const chosenItemId = req.body?.itemId ? String(req.body.itemId) : null
    const chosenServiceId = req.body?.serviceId ? String(req.body.serviceId) : null

    if (chosenItemId) {
      chosenMultiItem = matchingOpen.find(it => String(it._id) === chosenItemId)
      if (chosenMultiItem) chosenMultiItems = [chosenMultiItem]
    } else if (chosenServiceId) {
      chosenMultiItem = matchingOpen.find(it => String(it.serviceId) === chosenServiceId)
      if (chosenMultiItem) chosenMultiItems = [chosenMultiItem]
    } else if (matchingOpen.length > 0) {
      chosenMultiItems = matchingOpen
      chosenMultiItem = matchingOpen[0]
    }

    if (!chosenMultiItem && chosenMultiItems.length === 0) {
      return sendError(res, { message: 'Selected service item is not offered by you or is no longer available', statusCode: HTTP_STATUS.BAD_REQUEST })
    }

    assignedServiceId = chosenMultiItem.serviceId
    assignedPricePerHour = chosenMultiItem.unitPrice || 0
    assignedServiceName = chosenMultiItems.length === 1
      ? (chosenMultiItem.subServiceName ? `${chosenMultiItem.serviceName} (${chosenMultiItem.subServiceName})` : chosenMultiItem.serviceName)
      : `Multi-Service (${chosenMultiItems.length} services)`
    assignedLabourShare = chosenMultiItems.reduce((acc, it) => acc + Math.round((it.itemTotal || 0) * getBookingLabourShareRate(booking)), 0)
  } else if (isContractorBooking) {
    const currentAssignments = booking.assignments || []

    // Labour's registered service IDs
    const fullLabour = await User.findById(labour._id).lean()
    const labourServiceIds = (fullLabour?.labourProfile?.serviceIds || []).map(id => String(id))

    // The serviceId explicitly chosen by the labour from the popup (if multi-match)
    const chosenServiceId = req.body?.serviceId ? String(req.body.serviceId) : null

    // Build open slot map for contractor services
    const openServices = booking.contractorInfo.services.filter(s => {
      const filled = currentAssignments.filter(a => String(a.serviceId) === String(s.serviceId)).length
      return filled < (s.quantity || 1)
    })

    if (openServices.length === 0) {
      return sendError(res, { message: 'All service slots are already filled', statusCode: HTTP_STATUS.CONFLICT })
    }

    // Find matching open services for this labourer
    const matchingOpen = openServices.filter(s => labourServiceIds.includes(String(s.serviceId)))

    if (matchingOpen.length === 0) {
      return sendError(res, {
        message: 'You cannot accept this booking because you do not offer any of the requested contractor services.',
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: 'SERVICE_NOT_OFFERED',
      })
    }

    let chosenService = null
    if (chosenServiceId) {
      // Labourer explicitly chose a service
      chosenService = matchingOpen.find(s => String(s.serviceId) === chosenServiceId)
      if (!chosenService) {
        return sendError(res, { message: 'Chosen service is not offered by you or is already full', statusCode: HTTP_STATUS.BAD_REQUEST })
      }
    } else if (matchingOpen.length === 1) {
      // Only one matching service — auto-assign
      chosenService = matchingOpen[0]
    } else {
      // Multiple matching services and no explicit choice — require front-end to send serviceId
      return sendError(res, {
        message: 'Multiple matching services. Please choose a service to accept.',
        code: 'SERVICE_SELECTION_REQUIRED',
        data: { services: matchingOpen.map(s => ({ serviceId: s.serviceId, price: s.price })) },
        statusCode: 400
      })
    }

    assignedServiceId = chosenService.serviceId
    assignedPricePerHour = chosenService.price || 0

    // Fetch service name
    const svcDoc = await LabourService.findById(assignedServiceId).lean()
    assignedServiceName = svcDoc?.name || ''

    // Labour share = price × hours × (1 − booking's commission rate)
    const bookingHours = booking.duration || booking.hours || 1
    assignedLabourShare = Math.round(assignedPricePerHour * bookingHours * getBookingLabourShareRate(booking))
  } else {
    // Simple single-service or package booking: Strictly verify labourer offers this service
    const fullLabour = await User.findById(labour._id).lean()
    const labourServiceIds = (fullLabour?.labourProfile?.serviceIds || []).map(id => String(id))
    const labourSubcatIds = (fullLabour?.labourProfile?.subcategoryIds || []).map(id => String(id))
    const labourCatIds = (fullLabour?.labourProfile?.categoryIds || []).map(id => String(id))

    let allSubcatIds = [...labourSubcatIds]
    if (labourCatIds.length > 0) {
      const subsInCats = await LabourSubcategory.find({ categoryId: { $in: labourCatIds } }).select('_id').lean()
      subsInCats.forEach(s => allSubcatIds.push(String(s._id)))
    }
    allSubcatIds = [...new Set(allSubcatIds)]

    let offersService = false
    if (booking.packageBooking?.isPackage && Array.isArray(booking.packageBooking.inclusions)) {
      const pkgScope = await resolvePackageScope(booking)
      offersService = providerOffersPackage(
        { serviceIds: labourServiceIds, subcategoryIds: labourSubcatIds, categoryIds: labourCatIds },
        pkgScope,
        booking.packageBooking.inclusions,
      ) || Boolean(labourServiceIds.length === 0 && booking.subcategoryId && allSubcatIds.includes(String(booking.subcategoryId)))
    } else if (booking.serviceId) {
      offersService = labourServiceIds.length > 0
        ? labourServiceIds.includes(String(booking.serviceId))
        : (booking.subcategoryId && allSubcatIds.includes(String(booking.subcategoryId)))
    } else if (booking.subcategoryId) {
      offersService = allSubcatIds.includes(String(booking.subcategoryId))
    }

    if (!offersService) {
      return sendError(res, {
        message: 'You cannot accept this booking because this service is not in your selected services list.',
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: 'SERVICE_NOT_OFFERED',
      })
    }

    const bookingHours = booking.duration || booking.hours || 1
    assignedLabourShare = getBookingLabourPool(booking)
    assignedPricePerHour = booking.basePrice ? Math.round(booking.basePrice / bookingHours) : 0

    // Fetch and resolve service name for single service or package booking
    if (booking.serviceId) {
      const svcDoc = await LabourService.findById(booking.serviceId).select('name').lean()
      assignedServiceName = svcDoc?.name || booking.serviceName || ''
    } else if (booking.subcategoryId) {
      const subDoc = await LabourSubcategory.findById(booking.subcategoryId).select('name').lean()
      assignedServiceName = subDoc?.name || booking.serviceName || ''
    } else if (booking.packageBooking?.packageName) {
      assignedServiceName = booking.packageBooking.packageName
    } else {
      assignedServiceName = booking.serviceName || 'Service'
    }

    if (booking.subServiceName && assignedServiceName && !assignedServiceName.includes(booking.subServiceName)) {
      assignedServiceName = `${assignedServiceName} (${booking.subServiceName})`
    }
  }

  // Determine total expected assignments to decide if fully ACCEPTED
  const totalRequested = isMultiServiceBooking
    ? booking.multiServiceBooking.items.filter(it => it.status !== 'CANCELLED').length
    : (isContractorBooking
      ? booking.contractorInfo.services.reduce((acc, s) => acc + (s.quantity || 1), 0)
      : (booking.quantity || 1))

  const startOtp = Math.floor(1000 + Math.random() * 9000).toString()
  const completionOtp = Math.floor(1000 + Math.random() * 9000).toString()

  const newAssignments = []
  if (isMultiServiceBooking && chosenMultiItems.length > 0) {
    for (const itm of chosenMultiItems) {
      newAssignments.push({
        labourId: labour._id,
        serviceId: itm.serviceId,
        serviceName: itm.subServiceName ? `${itm.serviceName} (${itm.subServiceName})` : itm.serviceName,
        pricePerHour: itm.unitPrice || 0,
        labourShare: Math.round((itm.itemTotal || 0) * getBookingLabourShareRate(booking)),
        status: 'ACCEPTED',
        startOtp: itm.startOtp || startOtp,
        completionOtp: itm.completionOtp || completionOtp,
      })
    }
  } else {
    newAssignments.push({
      labourId: labour._id,
      serviceId: assignedServiceId,
      serviceName: assignedServiceName,
      pricePerHour: assignedPricePerHour,
      labourShare: assignedLabourShare,
      status: 'ACCEPTED',
      startOtp,
      completionOtp,
    })
  }

  const remainingPendingItems = isMultiServiceBooking
    ? booking.multiServiceBooking.items.filter(it =>
      it.status === 'PENDING' && !chosenMultiItems.some(ci => String(ci._id) === String(it._id))
    )
    : []

  const activeAssignmentCount = (booking.assignments || []).filter((a) => a.status !== 'CANCELLED').length
  const willBeFullyAccepted = isMultiServiceBooking
    ? (remainingPendingItems.length === 0)
    : (activeAssignmentCount + newAssignments.length >= totalRequested)

  const setFields = {
    acceptedLabourId: labour._id,
    laborId: labour._id,
  }
  if (willBeFullyAccepted) {
    setFields.status = 'ACCEPTED'
    setFields.reBroadcastReason = ''
    setFields.reBroadcastAt = null
  } else if (isMultiServiceBooking) {
    setFields.status = 'PARTIALLY_ACCEPTED'
  }

  let updatedBooking = null

  if (isMultiServiceBooking && chosenMultiItems.length > 0) {
    const targetItemIds = chosenMultiItems.map(it => it._id)
    const msQuery = {
      _id: bookingId,
      status: { $in: ['CREATED', 'BROADCASTING', 'PARTIALLY_ACCEPTED'] },
      'multiServiceBooking.items': {
        $elemMatch: { _id: { $in: targetItemIds }, status: 'PENDING' }
      }
    }
    const msUpdate = {
      $addToSet: {
        acceptedLabourIds: labour._id,
        ...(req.body?.requestMaterials === false ? { materialOptOutVendors: labour._id } : {}),
      },
      $push: { assignments: { $each: newAssignments } },
      $set: {
        ...setFields,
        'multiServiceBooking.items.$[elem].assignedLabourId': labour._id,
        'multiServiceBooking.items.$[elem].status': 'ACCEPTED',
      }
    }
    const msOptions = {
      new: true,
      arrayFilters: [{ 'elem._id': { $in: targetItemIds }, 'elem.status': 'PENDING' }]
    }
    updatedBooking = await Booking.findOneAndUpdate(msQuery, msUpdate, msOptions)
  } else {
    const query = {
      _id: bookingId,
      status: { $in: ['CREATED', 'BROADCASTING', 'PARTIALLY_ACCEPTED'] },
      acceptedLabourIds: { $ne: labour._id },
      $expr: {
        $lt: [
          { $size: { $ifNull: ['$acceptedLabourIds', []] } },
          totalRequested,
        ],
      },
    }
    updatedBooking = await Booking.findOneAndUpdate(
      query,
      {
        $push: {
          acceptedLabourIds: labour._id,
          assignments: newAssignments[0],
        },
        ...(req.body?.requestMaterials === false
          ? { $addToSet: { materialOptOutVendors: labour._id } }
          : {}),
        $set: setFields,
      },
      { new: true }
    )
  }

  if (!updatedBooking) {
    // Release commission reservation if concurrent accept race lost
    const { releaseBookingCommissionReservation } = await import('../services/walletEligibilityService.js')
    await releaseBookingCommissionReservation({ bookingId: booking._id, reason: 'CONCURRENT_ACCEPT_RACE_LOST' }).catch(() => { })

    if (booking.paymentMethod === 'CASH') {
      const { releaseCashBookingCharges } = await import('../services/labourWalletService.js')
      await releaseCashBookingCharges({ labourId: labour._id, bookingId: booking._id }).catch(() => { })
    }
    return sendError(res, {
      message: 'Booking was already accepted by another partner or slots are full',
      statusCode: HTTP_STATUS.CONFLICT,
      code: 'BOOKING_ALREADY_ACCEPTED',
    })
  }

  booking = updatedBooking

  // For multi-service bookings where some items remain PENDING, continue broadcasting for those items
  if (isMultiServiceBooking && !willBeFullyAccepted) {
    import('../services/broadcastService.js').then(({ startBroadcastCycle }) => {
      startBroadcastCycle(booking._id).catch(err => console.error('[PARTIALLY_ACCEPTED_BROADCAST_ERROR]', err))
    }).catch(() => { })
  }

  // Handle material request submission when service provider accepts a booking
  const { requestMaterials, requestedItems, materialRemarks } = req.body || {}
  if (requestMaterials !== false) {
    try {
      const { generateMaterialRequirementForBooking, resolveServiceIdsForBookingVendor } = await import('../services/materialRequirementService.js')
      let matReq = await generateMaterialRequirementForBooking(booking._id, labour._id)
      if (matReq) {
        let modified = false
        if (materialRemarks && String(materialRemarks).trim()) {
          matReq.requestRemarks = String(materialRemarks).trim()
          modified = true
        }
        if (Array.isArray(requestedItems) && requestedItems.length > 0) {
          matReq.status = 'REQUESTED'
          for (const sub of requestedItems) {
            const it = matReq.items.find((i) => String(i.productId) === String(sub.productId))
            if (it && sub.quantityRequested !== undefined) {
              it.quantityRequested = Math.max(1, Number(sub.quantityRequested) || it.quantityRequired || 1)
              modified = true
            }
          }
        }
        if (modified) await matReq.save()
      } else if (requestMaterials === true && Array.isArray(requestedItems) && requestedItems.length > 0) {
        const { MaterialRequest, generateRequestId } = await import('../models/MaterialRequest.js')
        const { Product } = await import('../models/Product.js')
        const pIds = requestedItems.map((i) => i.productId).filter(Boolean)
        const prods = await Product.find({ _id: { $in: pIds } }).lean()
        const pMap = new Map(prods.map((p) => [String(p._id), p]))
        const itemsList = requestedItems
          .filter((i) => pMap.has(String(i.productId)))
          .map((i) => {
            const prod = pMap.get(String(i.productId))
            const qty = Math.max(1, Number(i.quantityRequested) || 1)
            const stock = prod.currentStock ?? 0
            return {
              productId: prod._id,
              quantityRequired: qty,
              quantityRequested: qty,
              unit: prod.unit || 'Piece',
              isAdditional: true,
              itemStatus: stock <= 0 ? 'OUT_OF_STOCK' : stock < qty ? 'PARTIALLY_AVAILABLE' : 'AVAILABLE',
              shortageQuantity: Math.max(0, qty - Math.max(0, stock)),
            }
          })
        if (itemsList.length > 0) {
          const sIds = resolveServiceIdsForBookingVendor(booking, labour._id)
          await MaterialRequest.create({
            requestId: generateRequestId(),
            bookingId: booking._id,
            vendorId: labour._id,
            serviceId: booking.serviceId || sIds[0] || undefined,
            status: 'REQUESTED',
            items: itemsList,
            requestRemarks: String(materialRemarks || '').trim(),
          })
        }
      }
    } catch (err) {
      console.error('[MaterialRequirement Error on Broadcast Accept]', err)
    }
  }

  // Count the accepted booking on the provider's active subscription. This works whether or not
  // subscriptions are enforced / the provider is in a trial, so the admin counts stay accurate.
  await incrementActiveSubscriptionStats(labour._id, { bookingsReceived: 1, bookingOpportunitiesAccepted: 1 })

  // Increment lifetime broadcasts accepted
  await User.findByIdAndUpdate(labour._id, {
    $inc: { 'labourProfile.lifetimeBroadcastsAccepted': 1 }
  })

  // Trigger reliable booking confirmation notification to customer (Push + In-App Outbox)
  import('../services/bookingNotificationService.js')
    .then(({ sendBookingAcceptedNotification }) => {
      sendBookingAcceptedNotification({
        booking,
        partner: labour,
        assignment: newAssignments[0],
      }).catch((err) => console.error('[Notification Dispatch Error on Accept]', err))
    })
    .catch((err) => console.error('[Import Error bookingNotificationService]', err))

  // Dispatch reliable assignment confirmation notification to Service Provider (Push + In-App)
  import('../utils/pushNotificationHelper.js')
    .then(async ({ sendNotificationToUser }) => {
      const shortBookingId = String(booking._id).slice(-6).toUpperCase()
      const customerName = booking.userId?.fullName || 'Customer'
      const provTitle = `Job Assigned! 🛠️ - #${shortBookingId}`
      const provBody = `You are confirmed for booking #${shortBookingId} (${customerName}). Tap to view address & navigate.`

      try {
        const { InAppNotification } = await import('../models/InAppNotification.js')
        const inAppRecord = await InAppNotification.create({
          userId: labour._id,
          title: provTitle,
          body: provBody,
          type: 'BOOKING_STATUS',
          bookingId: booking._id,
          deliveryStatus: 'SENT',
          metadata: {
            bookingId: booking._id,
            status: booking.status,
            link: '/serviceprovider',
            startOtp: newAssignments[0]?.startOtp || booking.startOtp,
          },
        })
        const { emitToUser } = await import('../socket.js')
        emitToUser(labour._id, 'NEW_IN_APP_NOTIFICATION', inAppRecord)
      } catch (inAppErr) {
        console.warn('[PROVIDER_ACCEPT_INAPP_ERROR]', inAppErr?.message)
      }

      sendNotificationToUser(labour._id, {
        title: provTitle,
        body: provBody,
        link: '/serviceprovider',
        data: {
          type: 'JOB_ASSIGNED',
          bookingId: String(booking._id),
          status: String(booking.status),
          link: '/serviceprovider',
        },
      }).catch((pushErr) => console.warn('[PROVIDER_ACCEPT_PUSH_ERROR]', pushErr?.message))
    })
    .catch((err) => console.error('[Import Error pushNotificationHelper for provider accept]', err))

  // Notify customer and expire broadcast for other partners if fully accepted
  import('../socket.js')
    .then(async ({ emitToUser, getIo }) => {
      const stats = await getLabourStats(labour._id)
      const partnerRating = stats.rating || labour.labourProfile?.rating || 4.8
      const partnerTotalReviews = stats.totalReviews || 0
      const partnerCompletedBookings = stats.completedBookingsCount || 0

      // Immediate direct socket emit to customer so UI reacts instantly
      emitToUser(booking.userId, 'BOOKING_ACCEPTED', {
        bookingId: booking._id,
        status: booking.status,
        laborId: labour._id,
        partner: {
          id: labour._id,
          name: labour.fullName,
          phone: labour.phone,
          profileImageUrl: labour.profileImageUrl,
          rating: partnerRating,
          totalReviews: partnerTotalReviews,
          completedBookingsCount: partnerCompletedBookings,
          experienceYears: labour.labourProfile?.experienceYears,
          serviceName: assignedServiceName || 'Service',
        },
        partnerName: labour.fullName,
        partnerPhone: labour.phone,
        partnerAvatar: labour.profileImageUrl,
        partnerRating,
        partnerTotalReviews,
        partnerCompletedBookings,
        partnerExperience: labour.labourProfile?.experienceYears,
        serviceName: assignedServiceName || 'Service',
        startOtp: newAssignments[0]?.startOtp,
        completionOtp: newAssignments[0]?.completionOtp,
      })

      emitToUser(booking.userId, 'BOOKING_STATUS_UPDATE', {
        bookingId: booking._id,
        status: booking.status,
      })

      if (booking.status === 'ACCEPTED') {
        const io = getIo()
        if (io) {
          io.emit('BOOKING_EXPIRED', { bookingId: booking._id, winnerId: labour._id })
        }
      }
    })
    .catch((err) => console.error('Failed to notify sockets:', err))

  // Notify Admin Panel via Push Notification & Socket
  import('../utils/pushNotificationHelper.js')
    .then(({ sendNotificationToAdmins }) => {
      const shortId = String(booking._id).slice(-6).toUpperCase()
      sendNotificationToAdmins({
        title: `✅ Booking #${shortId} Accepted!`,
        body: `${labour.fullName || 'Service Provider'} accepted booking #${shortId} (${assignedServiceName || 'Service'}) for ₹${booking.totalAmount}.`,
        link: '/admin/bookings',
        data: {
          type: 'BOOKING_ACCEPTED_ADMIN',
          bookingId: String(booking._id),
          providerId: String(labour._id),
          providerName: String(labour.fullName || ''),
          serviceName: String(assignedServiceName || 'Service'),
          amount: String(booking.totalAmount),
          link: '/admin/bookings',
        }
      }).then(res => {
        console.log(`[FLOW: 2_PROVIDER_ACCEPT_BOOKING] Admin push sent for #${shortId}: success=${res?.success}, count=${res?.successCount}`)
      }).catch(err => console.warn('[Admin Accept Push Error]', err?.message))
    })
    .catch(() => { })

  import('../socket.js')
    .then(({ emitToAdmins }) => {
      const shortId = String(booking._id).slice(-6).toUpperCase()
      emitToAdmins('BOOKING_ACCEPTED_ADMIN', {
        bookingId: booking._id,
        shortBookingId: shortId,
        status: booking.status,
        provider: {
          id: labour._id,
          name: labour.fullName,
          phone: labour.phone,
        },
        serviceName: assignedServiceName,
        totalAmount: booking.totalAmount,
      })
      console.log(`[FLOW: 2_PROVIDER_ACCEPT_BOOKING] Admin socket emitted for #${shortId}`)
    })
    .catch(() => { })

  // Schedule automated reminders for assigned vendor & customer
  import('../services/bookingReminderService.js')
    .then(({ scheduleRemindersForBooking }) => {
      scheduleRemindersForBooking(booking._id).catch(err =>
        console.error('[Reminder Scheduling Error on Broadcast Accept]', err)
      )
    })
    .catch(err => console.error('[Import Error]', err))

  return sendSuccess(res, { message: 'Booking accepted successfully', data: { booking } })
})

export const rejectBroadcast = asyncHandler(async (req, res) => {
  const { bookingId } = req.params
  const labour = req.user

  const booking = await Booking.findOneAndUpdate(
    { _id: bookingId, status: 'BROADCASTING' },
    { $addToSet: { rejectedBy: labour._id } },
    { new: true }
  )

  if (!booking) {
    return sendSuccess(res, { message: 'Booking already handled or no longer broadcasting' })
  }

  // Note: the offer itself is already counted when it is sent (broadcastService), so a rejection
  // must not add to bookingOpportunitiesOffered again.

  // If everyone eligible has rejected it, fail it
  const rejectedCount = Array.isArray(booking.rejectedBy) ? booking.rejectedBy.length : 0
  if (rejectedCount >= (booking.eligibleLabourCount || 0)) {
    booking.status = 'FAILED'
    await booking.save()

    import('../socket.js')
      .then(({ emitToUser, getIo }) => {
        emitToUser(booking.userId, 'BOOKING_FAILED', {
          bookingId: booking._id,
          reason: 'All available Service Providers declined',
        })
        const io = getIo()
        if (io) {
          io.emit('BOOKING_EXPIRED', { bookingId: booking._id })
        }
      })
      .catch((err) => console.error('Failed to notify sockets on reject:', err))
  }

  return sendSuccess(res, { message: 'Booking rejected successfully' })
})

/**
 * Stage 2 reconfirmation: the assigned provider confirms they're still available for an
 * upcoming SCHEDULED job ahead of the appointment (see broadcastCron.js's reconfirmation tick).
 */
export const reconfirmBooking = asyncHandler(async (req, res) => {
  const { bookingId } = req.params
  const labour = req.user

  const booking = await Booking.findById(bookingId)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  const vendorId = booking.acceptedLabourId || booking.laborId
  if (!vendorId || String(vendorId) !== String(labour._id)) {
    return sendError(res, { message: 'You are not assigned to this booking', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  if (booking.reconfirmation?.status !== 'PENDING') {
    return sendSuccess(res, { message: 'No reconfirmation is pending for this booking', data: { booking } })
  }

  booking.reconfirmation.status = 'CONFIRMED'
  booking.reconfirmation.confirmedAt = new Date()
  await booking.save()

  return sendSuccess(res, { message: 'Thanks for confirming! The job remains on your schedule.', data: { booking } })
})

/**
 * Stage 2 reconfirmation: the assigned provider explicitly can't make the job anymore.
 * Releases them immediately (no bounce penalty — this is a courtesy check-in, not a last-minute
 * cancellation) and re-broadcasts right away, while there's still time to find a replacement.
 */
export const declineReconfirmation = asyncHandler(async (req, res) => {
  const { bookingId } = req.params
  const labour = req.user

  const booking = await Booking.findById(bookingId)
  if (!booking) {
    return sendError(res, { message: 'Booking not found', statusCode: HTTP_STATUS.NOT_FOUND })
  }

  const vendorId = booking.acceptedLabourId || booking.laborId
  if (!vendorId || String(vendorId) !== String(labour._id)) {
    return sendError(res, { message: 'You are not assigned to this booking', statusCode: HTTP_STATUS.FORBIDDEN })
  }

  // Once the job is already en route/started, this isn't a pre-job reconfirmation anymore —
  // send them through the normal cancellation flow instead, which handles penalties correctly.
  if (!['ACCEPTED', 'ASSIGNED'].includes(booking.status)) {
    return sendError(res, {
      message: 'This job is already in progress. Use the cancel job option instead.',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    })
  }

  if (booking.reconfirmation) {
    booking.reconfirmation.status = 'EXPIRED'
    await booking.save()
  }

  const { releaseVendorAndRebroadcast } = await import('../services/penaltyService.js')
  const result = await releaseVendorAndRebroadcast(booking._id, vendorId, { reason: 'Provider declined reconfirmation' })

  if (result.released) {
    import('../socket.js').then(({ emitToUser }) => {
      emitToUser(booking.userId, 'BOOKING_REBROADCASTING', {
        bookingId: booking._id,
        reason: 'Your previous provider declined reconfirmation. Finding a new provider for your booking.',
      })
      emitToUser(vendorId, 'BOOKING_STATUS_UPDATE', {
        bookingId: booking._id,
        status: 'CANCELLED',
        cancelledBy: 'LABOUR',
        cancellationReason: 'Provider declined reconfirmation',
      })
    }).catch(() => {})

    import('../utils/pushNotificationHelper.js').then(({ sendNotificationToUser }) => {
      sendNotificationToUser(booking.userId, {
        title: 'Finding You a New Service Provider',
        body: 'Your previous provider is no longer available. We are finding a new provider for your scheduled booking.',
        data: { type: 'BOOKING_REBROADCASTING', bookingId: String(booking._id) },
      }).catch(err => console.warn('[declineReconfirmation] Customer push error:', err?.message))
    }).catch(() => {})
  }

  return sendSuccess(res, { message: 'You have been released from this booking. We are finding a replacement provider.' })
})

export const getActiveBroadcast = asyncHandler(async (req, res) => {
  const labour = req.user
  const cutoff = new Date(Date.now() - BROADCAST_TIMEOUT_MS) // 1.5 minutes timeout window

  // Fetch full labour details with labourProfile
  const fullLabour = await User.findById(labour._id).select('labourProfile').lean()
  const labourServiceIds = (fullLabour?.labourProfile?.serviceIds || []).map((id) => String(id))
  const labourSubcatIds = (fullLabour?.labourProfile?.subcategoryIds || []).map((id) => String(id))
  const labourCatIds = (fullLabour?.labourProfile?.categoryIds || []).map((id) => String(id))

  let allSubcatIds = [...labourSubcatIds]
  if (labourCatIds.length > 0) {
    const subsInCats = await LabourSubcategory.find({ categoryId: { $in: labourCatIds } }).select('_id').lean()
    subsInCats.forEach((s) => allSubcatIds.push(String(s._id)))
  }
  allSubcatIds = [...new Set(allSubcatIds)]

  // Build service match conditions so labour receives bookings for their chosen services
  const serviceMatchConditions = []
  if (labourServiceIds.length > 0) {
    serviceMatchConditions.push({ serviceId: { $in: labourServiceIds } })
    serviceMatchConditions.push({ 'packageBooking.inclusions.serviceId': { $in: labourServiceIds } })
    // Packages tied to the provider's subcategories / categories (inclusions may have no linked service)
    const myPackages = await ServicePackage.find({
      $or: [
        { subcategoryId: { $in: labourSubcatIds } },
        { subcategoryId: { $exists: false }, categoryId: { $in: labourCatIds } },
        { subcategoryId: null, categoryId: { $in: labourCatIds } },
      ],
    }).select('_id').lean()
    if (myPackages.length > 0) {
      serviceMatchConditions.push({ 'packageBooking.packageId': { $in: myPackages.map((pk) => pk._id) } })
    }
    serviceMatchConditions.push({ 'multiServiceBooking.items': { $elemMatch: { status: 'PENDING', serviceId: { $in: labourServiceIds } } } })
    serviceMatchConditions.push({ 'contractorInfo.services.serviceId': { $in: labourServiceIds } })
  } else if (allSubcatIds.length > 0) {
    // Only fall back to subcategories for legacy providers who have no specific services configured
    serviceMatchConditions.push({ subcategoryId: { $in: allSubcatIds } })
    serviceMatchConditions.push({ 'multiServiceBooking.items': { $elemMatch: { status: 'PENDING', subcategoryId: { $in: allSubcatIds } } } })
  }

  if (serviceMatchConditions.length === 0) {
    // If worker has chosen no services or subcategories, they cannot receive any broadcasts
    return sendSuccess(res, {
      data: { broadcast: null },
      statusCode: HTTP_STATUS.OK,
    })
  }

  const requestedBookingId = req.query.bookingId || req.query.incoming_booking;

  // Find recent bookings in BROADCASTING or PARTIALLY_ACCEPTED status matching this labour's services
  const query = {
    status: { $in: ['BROADCASTING', 'PARTIALLY_ACCEPTED'] },
    rejectedBy: { $ne: labour._id },
    acceptedLabourIds: { $ne: labour._id },
    // Only providers the server actually dispatched this offer to (same rules as the socket/push route:
    // hours, offline, busy, radius). Keeps "app open" and "app closed" behaviour identical.
    broadcastedTo: labour._id,
  }

  if (requestedBookingId) {
    query._id = requestedBookingId;
    if (serviceMatchConditions.length > 0) {
      query.$or = serviceMatchConditions;
    }
  } else {
    query.$and = [
      {
        $or: [
          { createdAt: { $gte: cutoff } },
          { updatedAt: { $gte: cutoff } },
        ],
      },
      { $or: serviceMatchConditions },
    ];
  }
  // In production, avoid matching the user who placed the booking
  if (process.env.NODE_ENV === 'production') {
    query.userId = { $ne: labour._id }
  }

  let activeBookings = []
  try {
    activeBookings = await Booking.find(query)
      .sort({ createdAt: -1 })
      .limit(1)
      .populate('userId', 'fullName phone')
  } catch (err) {
    console.warn('[BROADCAST] Active broadcast fetch transient DB error:', err.message)
    return sendSuccess(res, {
      data: { broadcast: null },
      statusCode: HTTP_STATUS.OK,
    })
  }

  if (!activeBookings || activeBookings.length === 0) {
    return sendSuccess(res, {
      data: { broadcast: null },
      statusCode: HTTP_STATUS.OK,
    })
  }

  const booking = activeBookings[0]
  const isMultiService = Boolean(booking.multiServiceBooking?.isMultiService && booking.multiServiceBooking?.items?.length > 0)
  const bookingHours = booking.duration || booking.hours || 1
  const remainingMs = Math.max(5000, BROADCAST_TIMEOUT_MS - (Date.now() - new Date(booking.broadcastStartedAt || booking.createdAt).getTime()))

  const {
    resolveServiceIdsForBookingVendor,
    getMappedMaterialsByServiceIds,
    collectUniqueMappedMaterials,
  } = await import('../services/materialRequirementService.js')
  const mappedMaterialsByService = await getMappedMaterialsByServiceIds(
    resolveServiceIdsForBookingVendor(booking, null)
  )

  let payload = null

  if (isMultiService) {
    const openMultiItems = (booking.multiServiceBooking?.items || []).filter((it) => it.status === 'PENDING')
    const matchingMulti = openMultiItems.filter((it) =>
      labourServiceIds.length > 0
        ? labourServiceIds.includes(String(it.serviceId))
        : (it.subcategoryId && labourSubcatIds.includes(String(it.subcategoryId)))
    )

    if (matchingMulti.length === 0) {
      return sendSuccess(res, { data: { broadcast: null }, statusCode: HTTP_STATUS.OK })
    }

    const servicesPayload = matchingMulti.map((it) => ({
      itemId: String(it._id),
      serviceId: String(it.serviceId),
      name: it.subServiceName ? `${it.serviceName} - ${it.subServiceName}` : it.serviceName,
      serviceName: it.serviceName,
      subServiceName: it.subServiceName || '',
      quantity: it.quantity || 1,
      estimatedDurationMins: it.estimatedDurationMins || 45,
      totalDurationMins: it.totalDurationMins || ((it.estimatedDurationMins || 45) * (it.quantity || 1)),
      formattedDuration: it.formattedDuration || formatDurationHuman(it.totalDurationMins || ((it.estimatedDurationMins || 45) * (it.quantity || 1))),
      pricePerHour: it.unitPrice || 0,
      unitPrice: it.unitPrice || 0,
      itemTotal: it.itemTotal || 0,
      estimatedEarnings: Math.round((it.itemTotal || 0) * getBookingLabourShareRate(booking)),
      openSlots: 1,
    }))

    const totalEarnings = servicesPayload.reduce((sum, s) => sum + (s.estimatedEarnings || 0), 0)
    // Totals reflect only the services offered to THIS provider (not the whole booking)
    const totalBookingDuration = servicesPayload.reduce((acc, s) => acc + (Number(s.totalDurationMins) || 0), 0) || Math.round(bookingHours * 60)
    const formattedBookingDuration = formatDurationHuman(totalBookingDuration)
    const totalBookingQty = servicesPayload.reduce((acc, s) => acc + (Number(s.quantity) || 1), 0) || 1
    const mappedMaterials = collectUniqueMappedMaterials(
      mappedMaterialsByService,
      servicesPayload.map((s) => s.serviceId)
    )

    payload = {
      bookingId: booking._id,
      type: booking.type || 'SCHEDULED',
      customerName: booking.userId?.fullName || 'Customer',
      customerPhone: booking.userId?.phone || '',
      serviceName: servicesPayload.length === 1 ? servicesPayload[0].name : `Multi-Service (${servicesPayload.length} services)`,
      services: servicesPayload,
      mappedMaterials,
      isMultiServiceBooking: true,
      requiresServiceSelection: false,
      quantity: totalBookingQty,
      totalQuantity: totalBookingQty,
      totalDurationMins: totalBookingDuration,
      formattedDuration: formattedBookingDuration,
      date: booking.scheduledAt || booking.createdAt,
      time: String(booking.type || '').toUpperCase() === 'SCHEDULED' ? (booking.timeSlot || 'Earliest available') : 'Earliest available',
      duration: bookingHours,
      customerLocation: booking.address?.locationText || 'Service Location',
      approximateDistance: getProviderDistanceKm(fullLabour, booking),
      estimatedEarnings: totalEarnings,
      bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
      totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
      notes: booking.notes || '',
      userInstructions: booking.notes || '',
      timeoutMs: remainingMs,
    }
  } else if (booking.contractorInfo?.services?.length > 0) {
    const currentAssignments = booking.assignments || []
    const svcDocs = await LabourService.find({
      _id: { $in: booking.contractorInfo.services.map((s) => s.serviceId) },
    }).select('_id name').lean()
    const nameMap = {}
    svcDocs.forEach((s) => { nameMap[String(s._id)] = s.name })

    const openServices = booking.contractorInfo.services
      .filter((s) => {
        const filled = currentAssignments.filter((a) => String(a.serviceId) === String(s.serviceId)).length
        const hasSlot = filled < (s.quantity || 1)
        const hasSkill = labourServiceIds.includes(String(s.serviceId))
        return hasSlot && hasSkill
      })
      .map((s) => ({
        serviceId: String(s.serviceId),
        name: nameMap[String(s.serviceId)] || 'Contractor Service',
        pricePerHour: s.price || 0,
        estimatedEarnings: Math.round((s.price || 0) * bookingHours * getBookingLabourShareRate(booking)),
        openSlots: Math.max(0, (s.quantity || 1) - currentAssignments.filter((a) => String(a.serviceId) === String(s.serviceId)).length),
      }))

    if (openServices.length === 0) {
      return sendSuccess(res, { data: { broadcast: null }, statusCode: HTTP_STATUS.OK })
    }

    const bestEarning = openServices.reduce((max, s) => Math.max(max, s.estimatedEarnings), 0)
    const mappedMaterials = collectUniqueMappedMaterials(
      mappedMaterialsByService,
      openServices.map((s) => s.serviceId)
    )

    payload = {
      bookingId: booking._id,
      type: booking.type || 'SCHEDULED',
      customerName: booking.userId?.fullName || 'Customer',
      serviceName: openServices.length === 1 ? openServices[0].name : 'Multi-Skill Contractor Job',
      services: openServices,
      mappedMaterials,
      isContractorBooking: true,
      requiresServiceSelection: openServices.length > 1,
      date: booking.scheduledAt || booking.createdAt,
      time: String(booking.type || '').toUpperCase() === 'SCHEDULED' ? (booking.timeSlot || 'Earliest available') : 'Earliest available',
      duration: bookingHours,
      customerLocation: booking.address?.locationText || 'Service Location',
      approximateDistance: getProviderDistanceKm(fullLabour, booking),
      estimatedEarnings: bestEarning,
      bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
      totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
      notes: booking.notes || '',
      userInstructions: booking.notes || '',
      timeoutMs: remainingMs,
    }
  } else {
    // Single service / package booking: Strictly verify labourer offers this service
    let offersService = false
    if (booking.packageBooking?.isPackage && Array.isArray(booking.packageBooking.inclusions)) {
      const pkgScope = await resolvePackageScope(booking)
      offersService = providerOffersPackage(
        { serviceIds: labourServiceIds, subcategoryIds: labourSubcatIds, categoryIds: labourCatIds },
        pkgScope,
        booking.packageBooking.inclusions,
      ) || Boolean(labourServiceIds.length === 0 && booking.subcategoryId && allSubcatIds.includes(String(booking.subcategoryId)))
    } else if (booking.serviceId) {
      offersService = labourServiceIds.length > 0
        ? labourServiceIds.includes(String(booking.serviceId))
        : (booking.subcategoryId && allSubcatIds.includes(String(booking.subcategoryId)))
    } else if (booking.subcategoryId) {
      offersService = allSubcatIds.includes(String(booking.subcategoryId))
    }

    if (!offersService) {
      return sendSuccess(res, { data: { broadcast: null }, statusCode: HTTP_STATUS.OK })
    }

    let singleServiceName = 'Requested Service'
    let singleServiceDetail = ''
    let singleCategoryName = ''
    let singleSubServiceName = booking.subServiceName || ''

    if (booking.packageBooking?.isPackage) {
      singleServiceName = booking.packageBooking.packageName || 'Service Package'
      if (booking.packageBooking.inclusions?.length > 0) {
        singleServiceDetail = booking.packageBooking.inclusions.map(i => i.name).filter(Boolean).join(', ')
      }
    } else if (booking.serviceId) {
      const svc = await LabourService.findById(booking.serviceId).populate('subcategoryId', 'name').lean()
      if (svc) {
        singleServiceName = svc.name
        if (booking.subServiceName) {
          singleServiceName = `${svc.name} - ${booking.subServiceName}`
          singleServiceDetail = booking.subServiceName
        }
        if (svc.description) {
          singleServiceDetail = singleServiceDetail
            ? `${singleServiceDetail} • ${svc.description}`
            : svc.description
        }
        if (svc.subcategoryId?.name) {
          singleCategoryName = svc.subcategoryId.name
        }
      }
    } else if (booking.subcategoryId) {
      const subcat = await LabourSubcategory.findById(booking.subcategoryId).select('name').lean()
      if (subcat) {
        singleServiceName = subcat.name
        singleCategoryName = subcat.name
      }
    }
    const singleShare = Math.round(getBookingLabourPool(booking))
    const singleQty = booking.quantity || 1
    // Real duration of the booked sub-service (e.g. 30 min), not a fixed 60 mins
    let singleDurationMins = booking.totalDurationMins || Math.round(bookingHours * 60)
    if (booking.subServiceId && !booking.packageBooking?.isPackage) {
      const srvDoc = await LabourService.findById(booking.serviceId).select('subServices').lean()
      const bookedSub = srvDoc?.subServices?.find((ss) => String(ss._id) === String(booking.subServiceId))
      if (Number(bookedSub?.estimatedDurationMins) > 0) {
        singleDurationMins = Number(bookedSub.estimatedDurationMins) * singleQty
      }
    }
    const formattedSingleDuration = formatDurationHuman(singleDurationMins)
    const mappedMaterials = collectUniqueMappedMaterials(
      mappedMaterialsByService,
      resolveServiceIdsForBookingVendor(booking, null)
    )

    payload = {
      bookingId: booking._id,
      type: booking.type || 'SCHEDULED',
      customerName: booking.userId?.fullName || 'Customer',
      customerPhone: booking.userId?.phone || '',
      serviceName: singleServiceName,
      serviceDetail: singleServiceDetail || booking.notes || '',
      categoryName: singleCategoryName,
      subServiceName: singleSubServiceName,
      mappedMaterials,
      quantity: singleQty,
      totalQuantity: singleQty,
      totalDurationMins: singleDurationMins,
      formattedDuration: formattedSingleDuration,
      isContractorBooking: false,
      requiresServiceSelection: false,
      date: booking.scheduledAt || booking.createdAt,
      time: String(booking.type || '').toUpperCase() === 'SCHEDULED' ? (booking.timeSlot || 'Earliest available') : 'Earliest available',
      duration: bookingHours,
      customerLocation: booking.address?.locationText || 'Service Location',
      approximateDistance: getProviderDistanceKm(fullLabour, booking),
      estimatedEarnings: singleShare,
      bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
      totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
      notes: booking.notes || '',
      userInstructions: booking.notes || '',
      timeoutMs: remainingMs,
    }
  }

  return sendSuccess(res, {
    data: { broadcast: payload },
    statusCode: HTTP_STATUS.OK,
  })
})

