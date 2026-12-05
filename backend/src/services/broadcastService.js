import { User } from '../models/User.js'
import { Booking } from '../models/Booking.js'
import { BroadcastLog } from '../models/BroadcastLog.js'
import { LabourService } from '../models/LabourService.js'
import { LabourSubcategory } from '../models/LabourSubcategory.js'
import { SystemSetting } from '../models/SystemSetting.js'
import { getRoadDistances } from '../utils/googleMapsDistance.js'
import { findActiveSubscription } from './subscriptionAccess.js'
import { incrementActiveSubscriptionStats } from './subscriptionStatsService.js'
import { Review } from '../models/Review.js'
import { sendNotificationToUser } from '../utils/pushNotificationHelper.js'
import { USER_ROLES } from '../constants/roles.js'
import { getBookingLabourShareRate, getBookingLabourPool } from '../utils/labourShare.js'
import { resolvePackageScope, providerOffersPackage } from '../utils/packageMatch.js'
import { Zone } from '../models/Zone.js'
import { explainProviderZoneMatch } from '../utils/zoneMatch.js'

export const BROADCAST_TIMEOUT_MS = 90000 // 1.5 minutes (90 seconds) flash broadcast timeout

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

// The schedule every provider gets at signup (see User.js). A provider who never opened
// Time Management still has this, so it must not be treated as real working hours.
const DEFAULT_SCHEDULE_SIGNATURE = [
  'Monday|09:00|17:00|true',
  'Tuesday|09:00|17:00|true',
  'Wednesday|09:00|17:00|true',
  'Thursday|09:00|17:00|true',
  'Friday|09:00|17:00|true',
  'Saturday|09:00|17:00|true',
  'Sunday|09:00|17:00|false',
].join(';')

function isUntouchedDefaultSchedule(schedule) {
  if (!Array.isArray(schedule) || schedule.length !== 7) return false
  const order = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const byDay = new Map(schedule.map((s) => [s.day, s]))
  const signature = order
    .map((d) => {
      const s = byDay.get(d)
      return s ? `${d}|${s.startTime}|${s.endTime}|${s.isAvailable !== false}` : `${d}|missing`
    })
    .join(';')
  return signature === DEFAULT_SCHEDULE_SIGNATURE
}

/**
 * Only enforce a provider's working hours when they actually set them:
 * either they saved their schedule (scheduleCustomized) or it differs from the signup default.
 */
function shouldEnforceSchedule(labourProfile) {
  const schedule = labourProfile?.schedule || []
  if (schedule.length === 0) return false
  if (labourProfile?.scheduleCustomized === true) return true
  return !isUntouchedDefaultSchedule(schedule)
}

/**
 * Starts the flash broadcast for a new booking based on a radius zone.
 */
export async function startBroadcastCycle(bookingId) {
  const booking = await Booking.findById(bookingId).populate('userId', 'fullName phone')
  if (!booking || booking.status !== 'CREATED') return
  const packageScope = booking.packageBooking?.isPackage ? await resolvePackageScope(booking) : null

  // 1. Get Radius Setting
  const settings = await SystemSetting.findOne({ configKey: 'master_config' })
  const radiusKm = settings?.globalBroadcastRadius || 10

  // Log snapshot of radius onto booking
  booking.broadcastRadius = radiusKm

  // Validate coordinates
  let bookingLng = booking.address?.coordinates?.coordinates?.[0] ?? booking.address?.lng ?? booking.address?.longitude
  let bookingLat = booking.address?.coordinates?.coordinates?.[1] ?? booking.address?.lat ?? booking.address?.latitude

  if (!bookingLng || !bookingLat) {
    console.error(`Booking ${bookingId} FAILED: Invalid coordinates for zone broadcast.`)
    booking.status = 'FAILED'
    await booking.save()
    // Emit to customer
    import('../socket.js').then(({ emitToUser }) => {
      emitToUser(booking.userId, 'BOOKING_FAILED', { bookingId, reason: 'Invalid location' })
    }).catch(err => console.error(err))
    return
  }

  booking.status = 'BROADCASTING'
  booking.broadcastStartedAt = new Date()
  await booking.save()
  const cycleStartedAtMs = booking.broadcastStartedAt.getTime()

  // 2. Pre-filter labourers by bounding box (rough estimate to avoid hitting Google Maps for everyone)
  const latDiff = radiusKm / 111
  const lngDiff = radiusKm / (111 * Math.cos(bookingLat * (Math.PI / 180)))

  // Multiply radius slightly to ensure we don't accidentally cut off corners in the rough box
  const bufferLatDiff = latDiff * 1.2
  const bufferLngDiff = lngDiff * 1.2

  // EXCLUDE labourers who are actively executing a job on-site right now (updated within last 4 hours)
  const activeJobCutoff = new Date(Date.now() - 4 * 60 * 60 * 1000)
  const busyBookings = await Booking.find({
    status: { $in: ['EN_ROUTE', 'STARTED'] },
    $or: [
      { acceptedLabourId: { $exists: true, $ne: null } },
      { laborId: { $exists: true, $ne: null } },
      { acceptedLabourIds: { $exists: true, $not: { $size: 0 } } },
    ],
    updatedAt: { $gte: activeJobCutoff },
  }).select('acceptedLabourId acceptedLabourIds laborId').lean()

  const busyLabourIds = []
  busyBookings.forEach((b) => {
    if (b.acceptedLabourId) busyLabourIds.push(String(b.acceptedLabourId))
    if (b.laborId) busyLabourIds.push(String(b.laborId))
    if (Array.isArray(b.acceptedLabourIds)) {
      b.acceptedLabourIds.forEach((id) => busyLabourIds.push(String(id)))
    }
  })

  const customerId = booking.userId?._id || booking.userId
  const rejectedLaborIds = (booking.rejectedBy || []).map((id) => String(id?._id || id))
  const excludedUserIds = [...new Set([...busyLabourIds, ...rejectedLaborIds])]
  // Only exclude customer in production when customer is not also testing labour role
  if (customerId && process.env.NODE_ENV === 'production') {
    excludedUserIds.push(String(customerId))
  }

  let bookingCategoryId = null
  if (booking.subcategoryId) {
    const subcatDoc = await LabourSubcategory.findById(booking.subcategoryId).select('categoryId').lean()
    if (subcatDoc?.categoryId) {
      bookingCategoryId = String(subcatDoc.categoryId)
    }
  }

  const matchOr = []
  if (booking.multiServiceBooking?.isMultiService && Array.isArray(booking.multiServiceBooking.items) && booking.multiServiceBooking.items.length > 0) {
    const pendingItems = booking.multiServiceBooking.items.filter(it => it.status === 'PENDING')
    const multiServiceIds = pendingItems.map(it => it.serviceId).filter(Boolean)
    const multiSubcategoryIds = pendingItems.map(it => it.subcategoryId).filter(Boolean)

    if (multiServiceIds.length > 0) {
      matchOr.push({ 'labourProfile.serviceIds': { $in: multiServiceIds } })
    }
    // Only fall back to subcategories for legacy providers who have no specific services configured
    if (multiSubcategoryIds.length > 0) {
      matchOr.push({
        'labourProfile.subcategoryIds': { $in: multiSubcategoryIds },
        $or: [
          { 'labourProfile.serviceIds': { $exists: false } },
          { 'labourProfile.serviceIds': { $size: 0 } },
        ],
      })
    }
  } else if (booking.contractorInfo && booking.contractorInfo.services && booking.contractorInfo.services.length > 0) {
    const requestedServiceIds = booking.contractorInfo.services.map(s => s.serviceId).filter(Boolean)
    if (requestedServiceIds.length > 0) {
      matchOr.push({ 'labourProfile.serviceIds': { $in: requestedServiceIds } })
    }
  } else {
    if (booking.packageBooking?.isPackage && Array.isArray(booking.packageBooking.inclusions) && booking.packageBooking.inclusions.length > 0) {
      const pkgServiceIds = booking.packageBooking.inclusions
        .map(inc => inc.serviceId)
        .filter(Boolean)
      if (pkgServiceIds.length > 0) {
        matchOr.push({ 'labourProfile.serviceIds': { $in: pkgServiceIds } })
      }
    }
    // Packages are tied to a category / subcategory (their inclusions are often not linked services)
    if (packageScope?.subcategoryId) {
      matchOr.push({ 'labourProfile.subcategoryIds': packageScope.subcategoryId })
    } else if (packageScope?.categoryId) {
      matchOr.push({ 'labourProfile.categoryIds': packageScope.categoryId })
    }
    if (booking.serviceId) {
      matchOr.push({ 'labourProfile.serviceIds': booking.serviceId })
    }
    // Only fall back to subcategories for legacy providers who have no specific services configured
    if (booking.subcategoryId) {
      matchOr.push({
        'labourProfile.subcategoryIds': booking.subcategoryId,
        $or: [
          { 'labourProfile.serviceIds': { $exists: false } },
          { 'labourProfile.serviceIds': { $size: 0 } },
        ],
      })
    }
  }

  console.log(`[BROADCAST] Target coordinates: lat=${bookingLat}, lng=${bookingLng}, radius=${radiusKm}km`)
  console.log(`[BROADCAST] Excluded user IDs: ${JSON.stringify(excludedUserIds)}`)
  console.log(`[BROADCAST] Match criteria: ${JSON.stringify(matchOr)}`)

  // ---- Dispatch audit: record, for EVERY skill-matching provider, whether they got the offer and why not ----
  const dispatchAudit = new Map()
  const auditSet = (id, outcome, reason, extra = {}) => {
    const key = String(id?._id || id)
    dispatchAudit.set(key, { ...(dispatchAudit.get(key) || {}), outcome, reason, ...extra })
  }
  const persistAudit = async () => {
    try {
      const candidates = [...dispatchAudit.entries()].map(([userId, v]) =>
        v.outcome === 'PENDING'
          ? { userId, ...v, outcome: 'EXCLUDED', reason: 'Dropped by an earlier filter (see server log)' }
          : { userId, ...v }
      )
      await Booking.updateOne(
        { _id: booking._id },
        { $set: { dispatchAudit: { at: new Date(), radiusKm, zone: booking.zoneName || null, candidates } } }
      )
    } catch (err) {
      console.warn('[BROADCAST] Could not persist dispatch audit:', err.message)
    }
  }
  if (matchOr.length > 0) {
    try {
      const pool = await User.find({
        role: { $in: [USER_ROLES.LABOUR, 'labour', USER_ROLES.CONTRACTOR, 'contractor'] },
        $or: matchOr,
      }).select('fullName phone isActive vendorStatus labourProfile.availabilityStatus').lean()
      const busySet = new Set(busyLabourIds)
      const rejectedSet = new Set(rejectedLaborIds)
      pool.forEach((p) => {
        const id = String(p._id)
        const meta = { name: p.fullName || '', phone: p.phone || '' }
        let reason = null
        if (rejectedSet.has(id)) reason = 'Already declined this booking'
        else if (busySet.has(id)) reason = 'Busy: on an active job (en route / started in the last 4 hours)'
        else if (excludedUserIds.includes(id)) reason = 'Excluded (customer account)'
        else if (p.isActive === false) reason = 'Account is inactive'
        else if (['BLOCKED', 'REJECTED'].includes(p.vendorStatus)) reason = `Account status is ${p.vendorStatus}`
        else if (p.labourProfile?.availabilityStatus === 'offline') reason = 'Marked offline (availability switched off)'
        auditSet(id, reason ? 'EXCLUDED' : 'PENDING', reason || 'Evaluating', meta)
      })
    } catch (err) {
      console.warn('[BROADCAST] Dispatch audit pool query failed:', err.message)
    }
  }

  // Base query for active, non-blocked service providers
  const baseQuery = {
    _id: { $nin: excludedUserIds },
    role: { $in: [USER_ROLES.LABOUR, 'labour', USER_ROLES.CONTRACTOR, 'contractor'] },
    isActive: true,
    vendorStatus: { $nin: ['BLOCKED', 'REJECTED'] },
    'labourProfile.availabilityStatus': { $ne: 'offline' },
  }

  // Search providers matching skills
  let potentialLaborersRaw = []
  if (matchOr.length > 0) {
    potentialLaborersRaw = await User.find({ ...baseQuery, $or: matchOr }).lean()
    console.log(`[BROADCAST] Skill-matched search found ${potentialLaborersRaw.length} providers`)

    // Zone-wise dispatch: only providers in the booking's zone (skill match already applied above)
    if (booking.zoneId && potentialLaborersRaw.length > 0) {
      const activeZones = await Zone.find({ isActive: true }).lean()
      const before = potentialLaborersRaw.length
      potentialLaborersRaw = potentialLaborersRaw.filter((p) => {
        const { matches, reason } = explainProviderZoneMatch(p, booking.zoneId, activeZones)
        console.log(`[BROADCAST] Zone check ${p.fullName || p.phone} (${p._id}): ${matches ? 'INCLUDED' : 'EXCLUDED'} - ${reason}`)
        if (!matches) auditSet(p._id, 'EXCLUDED', `Zone mismatch: ${reason}`)
        return matches
      })
      console.log(`[BROADCAST] Zone filter (${booking.zoneName || booking.zoneId}): ${before} -> ${potentialLaborersRaw.length} providers`)
    }
  } else {
    console.log('[BROADCAST] No matching criteria could be determined for booking. Skipping broadcast.')
  }

  if (potentialLaborersRaw.length === 0) {
    console.log('[BROADCAST] 0 providers offering the requested service(s) were found in the system. Preserving provider isolation (no unrelated fallback).')
  }

  const to24Hour = (timeStr) => {
    if (!timeStr) return ''
    const s = String(timeStr).trim().toUpperCase()
    if (s === 'MORNING') return '09:00'
    if (s === 'AFTERNOON') return '13:00'
    if (s === 'EVENING') return '17:00'
    const cleanStr = s.split(/[–\-]/)[0].trim()
    const match = cleanStr.match(/(\d+):(\d+)\s?(AM|PM)?/i)
    if (!match) return timeStr
    let [, h, m, ampm] = match
    h = parseInt(h, 10)
    if (ampm) {
      if (ampm.toUpperCase() === 'PM' && h < 12) h += 12
      if (ampm.toUpperCase() === 'AM' && h === 12) h = 0
    }
    return `${String(h).padStart(2, '0')}:${m.padStart(2, '0')}`
  }

  const getIstDayAndTime = (dateObj) => {
    const options = { timeZone: 'Asia/Kolkata', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false }
    const formatter = new Intl.DateTimeFormat('en-US', options)
    const parts = formatter.formatToParts(dateObj)
    let day = '', hour = '', minute = ''
    for (const part of parts) {
      if (part.type === 'weekday') day = part.value
      if (part.type === 'hour') hour = part.value
      if (part.type === 'minute') minute = part.value
    }
    if (hour === '24') hour = '00'
    return { day, timeStr: `${hour}:${minute}` }
  }

  const targetDate = (booking.type === 'SCHEDULED' && booking.scheduledAt) ? new Date(booking.scheduledAt) : new Date()
  const { day: targetDayName, timeStr: currentIstTimeStr } = getIstDayAndTime(targetDate)
  const targetStartTimeStr = to24Hour(booking.timeSlot) || currentIstTimeStr
  const targetEndTimeStr = to24Hour(booking.endTime)

  console.log(`[BROADCAST] Target context: type=${booking.type}, targetDay=${targetDayName}, targetStartTime=${targetStartTimeStr}, targetEndTime=${targetEndTimeStr || 'none'}, currentIST=${currentIstTimeStr}`)

  const potentialLaborers = potentialLaborersRaw.filter(labor => {
    // 1. If worker's global status is explicitly offline, exclude them immediately
    if (labor.labourProfile?.availabilityStatus === 'offline') {
      console.log(`[BROADCAST] Excluding provider ${labor.fullName || labor.phone} - availabilityStatus is 'offline'`)
      auditSet(labor._id, 'EXCLUDED', 'Marked offline (availability switched off)')
      return false
    }

    const schedule = labor.labourProfile?.schedule || []
    if (shouldEnforceSchedule(labor.labourProfile)) {
      const dayEntry = schedule.find(s => s.day === targetDayName)
      if (dayEntry) {
        // 2. If the toggle for this day is turned off in Time Management, they are OFFLINE
        if (dayEntry.isAvailable === false) {
          console.log(`[BROADCAST] Excluding provider ${labor.fullName || labor.phone} - offline on ${targetDayName} (Time Management toggle is OFF)`)
          auditSet(labor._id, 'EXCLUDED', `Working hours: ${targetDayName} is switched OFF in Time Management`)
          return false
        }

        const sTime = to24Hour(dayEntry.startTime || '00:00')
        const eTime = to24Hour(dayEntry.endTime || '23:59')

        if (booking.type === 'INSTANT') {
          // 3. For instant booking, if current IST time is outside working hours, they are OFFLINE
          if (currentIstTimeStr < sTime || currentIstTimeStr > eTime) {
            console.log(`[BROADCAST] Excluding provider ${labor.fullName || labor.phone} - outside working hours ${sTime}-${eTime} on ${targetDayName} (current IST: ${currentIstTimeStr})`)
            auditSet(labor._id, 'EXCLUDED', `Working hours: ${targetDayName} hours are ${sTime}-${eTime}, booking arrived at ${currentIstTimeStr} IST`)
            return false
          }
        } else {
          // 4. For scheduled jobs, check target booking time against working hours
          let effectiveEndTime = eTime
          if (eTime === '17:00' && targetStartTimeStr > '17:00' && targetStartTimeStr <= '23:00') {
            effectiveEndTime = '23:00'
          }

          if (targetStartTimeStr && (targetStartTimeStr < sTime || targetStartTimeStr > effectiveEndTime)) {
            console.log(`[BROADCAST] Excluding provider ${labor.fullName || labor.phone} - target start time ${targetStartTimeStr} outside working hours ${sTime}-${effectiveEndTime}`)
            auditSet(labor._id, 'EXCLUDED', `Working hours: ${targetDayName} hours are ${sTime}-${effectiveEndTime}, job starts ${targetStartTimeStr}`)
            return false
          }
          if (targetEndTimeStr && targetEndTimeStr > effectiveEndTime) {
            console.log(`[BROADCAST] Excluding provider ${labor.fullName || labor.phone} - target end time ${targetEndTimeStr} outside ${effectiveEndTime}`)
            auditSet(labor._id, 'EXCLUDED', `Working hours: job ends ${targetEndTimeStr}, after ${targetDayName} closing time ${effectiveEndTime}`)
            return false
          }
        }
      }
    }

    return true
  })

  console.log(`[BROADCAST] Potential online labourers after schedule filter: ${potentialLaborers.length}`)

  let eligibleToConsider = potentialLaborers

  if (eligibleToConsider.length === 0) {
    console.warn(`[BROADCAST] Booking ${booking._id}: No online/available service providers found for ${targetDayName} at current time. Providers are offline or outside schedule.`)
    await persistAudit()
    await markBookingFailed(booking, `No available service providers online right now`)
    return
  }

  // Wallet Eligibility Filter removed as per request
  const walletEligible = eligibleToConsider

  // 3b. Subscription Eligibility Filter
  const subEligible = []
  const activeSubsMap = {}
  const isSubscriptionEnforced = settings?.isUserSubscriptionEnabled === true

  if (!isSubscriptionEnforced) {
    subEligible.push(...walletEligible)
  } else {
    for (const labor of walletEligible) {
      const trialEnds = labor.labourProfile?.trialEndsAt
      const now = new Date()
      if (trialEnds && now <= new Date(trialEnds)) {
        subEligible.push(labor)
        continue
      }

      const activeSub = await findActiveSubscription(labor._id)

      if (activeSub) {
        subEligible.push(labor)
        activeSubsMap[labor._id] = activeSub
      }
    }
  }

  if (subEligible.length === 0 && walletEligible.length > 0) {
    console.log('[BROADCAST] Broadening subscription eligibility to all walletEligible laborers')
    subEligible.push(...walletEligible)
  }

  // 4. Distance Calculation with NaN and null coordinate resilience
  const destinations = subEligible.map(l => {
    const lat = Number(l.labourProfile?.currentLatitude)
    const lng = Number(l.labourProfile?.currentLongitude)
    const valid = !isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0
    return {
      id: String(l._id),
      lat: valid ? lat : null,
      lng: valid ? lng : null,
      hasValidCoords: valid
    }
  })

  const validDests = destinations.filter(d => d.hasValidCoords).map(d => ({ id: d.id, lat: d.lat, lng: d.lng }))
  let roadDistances = []
  if (validDests.length > 0) {
    try {
      roadDistances = await getRoadDistances(bookingLat, bookingLng, validDests)
    } catch (e) {
      console.warn('[BROADCAST] Road distance calculation warning:', e)
    }
  }

  // A distance is only known when the provider has GPS and it could be calculated. Never assume one.
  const finalDistances = destinations.map(d => {
    const match = d.hasValidCoords ? roadDistances.find(rd => rd.id === d.id) : null
    const known = Boolean(match) && !Number.isNaN(match.distanceKm)
    return { id: d.id, hasGps: d.hasValidCoords, distanceKm: known ? match.distanceKm : null }
  })

  // Strict area rule, with no "send to everyone" fallback:
  //  - provider has GPS: must be within the broadcast radius
  //  - provider has no GPS: their registered city must positively match the booking's zone
  const zonesForArea = await Zone.find({ isActive: true }).lean()
  const eligibleLaborers = subEligible.filter(labor => {
    const distData = finalDistances.find(d => d.id === String(labor._id))
    const name = labor.fullName || labor.phone

    if (distData?.hasGps) {
      const inRadius = distData.distanceKm !== null && distData.distanceKm <= radiusKm
      const shown = Number.isFinite(distData.distanceKm) ? Number(distData.distanceKm.toFixed(1)) : undefined
      if (!inRadius) auditSet(labor._id, 'EXCLUDED', `Too far: ${shown ?? '?'} km from the booking (max radius ${radiusKm} km)`, { distanceKm: shown })
      console.log(`[BROADCAST] Worker ${name} (${labor._id}): distance=${shown ?? '?'}km, maxRadius=${radiusKm}km => inRadius=${inRadius}`)
      return inRadius
    }

    const { matches, providerZoneId } = explainProviderZoneMatch(labor, booking.zoneId, zonesForArea)
    const sameArea = matches && Boolean(providerZoneId)
    if (!sameArea) auditSet(labor._id, 'EXCLUDED', 'No GPS location, and registered city could not be matched to the booking zone')
    console.log(`[BROADCAST] Worker ${name} (${labor._id}): no GPS => sameZone=${sameArea}`)
    return sameArea
  })

  console.log(`[BROADCAST] Final eligible labourers within driving radius: ${eligibleLaborers.length}`)

  if (eligibleLaborers.length === 0) {
    console.warn(`[BROADCAST] Booking ${booking._id} FAILED: No laborers available in system`)
    await persistAudit()
    await markBookingFailed(booking, 'No Service Providers available in system')
    return
  }

  // --- Calculate Secondary Match Scores ---
  const eligibleIds = eligibleLaborers.map(l => l._id)

  const reviews = await Review.aggregate([
    { $match: { revieweeId: { $in: eligibleIds } } },
    { $group: { _id: '$revieweeId', avgRating: { $avg: '$rating' } } }
  ])
  const ratingMap = {}
  reviews.forEach(r => ratingMap[String(r._id)] = r.avgRating)

  const completedBookings = await Booking.aggregate([
    { $match: { acceptedLabourId: { $in: eligibleIds }, status: 'COMPLETED' } },
    { $group: { _id: '$acceptedLabourId', count: { $sum: 1 } } }
  ])
  const completedMap = {}
  completedBookings.forEach(c => completedMap[String(c._id)] = c.count)

  eligibleLaborers.forEach(labor => {
    const idStr = String(labor._id)
    const distData = finalDistances.find(d => d.id === idStr)
    // No GPS: rank them as if they were at the edge of the radius
    const dist = Number.isFinite(distData?.distanceKm) ? distData.distanceKm : radiusKm

    // Distance (closer is better)
    const distScore = Math.max(0, radiusKm - dist) * 2

    // Experience
    const exp = labor.labourProfile?.experienceYears || 0
    const expScore = exp * 1.5

    // Rating
    const rating = ratingMap[idStr] || 0
    const ratingScore = rating * 3

    // Completed Bookings
    const completed = completedMap[idStr] || 0
    const completedScore = Math.min(completed, 100) * 0.1

    // Response Rate
    const received = labor.labourProfile?.lifetimeBroadcastsReceived || 0
    const accepted = labor.labourProfile?.lifetimeBroadcastsAccepted || 0
    const responseRate = received > 0 ? (accepted / received) : 0
    const responseScore = responseRate * 10

    labor.matchScore = distScore + expScore + ratingScore + completedScore + responseScore
    // No GPS from this provider yet -> do not show a made-up distance
    labor.approximateDistance = distData?.hasGps ? dist : undefined
  })

  // Sort by highest score first
  eligibleLaborers.sort((a, b) => b.matchScore - a.matchScore)

  // 5. Update eligible count
  booking.eligibleLabourCount = eligibleLaborers.length
  // Remember exactly who this offer was dispatched to, so the in-app poll shows it only to them
  booking.broadcastedTo = eligibleLaborers.map(l => l._id)
  await booking.save()

  // 6. Flash Broadcast via WebSockets
  console.log(`[FLOW: 2_BROADCAST_MATCHING] Flash broadcasting Booking ${booking._id} to ${eligibleLaborers.length} laborers (radius=${radiusKm}km)`)

  // Notify customer
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_BROADCAST_STARTED', {
      bookingId: booking._id,
      radiusKm: radiusKm,
      eligibleCount: eligibleLaborers.length
    })

    // Notify all eligible laborers
    const laborUpdates = []

    import('../models/LabourService.js').then(async ({ LabourService }) => {
      // Pre-fetch service names for all contractor services
      let serviceNameMap = {}
      let singleServiceName = 'Requested Service'
      let singleServiceDetail = ''
      let singleCategoryName = ''
      let singleSubServiceName = booking.subServiceName || ''
      let resolvedSingleUnitDurationMins = 0 // per-unit duration of the booked sub-service

      if (booking.contractorInfo?.services?.length > 0) {
        const svcDocs = await LabourService.find({
          _id: { $in: booking.contractorInfo.services.map(s => s.serviceId) }
        }).select('_id name description').lean()
        svcDocs.forEach(s => { serviceNameMap[String(s._id)] = s.name })
      } else if (booking.packageBooking?.isPackage) {
        singleServiceName = booking.packageBooking.packageName || 'Service Package'
        const pkgDesc = booking.packageBooking.snapshot?.description || booking.packageBooking.snapshot?.shortDescription || ''
        const inclusionsSummary = (booking.packageBooking.inclusions || []).map(i => `${i.name}${i.quantity > 1 ? ` (x${i.quantity})` : ''}`).filter(Boolean).join(', ')
        singleServiceDetail = pkgDesc ? `${pkgDesc}${inclusionsSummary ? ` • Includes: ${inclusionsSummary}` : ''}` : inclusionsSummary
        if (booking.packageBooking.snapshot?.badge) {
          singleCategoryName = booking.packageBooking.snapshot.badge
        }
      } else if (booking.serviceId) {
        const service = await LabourService.findById(booking.serviceId)
          .populate('subcategoryId', 'name')
          .lean()
        if (service) {
          singleServiceName = service.name
          if (booking.subServiceId && Array.isArray(service.subServices)) {
            const bookedSub = service.subServices.find((ss) => String(ss._id) === String(booking.subServiceId))
            if (Number(bookedSub?.estimatedDurationMins) > 0) {
              resolvedSingleUnitDurationMins = Number(bookedSub.estimatedDurationMins)
            }
          }
          if (booking.subServiceName) {
            singleServiceName = `${service.name} - ${booking.subServiceName}`
            singleServiceDetail = booking.subServiceName
          }
          if (service.description) {
            singleServiceDetail = singleServiceDetail
              ? `${singleServiceDetail} • ${service.description}`
              : service.description
          }
          if (service.subcategoryId?.name) {
            singleCategoryName = service.subcategoryId.name
          }
        }
      } else if (booking.subcategoryId) {
        const { LabourSubcategory } = await import('../models/LabourSubcategory.js')
        const subcat = await LabourSubcategory.findById(booking.subcategoryId).select('name').lean()
        if (subcat) {
          singleServiceName = subcat.name
          singleCategoryName = subcat.name
        }
      }

      // Count current open slots per service
      const currentAssignments = booking.assignments || []
      const openSlotsMap = {}
      if (booking.contractorInfo?.services?.length > 0) {
        booking.contractorInfo.services.forEach(s => {
          const filled = currentAssignments.filter(a => String(a.serviceId) === String(s.serviceId)).length
          openSlotsMap[String(s.serviceId)] = Math.max(0, (s.quantity || 1) - filled)
        })
      }

      // Pre-fetch mapped inventory products for all service IDs on this booking
      const { resolveServiceIdsForBookingVendor, getMappedMaterialsByServiceIds, collectUniqueMappedMaterials } =
        await import('./materialRequirementService.js')
      const allBookingServiceIds = resolveServiceIdsForBookingVendor(booking, null)
      const mappedMaterialsByService = await getMappedMaterialsByServiceIds(allBookingServiceIds)

      eligibleLaborers.forEach(labor => {
        const laborServiceIds = labor.labourProfile?.serviceIds?.map(id => String(id)) || []
        const bookingHours = booking.duration || booking.hours || 1

        const isMultiService = Boolean(booking.multiServiceBooking?.isMultiService && booking.multiServiceBooking?.items?.length > 0)

        if (isMultiService) {
          const mapMultiItem = (it) => ({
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
            openSlots: 1
          })

          const openMultiItems = (booking.multiServiceBooking?.items || []).filter(it => it.status === 'PENDING')
          const matchingMulti = openMultiItems.filter(it => {
            if (laborServiceIds.length > 0) {
              return laborServiceIds.includes(String(it.serviceId))
            }
            return it.subcategoryId && (labor.labourProfile?.subcategoryIds || []).map(id => String(id)).includes(String(it.subcategoryId))
          }).map(mapMultiItem)

          if (matchingMulti.length === 0) {
            console.log(`[BROADCAST] Skipping labour ${labor.fullName || labor.phone} - does not offer any pending multi-service items`)
            auditSet(labor._id, 'EXCLUDED', 'Does not offer any of the requested services')
            return
          }

          const servicesPayload = matchingMulti

          const totalEarnings = servicesPayload.reduce((sum, s) => sum + (s.estimatedEarnings || 0), 0)
          // Totals reflect only the services offered to THIS provider (not the whole booking)
          const totalBookingDuration = servicesPayload.reduce((acc, s) => acc + (Number(s.totalDurationMins) || 0), 0) || Math.round(bookingHours * 60)
          const formattedBookingDuration = formatDurationHuman(totalBookingDuration)
          const totalBookingQty = servicesPayload.reduce((acc, s) => acc + (Number(s.quantity) || 1), 0) || 1
          const mappedMaterials = collectUniqueMappedMaterials(
            mappedMaterialsByService,
            servicesPayload.map((s) => s.serviceId)
          )

          import('../socket.js').then(({ emitToUser }) => {
            console.log(`[BROADCAST] Emitting BOOKING_RECEIVED to labour ${labor.fullName || labor.phone} (${labor._id}) for multi-service booking ${booking._id}, earnings=₹${totalEarnings}`)
            emitToUser(labor._id, 'BOOKING_RECEIVED', {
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
              approximateDistance: labor.approximateDistance,
              estimatedEarnings: totalEarnings,
              bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
              totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              timeoutMs: BROADCAST_TIMEOUT_MS
            })
          })

          sendNotificationToUser(labor._id, {
            title: booking.type === 'SCHEDULED' ? 'New Scheduled Job Offer! ⏰' : 'New Booking Received! ⚡',
            body: `New multi-service job (${servicesPayload.length} services, ~${formattedBookingDuration}) near you. Estimated earnings: ₹${totalEarnings}`,
            isBookingOffer: true,
            data: {
              type: 'NEW_BOOKING',
              bookingId: String(booking._id),
              serviceProviderId: String(labor._id),
              providerId: String(labor._id),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              eventId: `evt_${booking._id}_${labor._id}_${Date.now()}`,
              notificationId: `notif_${booking._id}_${labor._id}_${Date.now()}`,
              createdAt: String(booking.createdAt || Date.now()),
              timestamp: String(Date.now()),
              channelId: 'new_booking_alerts_v2',
              sound: 'alert',
              link: `/serviceprovider?incoming_booking=${booking._id}`,
              isBookingAlert: 'true',
            },
          })

          // Create In-App Notification record for Labour Notification feed
          const isMultiScheduled = booking.type === 'SCHEDULED' || booking.type === 'scheduled'
          const multiNotifTitle = isMultiScheduled ? 'New Scheduled Job Offer! ⏰' : 'New Job Offer! ⚡'
          const multiNotifBody = isMultiScheduled
            ? `New multi-service job (${servicesPayload.length} services) scheduled for ${booking.timeSlot || 'Scheduled Time'}. Estimated earnings: ₹${totalEarnings}. Tap to accept!`
            : `New multi-service job (${servicesPayload.length} services, ~${formattedBookingDuration}) near you. Estimated earnings: ₹${totalEarnings}. Tap to accept!`

          import('../models/InAppNotification.js').then(({ InAppNotification }) => {
            InAppNotification.create({
              userId: labor._id,
              title: multiNotifTitle,
              body: multiNotifBody,
              type: 'BOOKING_STATUS',
              bookingId: booking._id,
              deliveryStatus: 'SENT',
              metadata: {
                bookingId: booking._id,
                bookingType: booking.type,
                scheduledAt: booking.scheduledAt,
                timeSlot: booking.timeSlot,
                earnings: totalEarnings,
                link: '/serviceprovider',
              },
            }).then((inAppRecord) => {
              import('../socket.js').then(({ emitToUser }) => {
                emitToUser(labor._id, 'NEW_IN_APP_NOTIFICATION', inAppRecord)
              }).catch(err => console.error(err))
            }).catch(err => console.error('[InAppNotification Create Error]', err))
          }).catch(err => console.error(err))
        } else if (booking.contractorInfo?.services?.length > 0) {
          // Find open services that match this labourer's skills
          const matchingOpenServices = booking.contractorInfo.services
            .filter(s => {
              const isOpen = openSlotsMap[String(s.serviceId)] > 0
              const hasSkill = laborServiceIds.includes(String(s.serviceId))
              return isOpen && hasSkill
            })
            .map(s => {
              const sId = String(s.serviceId)
              const labourShare = Math.round((s.price || 0) * bookingHours * getBookingLabourShareRate(booking))
              return {
                serviceId: sId,
                name: serviceNameMap[sId] || 'Service',
                pricePerHour: s.price || 0,
                estimatedEarnings: labourShare,
                openSlots: openSlotsMap[sId] || 0
              }
            })

          if (matchingOpenServices.length === 0) {
            console.log(`[BROADCAST] Skipping labour ${labor.fullName || labor.phone} - does not offer any open contractor services`)
            auditSet(labor._id, 'EXCLUDED', 'Does not offer any open contractor service')
            return
          }

          const servicesPayload = matchingOpenServices

          // Show highest earning as the headline earnings figure
          const bestEarning = servicesPayload.reduce((max, s) => Math.max(max, s.estimatedEarnings), 0)
          const mappedMaterials = collectUniqueMappedMaterials(
            mappedMaterialsByService,
            servicesPayload.map((s) => s.serviceId)
          )

          import('../socket.js').then(({ emitToUser }) => {
            console.log(`[BROADCAST] Emitting BOOKING_RECEIVED to labour ${labor.fullName || labor.phone} (${labor._id}) for contractor booking ${booking._id}, earnings=₹${bestEarning}`)
            emitToUser(labor._id, 'BOOKING_RECEIVED', {
              bookingId: booking._id,
              type: booking.type || 'SCHEDULED',
              customerName: booking.userId?.fullName || 'Customer',
              serviceName: servicesPayload.length === 1 ? servicesPayload[0].name : 'Multiple Services',
              services: servicesPayload,
              mappedMaterials,
              isContractorBooking: true,
              requiresServiceSelection: servicesPayload.length > 1,
              date: booking.scheduledAt || booking.createdAt,
              time: String(booking.type || '').toUpperCase() === 'SCHEDULED' ? (booking.timeSlot || 'Earliest available') : 'Earliest available',
              duration: bookingHours,
              customerLocation: booking.address?.locationText || 'Service Location',
              approximateDistance: labor.approximateDistance,
              estimatedEarnings: bestEarning,
              bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
              totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              timeoutMs: BROADCAST_TIMEOUT_MS
            })
          })

          sendNotificationToUser(labor._id, {
            title: booking.type === 'SCHEDULED' ? 'New Scheduled Job Offer! ⏰' : 'New Booking Received! ⚡',
            body: `New ${servicesPayload.length === 1 ? servicesPayload[0].name : 'Multiple Services'} job available near you. Estimated earnings: ₹${bestEarning}`,
            isBookingOffer: true,
            data: {
              type: 'NEW_BOOKING',
              bookingId: String(booking._id),
              serviceProviderId: String(labor._id),
              providerId: String(labor._id),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              eventId: `evt_${booking._id}_${labor._id}_${Date.now()}`,
              notificationId: `notif_${booking._id}_${labor._id}_${Date.now()}`,
              createdAt: String(booking.createdAt || Date.now()),
              timestamp: String(Date.now()),
              channelId: 'new_booking_alerts_v2',
              sound: 'alert',
              link: `/serviceprovider?incoming_booking=${booking._id}`,
              isBookingAlert: 'true',
            },
          })

          // Create In-App Notification record for Labour Notification feed
          const isContractorScheduled = booking.type === 'SCHEDULED' || booking.type === 'scheduled'
          const contractorNotifTitle = isContractorScheduled ? 'New Scheduled Job Offer! ⏰' : 'New Job Offer! ⚡'
          const contractorNotifBody = isContractorScheduled
            ? `New ${servicesPayload.length === 1 ? servicesPayload[0].name : 'Multiple Services'} appointment scheduled for ${booking.timeSlot || 'Scheduled Time'}. Estimated earnings: ₹${bestEarning}. Tap to accept!`
            : `New ${servicesPayload.length === 1 ? servicesPayload[0].name : 'Multiple Services'} job available near you. Estimated earnings: ₹${bestEarning}`

          import('../models/InAppNotification.js').then(({ InAppNotification }) => {
            InAppNotification.create({
              userId: labor._id,
              title: contractorNotifTitle,
              body: contractorNotifBody,
              type: 'BOOKING_STATUS',
              bookingId: booking._id,
              deliveryStatus: 'SENT',
              metadata: {
                bookingId: booking._id,
                bookingType: booking.type,
                scheduledAt: booking.scheduledAt,
                timeSlot: booking.timeSlot,
                earnings: bestEarning,
                link: `/serviceprovider`,
              }
            }).then((inAppRecord) => {
              import('../socket.js').then(({ emitToUser }) => {
                emitToUser(labor._id, 'NEW_IN_APP_NOTIFICATION', inAppRecord)
              }).catch(err => console.error(err))
            }).catch(err => console.error('[InAppNotification Create Error]', err))
          }).catch(err => console.error(err))
        } else {
          // Single-service / package booking: Validate provider actually offers this service
          const laborSubcatIds = (labor.labourProfile?.subcategoryIds || []).map(id => String(id))
          const laborCatIds = (labor.labourProfile?.categoryIds || []).map(id => String(id))

          let offersService = false
          if (booking.packageBooking?.isPackage && Array.isArray(booking.packageBooking.inclusions)) {
            offersService = providerOffersPackage(labor.labourProfile, packageScope, booking.packageBooking.inclusions)
              || Boolean(laborServiceIds.length === 0 && booking.subcategoryId && laborSubcatIds.includes(String(booking.subcategoryId)))
          } else if (booking.serviceId) {
            offersService = laborServiceIds.length > 0
              ? laborServiceIds.includes(String(booking.serviceId))
              : (booking.subcategoryId && laborSubcatIds.includes(String(booking.subcategoryId)))
          } else if (booking.subcategoryId) {
            offersService = laborSubcatIds.includes(String(booking.subcategoryId))
          }

          if (!offersService) {
            console.log(`[BROADCAST] Skipping labour ${labor.fullName || labor.phone} (${labor._id}) - does not offer service "${singleServiceName}" (${booking.serviceId})`)
            auditSet(labor._id, 'EXCLUDED', `Does not offer the service "${singleServiceName}"`)
            return
          }

          const singleShare = Math.round(getBookingLabourPool(booking))
          const singleQty = booking.quantity || 1
          // Real duration of the service/sub-service that was booked (not a fixed 60 mins)
          const singleDurationMins = resolvedSingleUnitDurationMins
            ? resolvedSingleUnitDurationMins * singleQty
            : (booking.totalDurationMins || Math.round(bookingHours * 60))
          const formattedSingleDuration = formatDurationHuman(singleDurationMins)
          const mappedMaterials = collectUniqueMappedMaterials(mappedMaterialsByService, allBookingServiceIds)

          import('../socket.js').then(({ emitToUser }) => {
            console.log(`[BROADCAST] Emitting BOOKING_RECEIVED to labour ${labor.fullName || labor.phone} (${labor._id}) for single-service booking ${booking._id}, service=${singleServiceName}, earnings=₹${singleShare}`)
            emitToUser(labor._id, 'BOOKING_RECEIVED', {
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
              isPackage: Boolean(booking.packageBooking?.isPackage),
              packageName: booking.packageBooking?.packageName || (booking.packageBooking?.isPackage ? singleServiceName : undefined),
              packageDescription: booking.packageBooking?.snapshot?.description || booking.packageBooking?.snapshot?.shortDescription || (booking.packageBooking?.isPackage ? singleServiceDetail : undefined),
              packagePrice: booking.packageBooking?.packagePrice || (booking.packageBooking?.isPackage ? (booking.totalAmount || 0) : undefined),
              packageOriginalPrice: booking.packageBooking?.originalPrice || undefined,
              packageBadge: booking.packageBooking?.snapshot?.badge || undefined,
              packageDuration: booking.packageBooking?.snapshot?.estimatedDurationMins || (booking.packageBooking?.isPackage ? (bookingHours * 60) : undefined),
              packageInclusions: booking.packageBooking?.isPackage ? (booking.packageBooking.inclusions || []).map(inc => ({
                serviceId: inc.serviceId,
                name: inc.name,
                brand: inc.brand || '',
                quantity: inc.quantity || 1,
                duration: inc.duration || '',
                description: inc.description || ''
              })) : undefined,
              date: booking.scheduledAt || booking.createdAt,
              time: String(booking.type || '').toUpperCase() === 'SCHEDULED' ? (booking.timeSlot || 'Earliest available') : 'Earliest available',
              duration: bookingHours,
              customerLocation: booking.address?.locationText || 'Service Location',
              approximateDistance: labor.approximateDistance,
              estimatedEarnings: singleShare,
              bookingAmount: Number(booking.totalAmount || booking.basePrice || 0),
              totalAmount: Number(booking.totalAmount || booking.basePrice || 0),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              timeoutMs: BROADCAST_TIMEOUT_MS
            })
          })

          console.log(`[FLOW: 2_DISPATCH_PROVIDER_PUSH] Sending flash broadcast offer to provider ${labor.fullName || labor.phone} (${labor._id}) for booking #${String(booking._id).slice(-6)} (earnings=₹${singleShare})`)
          sendNotificationToUser(labor._id, {
            title: booking.packageBooking?.isPackage
              ? `New Package Booking: ${booking.packageBooking.packageName}! 📦`
              : (booking.type === 'SCHEDULED' ? 'New Scheduled Job Offer! ⏰' : 'New Booking Received! ⚡'),
            body: booking.packageBooking?.isPackage
              ? `Package deal with ${booking.packageBooking.inclusions?.length || 0} services. Package price: ₹${booking.packageBooking.packagePrice}. Your earnings: ₹${singleShare}`
              : `New ${singleServiceName}${singleQty > 1 ? ` (Qty: ${singleQty})` : ''} job · ~${formattedSingleDuration} available near you. Estimated earnings: ₹${singleShare}`,
            isBookingOffer: true,
            data: {
              type: 'NEW_BOOKING',
              bookingId: String(booking._id),
              notes: booking.notes || '',
              userInstructions: booking.notes || '',
              serviceProviderId: String(labor._id),
              providerId: String(labor._id),
              eventId: `evt_${booking._id}_${labor._id}_${Date.now()}`,
              notificationId: `notif_${booking._id}_${labor._id}_${Date.now()}`,
              createdAt: String(booking.createdAt || Date.now()),
              timestamp: String(Date.now()),
              channelId: 'new_booking_alerts_v2',
              sound: 'alert',
              link: `/serviceprovider?incoming_booking=${booking._id}`,
              isBookingAlert: 'true',
            },
          })

          // Create In-App Notification record for Labour Notification feed
          const isSingleScheduled = booking.type === 'SCHEDULED' || booking.type === 'scheduled'
          const singleNotifTitle = booking.packageBooking?.isPackage
            ? `New Package Booking: ${booking.packageBooking.packageName}! 📦`
            : (isSingleScheduled ? 'New Scheduled Job Offer! ⏰' : 'New Job Offer! ⚡')
          const singleNotifBody = booking.packageBooking?.isPackage
            ? `${isSingleScheduled ? `Package appointment for ${booking.timeSlot || 'Scheduled Time'}` : 'Instant package job available near you'}. Includes ${booking.packageBooking.inclusions?.length || 0} services. Estimated earnings: ₹${singleShare}. Tap to accept!`
            : (isSingleScheduled
              ? `New ${singleServiceName} appointment scheduled for ${booking.timeSlot || 'Scheduled Time'}. Estimated earnings: ₹${singleShare}. Tap to accept!`
              : `New ${singleServiceName} job available near you. Estimated earnings: ₹${singleShare}`)

          import('../models/InAppNotification.js').then(({ InAppNotification }) => {
            InAppNotification.create({
              userId: labor._id,
              title: singleNotifTitle,
              body: singleNotifBody,
              type: 'BOOKING_STATUS',
              bookingId: booking._id,
              deliveryStatus: 'SENT',
              metadata: {
                bookingId: booking._id,
                bookingType: booking.type,
                isPackage: Boolean(booking.packageBooking?.isPackage),
                packageName: booking.packageBooking?.packageName,
                packagePrice: booking.packageBooking?.packagePrice,
                packageInclusions: booking.packageBooking?.inclusions || [],
                packageDescription: booking.packageBooking?.snapshot?.description || booking.packageBooking?.snapshot?.shortDescription,
                scheduledAt: booking.scheduledAt,
                timeSlot: booking.timeSlot,
                earnings: singleShare,
                link: `/serviceprovider`,
              }
            }).then((inAppRecord) => {
              import('../socket.js').then(({ emitToUser }) => {
                emitToUser(labor._id, 'NEW_IN_APP_NOTIFICATION', inAppRecord)
              }).catch(err => console.error(err))
            }).catch(err => console.error('[InAppNotification Create Error]', err))
          }).catch(err => console.error(err))
        }

        auditSet(labor._id, 'SENT', 'Offer sent', { distanceKm: labor.approximateDistance })

        // Count this as an offer on the provider's active subscription (accepted bookings are counted on accept)
        incrementActiveSubscriptionStats(labor._id, { bookingOpportunitiesOffered: 1 })

        laborUpdates.push(
          User.findByIdAndUpdate(labor._id, {
            $inc: { 'labourProfile.lifetimeBroadcastsReceived': 1 }
          }).exec()
        )
      })

      persistAudit()

      Promise.all(laborUpdates).catch(err => console.error('Failed to update lifetime received', err))
    })
  }).catch(err => console.error('Failed to load socket emitter:', err))

  // Set timeout to expire broadcast if no one accepts
  setTimeout(async () => {
    const currentBooking = await Booking.findById(booking._id)
    // A newer search cycle (customer pressed "Search again") owns this booking now: leave it alone
    if (currentBooking?.broadcastStartedAt && currentBooking.broadcastStartedAt.getTime() !== cycleStartedAtMs) return
    if (currentBooking && currentBooking.status === 'BROADCASTING') {
      if (currentBooking.acceptedLabourIds && currentBooking.acceptedLabourIds.length > 0) {
        // Partially accepted, but timeout reached. Let's just finalize the partial match.
        currentBooking.status = 'ACCEPTED'
        await currentBooking.save()
        console.log(`Booking ${booking._id} EXPIRED with partial acceptance (${currentBooking.acceptedLabourIds.length}/${currentBooking.quantity || 1}).`)

        import('../socket.js').then(({ emitToUser, getIo }) => {
          emitToUser(currentBooking.userId, 'BOOKING_ACCEPTED', { bookingId: currentBooking._id, partial: true, acceptedCount: currentBooking.acceptedLabourIds.length })

          const io = getIo()
          if (io) {
            io.emit('BOOKING_EXPIRED', { bookingId: currentBooking._id })
          }
        }).catch(err => console.error(err))
      } else {
        currentBooking.status = 'FAILED'
        await currentBooking.save()
        console.log(`Booking ${booking._id} EXPIRED without acceptance.`)

        // Notify customer
        import('../socket.js').then(({ emitToUser }) => {
          emitToUser(currentBooking.userId, 'BOOKING_FAILED', { bookingId: currentBooking._id, reason: 'Expired' })

          // Notify laborers that it expired
          eligibleLaborers.forEach(labor => {
            emitToUser(labor._id, 'BOOKING_EXPIRED', { bookingId: currentBooking._id })
          })
        }).catch(err => console.error(err))
      }
    }
  }, BROADCAST_TIMEOUT_MS)
}

async function markBookingFailed(booking, reason) {
  booking.status = 'FAILED'
  await booking.save()
  console.log(`Booking ${booking._id} FAILED: ${reason}`)
  import('../socket.js').then(({ emitToUser }) => {
    emitToUser(booking.userId, 'BOOKING_FAILED', { bookingId: booking._id, reason })
  }).catch(err => console.error(err))
}
