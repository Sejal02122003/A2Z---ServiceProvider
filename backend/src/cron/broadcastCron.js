import cron from 'node-cron'
import { Booking } from '../models/Booking.js'
import { WorkforceRequest } from '../models/WorkforceRequest.js'
import { startBroadcastCycle } from '../services/broadcastService.js'
import { releaseVendorAndRebroadcast } from '../services/penaltyService.js'
import { emitToUser } from '../socket.js'
import { User } from '../models/User.js'
import { SystemSetting } from '../models/SystemSetting.js'
import { InAppNotification } from '../models/InAppNotification.js'
import { sendNotificationToUser } from '../utils/pushNotificationHelper.js'

export function initBroadcastCron() {
  console.log('[CRON] Scheduled Broadcast Cron initialized (running every 60s).')

  // Run every minute
  cron.schedule('* * * * *', async () => {
    try {
      const now = new Date()
      const nowIST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'medium' }).format(now)

      // Clean up stuck BROADCASTING bookings
      // If a booking has been BROADCASTING for more than 10 minutes, mark as FAILED
      const tenMinsAgo = new Date(now.getTime() - 10 * 60 * 1000)
      const stuckRes = await Booking.updateMany(
        { status: 'BROADCASTING', updatedAt: { $lt: tenMinsAgo } },
        { $set: { status: 'FAILED' } }
      )
      if (stuckRes.modifiedCount > 0) {
        console.log(`[CRON ${nowIST}] Cleaned up ${stuckRes.modifiedCount} stuck BROADCASTING bookings to FAILED`)
      }

      // Admin-configurable lead time (SystemSetting.broadcastLeadMinutes, default 65) gives a buffer
      // so the broadcast reliably triggers before or exactly at the job's start time
      const settings = await SystemSetting.findOne({ configKey: 'master_config' }).lean()
      const broadcastLeadMinutes = Number(settings?.broadcastLeadMinutes) > 0 ? Number(settings.broadcastLeadMinutes) : 65
      const leadWindowFromNow = new Date(now.getTime() + broadcastLeadMinutes * 60 * 1000)
      const twelveHoursAgo = new Date(now.getTime() - 12 * 60 * 60 * 1000)

      // Find all scheduled bookings that are in CREATED status
      // where the scheduledAt is <= exactly the lead window from now, but > 12 hours ago
      const bookingsToBroadcast = await Booking.find({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        status: { $in: ['CREATED', 'created'] },
        scheduledAt: {
          $lte: leadWindowFromNow,
          $gt: twelveHoursAgo
        }
      })

      // Count any future scheduled bookings still waiting (> lead window away)
      const futureWaitingCount = await Booking.countDocuments({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        status: { $in: ['CREATED', 'created'] },
        scheduledAt: { $gt: leadWindowFromNow }
      })

      const broadcastingCount = await Booking.countDocuments({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        status: { $in: ['BROADCASTING', 'broadcasting'] }
      })

      console.log(`[CRON ${nowIST}] Broadcast Check: ${bookingsToBroadcast.length} booking(s) due (<= ${broadcastLeadMinutes}m away), ${futureWaitingCount} future booking(s) queued (${broadcastingCount} active BROADCASTING)`)

      for (const booking of bookingsToBroadcast) {
        const schedIST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(booking.scheduledAt))
        const minsLeft = Math.round((new Date(booking.scheduledAt).getTime() - now.getTime()) / 60000)
        console.log(`[CRON] >>> Triggering broadcast for booking ${booking._id}: scheduled for ${schedIST} (${minsLeft} mins from now), slot: "${booking.timeSlot}"`)
        
        // The broadcast service will change status to BROADCASTING internally
        await startBroadcastCycle(booking._id).catch(err => {
          console.error(`[CRON] Failed to broadcast booking ${booking._id}:`, err)
        })
      }

      // --- Soft-offer retries for far-out SCHEDULED bookings (Stage 1 early match) ---
      // These stayed CREATED after an earlier soft pass found no one free yet. Retry periodically
      // instead of waiting silently until the normal lead window near the job date.
      const earlyOfferTimeoutMinutes = Number(settings?.earlyOfferTimeoutMinutes) > 0 ? Number(settings.earlyOfferTimeoutMinutes) : 10
      const earlyOfferRetryIntervalHours = Number(settings?.earlyOfferRetryIntervalHours) > 0 ? Number(settings.earlyOfferRetryIntervalHours) : 6
      const retryCutoff = new Date(now.getTime() - earlyOfferRetryIntervalHours * 60 * 60 * 1000)

      const softOfferCandidates = await Booking.find({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        status: { $in: ['CREATED', 'created'] },
        scheduledAt: { $gt: leadWindowFromNow },
        $or: [
          { lastSoftBroadcastAt: { $exists: false } },
          { lastSoftBroadcastAt: { $lte: retryCutoff } },
        ],
      })

      for (const booking of softOfferCandidates) {
        console.log(`[CRON] >>> Retrying soft offer for far-out booking ${booking._id} (${earlyOfferTimeoutMinutes}m window)`)
        await startBroadcastCycle(booking._id, { timeoutMs: earlyOfferTimeoutMinutes * 60 * 1000, isSoftOffer: true }).catch(err => {
          console.error(`[CRON] Failed soft-offer retry for booking ${booking._id}:`, err)
        })
      }

      // --- Stage 2: Reconfirmation check-ins before the job ---
      const reconfirmLeadHours = Number(settings?.reconfirmLeadHours) > 0 ? Number(settings.reconfirmLeadHours) : 24
      const reconfirmResponseWindowHours = Number(settings?.reconfirmResponseWindowHours) > 0 ? Number(settings.reconfirmResponseWindowHours) : 3
      const reconfirmLeadCutoff = new Date(now.getTime() + reconfirmLeadHours * 60 * 60 * 1000)

      const bookingsToReconfirm = await Booking.find({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        status: { $in: ['ACCEPTED', 'ASSIGNED'] },
        // $nin (not exact-match 'NOT_REQUIRED') so bookings accepted before this field existed —
        // which have no reconfirmation.status stored at all — are still picked up.
        'reconfirmation.status': { $nin: ['PENDING', 'CONFIRMED', 'EXPIRED'] },
        scheduledAt: { $lte: reconfirmLeadCutoff, $gt: now },
      })

      for (const booking of bookingsToReconfirm) {
        const vendorId = booking.acceptedLabourId || booking.laborId
        if (!vendorId) continue

        const deadlineAt = new Date(now.getTime() + reconfirmResponseWindowHours * 60 * 60 * 1000)
        booking.reconfirmation = {
          status: 'PENDING',
          requestedAt: now,
          deadlineAt,
        }
        await booking.save()

        const schedIST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(booking.scheduledAt))
        console.log(`[CRON] >>> Requesting reconfirmation from provider ${vendorId} for booking ${booking._id} (job at ${schedIST}, respond by ${deadlineAt.toISOString()})`)

        const title = 'Please Confirm Your Upcoming Job 📅'
        const body = `You have a scheduled job on ${schedIST}. Please confirm you're still available — reply within ${reconfirmResponseWindowHours} hours.`

        sendNotificationToUser(vendorId, {
          title,
          body,
          link: `/serviceprovider/active-job/${booking._id}`,
          data: {
            type: 'RECONFIRM_REQUIRED',
            bookingId: String(booking._id),
            link: `/serviceprovider/active-job/${booking._id}`,
          },
        }).catch(err => console.warn('[CRON] Reconfirm push error:', err?.message))

        InAppNotification.create({
          userId: vendorId,
          title,
          body,
          type: 'RECONFIRM_REQUIRED',
          bookingId: booking._id,
          deliveryStatus: 'SENT',
          metadata: {
            bookingId: booking._id,
            link: `/serviceprovider/active-job/${booking._id}`,
            deadlineAt,
          },
        }).then((inAppRecord) => {
          emitToUser(vendorId, 'NEW_IN_APP_NOTIFICATION', inAppRecord)
          emitToUser(vendorId, 'RECONFIRM_REQUIRED', { bookingId: booking._id, deadlineAt })
        }).catch(err => console.error('[CRON] Reconfirm in-app notification error:', err))
      }

      // --- Stage 2: Reconfirmation timeout sweep — provider never responded, release & re-broadcast ---
      const expiredReconfirmations = await Booking.find({
        type: { $in: ['SCHEDULED', 'scheduled'] },
        'reconfirmation.status': 'PENDING',
        'reconfirmation.deadlineAt': { $lt: now },
      })

      for (const booking of expiredReconfirmations) {
        const vendorId = booking.acceptedLabourId || booking.laborId

        // If the job already moved past ACCEPTED/ASSIGNED (provider is en route or has started)
        // by the time the deadline hit, proceeding with the job IS the confirmation — don't yank
        // them off an active job just because they never tapped the button.
        if (!['ACCEPTED', 'ASSIGNED'].includes(booking.status)) {
          booking.reconfirmation.status = 'CONFIRMED'
          booking.reconfirmation.confirmedAt = now
          await booking.save()
          continue
        }

        booking.reconfirmation.status = 'EXPIRED'
        await booking.save()

        if (!vendorId) continue

        console.log(`[CRON] >>> Reconfirmation timed out for booking ${booking._id}; releasing provider ${vendorId} and re-broadcasting.`)
        const result = await releaseVendorAndRebroadcast(booking._id, vendorId, { reason: 'Reconfirmation not received in time' })

        if (result.released) {
          emitToUser(booking.userId, 'BOOKING_REBROADCASTING', { bookingId: booking._id, reason: 'Finding a new provider for your booking' })
          sendNotificationToUser(booking.userId, {
            title: 'Finding You a New Service Provider',
            body: 'Your previous provider could not confirm availability. We are finding a new provider for your scheduled booking.',
            data: { type: 'BOOKING_REBROADCASTING', bookingId: String(booking._id) },
          }).catch(err => console.warn('[CRON] Reconfirm-expiry customer push error:', err?.message))
        }
      }

      // --- B2B WorkforceRequest Cron (3 hours before shift) ---
      // 3 hours from now
      const threeHoursFromNow = new Date(now.getTime() + 3 * 60 * 60 * 1000)
      
      // Find all approved B2B requests waiting to be broadcasted to general pool
      const b2bRequests = await WorkforceRequest.find({
        status: 'broadcasted', // Assuming admin set it to broadcasted but it hasn't actually been sent yet
        isSocketEmitted: { $ne: true }, // We need to add this flag to schema or just use it flexibly
        preferredVendorId: { $exists: false } // Only general pool
      })

      for (const req of b2bRequests) {
        if (!req.shiftStart) continue
        
        // Parse shiftStart (e.g. "09:00 AM") and combine with startDate
        const [time, modifier] = req.shiftStart.split(' ')
        let [hours, minutes] = time.split(':')
        hours = parseInt(hours, 10)
        if (hours === 12 && modifier === 'AM') hours = 0
        if (modifier === 'PM' && hours < 12) hours += 12

        const scheduledTime = new Date(req.startDate)
        scheduledTime.setHours(hours, parseInt(minutes, 10), 0, 0)

        // If scheduled time is within 3 hours from now
        if (scheduledTime <= threeHoursFromNow && scheduledTime > now) {
          console.log(`[CRON] Broadcasting B2B Request ${req._id} starting at ${scheduledTime}`)
          
          // Mark as emitted so we don't spam
          req.set('isSocketEmitted', true) // Mongoose will allow this if strict: false, or we should add to schema. Better to just update DB directly.
          await WorkforceRequest.updateOne({ _id: req._id }, { $set: { isSocketEmitted: true } })

          // Find vendors in radius
          let vendors = await User.find({
            role: 'contractor',
            isActive: true,
            'contractorProfile.verificationStatus': 'approved',
            'contractorProfile.isAcceptingRequests': { $ne: false } // Only those accepting requests
          }).lean()

          if (req.siteId) {
             // In a real scenario, we'd get site coordinates and filter by radius.
             // For now, emit to all approved vendors as fallback
          }

          vendors.forEach(vendor => {
            emitToUser(vendor._id, 'B2B_GENERAL_BROADCAST', {
              requestId: req._id,
              lines: req.lines,
              startDate: req.startDate,
              shiftStart: req.shiftStart
            })
          })
        }
      }

    } catch (err) {
      console.error('[CRON] Error running scheduled broadcast cron:', err)
    }
  })

  console.log('Scheduled Broadcast Cron initialized.')
}
