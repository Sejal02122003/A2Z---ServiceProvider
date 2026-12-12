import dotenv from 'dotenv'
import mongoose from 'mongoose'
import { Booking } from '../models/Booking.js'
import { User } from '../models/User.js'
import { LabourService } from '../models/LabourService.js'
import { VendorPenalty } from '../models/VendorPenalty.js'
import { startBroadcastCycle } from '../services/broadcastService.js'
import { releaseVendorAndRebroadcast } from '../services/penaltyService.js'

dotenv.config()

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function run() {
  await mongoose.connect(process.env.MONGODB_URI)
  console.log('\n======================================================')
  console.log('   TWO-STAGE SCHEDULED BOOKING CONFIRMATION — TEST')
  console.log('======================================================\n')

  const customer = await User.findOne({ phone: '7828889678' }).lean()
  const labour = await User.findOne({ phone: '9294853225' }).lean()
  const testService = await LabourService.findOne({ isActive: true }).lean()

  if (!customer || !labour || !testService) {
    console.error('Missing test fixtures (customer/labour/service). Aborting.')
    await mongoose.disconnect()
    return
  }
  console.log(`[SETUP] Customer: ${customer.fullName} (${customer._id})`)
  console.log(`[SETUP] Labour:   ${labour.fullName} (${labour._id})`)
  console.log(`[SETUP] Service:  ${testService.name} (${testService._id})\n`)

  const baseBookingData = {
    userId: customer._id,
    subcategoryId: testService.subcategoryId,
    serviceId: testService._id,
    address: {
      locationText: 'Corporate House, Indore',
      coordinates: { type: 'Point', coordinates: [75.871877, 22.717629] },
    },
    basePrice: 200,
    platformFee: 49,
    laborShare: 150,
    paymentMethod: 'CASH',
    totalAmount: 249,
  }

  let allPassed = true

  // -----------------------------------------------------------------------
  // TEST A: Soft-offer expiry for a far-out SCHEDULED booking reverts to
  // CREATED (not FAILED), and stamps lastSoftBroadcastAt.
  // -----------------------------------------------------------------------
  console.log('------------------------------------------------------')
  console.log('TEST A: Soft-offer expiry reverts to CREATED, not FAILED')
  console.log('------------------------------------------------------')

  const threeDaysLater = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  const bookingA = await Booking.create({
    ...baseBookingData,
    type: 'SCHEDULED',
    scheduledAt: threeDaysLater,
    timeSlot: '10:00 AM',
    status: 'CREATED',
  })
  console.log(`[TEST A] Booking created: ${bookingA._id} (scheduled 3 days out)`)

  await startBroadcastCycle(bookingA._id, { timeoutMs: 1500, isSoftOffer: true })

  const midWay = await Booking.findById(bookingA._id).lean()
  console.log(`[TEST A] Immediately after soft broadcast start: status=${midWay.status}, lastSoftBroadcastAt=${midWay.lastSoftBroadcastAt}`)

  console.log('[TEST A] Waiting for the 1.5s soft-offer window to expire...')
  await sleep(2200)

  const afterExpiry = await Booking.findById(bookingA._id).lean()
  console.log(`[TEST A RESULT] status=${afterExpiry.status}, lastSoftBroadcastAt=${afterExpiry.lastSoftBroadcastAt}`)

  if (afterExpiry.status === 'CREATED' && afterExpiry.lastSoftBroadcastAt) {
    console.log('>>> TEST A PASSED: soft offer expired back to CREATED (requeued), not FAILED.\n')
  } else {
    console.error(`>>> TEST A FAILED: expected status=CREATED with lastSoftBroadcastAt set, got status=${afterExpiry.status}\n`)
    allPassed = false
  }

  await Booking.findByIdAndDelete(bookingA._id)

  // -----------------------------------------------------------------------
  // TEST B: Reconfirmation timeout releases the vendor (no penalty) and
  // re-broadcasts, instead of leaving the booking stuck on a drop-out.
  // -----------------------------------------------------------------------
  console.log('------------------------------------------------------')
  console.log('TEST B: Reconfirmation timeout -> release + rebroadcast, no penalty')
  console.log('------------------------------------------------------')

  const twoHoursLater = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const bookingB = await Booking.create({
    ...baseBookingData,
    type: 'SCHEDULED',
    scheduledAt: twoHoursLater,
    timeSlot: '12:00 PM',
    status: 'ACCEPTED',
    acceptedLabourId: labour._id,
    laborId: labour._id,
    reconfirmation: {
      status: 'PENDING',
      requestedAt: new Date(Date.now() - 10 * 60 * 1000),
      deadlineAt: new Date(Date.now() - 60 * 1000), // already expired
    },
  })
  console.log(`[TEST B] Booking created: ${bookingB._id}, status=ACCEPTED, vendor=${labour._id}, reconfirmation=PENDING (expired deadline)`)

  const penaltyCountBefore = await VendorPenalty.countDocuments({ bookingId: bookingB._id })

  const result = await releaseVendorAndRebroadcast(bookingB._id, labour._id, { reason: 'TEST: Reconfirmation not received in time' })
  console.log(`[TEST B] releaseVendorAndRebroadcast() returned: released=${result.released}`)

  // Give the fire-and-forget startBroadcastCycle a moment to flip CREATED -> BROADCASTING
  await sleep(1500)

  const afterRelease = await Booking.findById(bookingB._id).lean()
  const penaltyCountAfter = await VendorPenalty.countDocuments({ bookingId: bookingB._id })

  console.log(`[TEST B RESULT] status=${afterRelease.status}, acceptedLabourId=${afterRelease.acceptedLabourId}, laborId=${afterRelease.laborId}, rejectedBy=${JSON.stringify(afterRelease.rejectedBy)}`)
  console.log(`[TEST B RESULT] VendorPenalty records for this booking: before=${penaltyCountBefore}, after=${penaltyCountAfter}`)

  const vendorCleared = !afterRelease.acceptedLabourId && !afterRelease.laborId
  const vendorRejectedListed = (afterRelease.rejectedBy || []).some((id) => String(id) === String(labour._id))
  const statusMovedOn = ['CREATED', 'BROADCASTING'].includes(afterRelease.status)
  const noPenaltyCharged = penaltyCountAfter === penaltyCountBefore

  if (result.released && vendorCleared && vendorRejectedListed && statusMovedOn && noPenaltyCharged) {
    console.log('>>> TEST B PASSED: vendor released and re-broadcast triggered with no bounce penalty.\n')
  } else {
    console.error('>>> TEST B FAILED.\n')
    allPassed = false
  }

  // Stop the async broadcast cycle's pending timers from firing later against a deleted doc,
  // and clean up.
  await Booking.findByIdAndDelete(bookingB._id)

  console.log('======================================================')
  console.log(allPassed ? '   ALL TWO-STAGE CONFIRMATION TESTS PASSED' : '   SOME TESTS FAILED — see output above')
  console.log('======================================================\n')

  await mongoose.disconnect()
  process.exit(allPassed ? 0 : 1)
}

run().catch((err) => {
  console.error('Test script crashed:', err)
  process.exit(1)
})
