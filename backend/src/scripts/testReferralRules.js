/**
 * Tests for the referral rules and the server-side bill calculation.
 * No database, network or installed packages needed:  node src/scripts/testReferralRules.js
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkReferralBooking,
  decideReferral,
  isOrderSuccessful,
  isOrderUndone,
  lockedReferralAmount,
  providerIdsOf,
  referralOrderValue,
  referralProgramFor,
} from '../utils/referralRules.js'
import { getBookingAmountDue } from '../utils/bookingAmountDue.js'

const REFERRER = 'referrer'
const REFEREE = 'referee'
const PROVIDER = 'provider'
const at = (day, minute = 0) => new Date(Date.UTC(2026, 0, day, 10, minute))

const referral = (over = {}) => ({
  referrerId: REFERRER,
  refereeId: REFEREE,
  program: 'C2C',
  createdAt: at(1),
  expiresAt: at(31),
  rulesSnapshot: { minOrderAmount: 500, requiredOrders: 1, paymentMethods: ['CASH', 'ONLINE'], blockSameParty: true },
  ...over,
})

const booking = (over = {}) => ({
  _id: 'b1',
  userId: REFEREE,
  laborId: PROVIDER,
  status: 'COMPLETED',
  paymentStatus: 'PAID',
  paymentMethod: 'ONLINE',
  basePrice: 1000,
  createdAt: at(2),
  startedAt: at(3, 0),
  completedAt: at(3, 45),
  completedBy: { role: 'PROVIDER' },
  ...over,
})

const check = (b, r = referral()) => checkReferralBooking({ booking: b, referral: r })

test('program is read from the two roles', () => {
  assert.equal(referralProgramFor('customer', 'customer'), 'C2C')
  assert.equal(referralProgramFor('labour', 'contractor'), 'P2P')
  assert.equal(referralProgramFor('contractor', 'customer'), 'P2C')
  assert.equal(referralProgramFor('admin', 'customer'), null)
})

test('a completed and paid order qualifies', () => {
  assert.deepEqual(check(booking()), { ok: true, reason: null, flags: [] })
})

test('nothing qualifies unless the order is both completed and paid', () => {
  assert.equal(check(booking({ status: 'STARTED' })).reason, 'ORDER_NOT_COMPLETED')
  assert.equal(check(booking({ status: 'PARTIALLY_COMPLETED' })).reason, 'ORDER_NOT_COMPLETED')
  assert.equal(check(booking({ status: 'CANCELLED' })).reason, 'ORDER_NOT_COMPLETED')
  assert.equal(check(booking({ paymentStatus: 'PENDING' })).reason, 'ORDER_NOT_PAID')
  assert.equal(check(booking({ paymentShortfall: 200 })).reason, 'PAYMENT_SHORT')
})

test('window, minimum value and payment method are enforced', () => {
  assert.equal(check(booking({ createdAt: new Date(Date.UTC(2025, 11, 1)) })).reason, 'ORDER_BEFORE_REFERRAL')
  assert.equal(check(booking({ createdAt: new Date(Date.UTC(2026, 2, 1)) })).reason, 'ORDER_AFTER_EXPIRY')
  assert.equal(check(booking({ basePrice: 499 })).reason, 'BELOW_MINIMUM_ORDER')
  assert.equal(check(booking({ paymentMethod: 'WALLET' })).reason, 'PAYMENT_METHOD_NOT_ELIGIBLE')
})

test('cancelled items do not count towards the minimum order', () => {
  const multi = booking({
    basePrice: 900,
    multiServiceBooking: {
      isMultiService: true,
      items: [
        { status: 'COMPLETED', itemTotal: 300 },
        { status: 'CANCELLED', itemTotal: 600 },
      ],
    },
  })
  assert.equal(referralOrderValue(multi), 300)
  assert.equal(check(multi).reason, 'BELOW_MINIMUM_ORDER')
})

test('self-dealing is blocked', () => {
  assert.equal(check(booking({ laborId: REFEREE })).reason, 'SELF_DEALING')
  const p2c = referral({ program: 'P2C' })
  assert.equal(check(booking({ laborId: REFERRER }), p2c).reason, 'SELF_DEALING')
  const relaxed = referral({ program: 'P2C', rulesSnapshot: { blockSameParty: false } })
  assert.equal(check(booking({ laborId: REFERRER }), relaxed).ok, true)
  assert.equal(check(booking({ userId: 'someone-else' })).reason, 'REFEREE_NOT_CUSTOMER')
})

test('a referred provider counts only for work they completed', () => {
  const p2p = referral({ program: 'P2P' })
  const team = (status) =>
    booking({
      userId: 'cust',
      laborId: undefined,
      assignments: [
        { labourId: REFEREE, status, startedAt: at(3), completedAt: at(3, 40) },
        { labourId: 'other', status: 'COMPLETED' },
      ],
    })
  assert.equal(check(team('COMPLETED'), p2p).ok, true)
  assert.equal(check(team('CANCELLED'), p2p).reason, 'REFEREE_DID_NOT_PERFORM')
  assert.equal(check(booking({ userId: REFERRER, laborId: REFEREE }), p2p).reason, 'SELF_DEALING')
  assert.deepEqual(providerIdsOf(team('CANCELLED')), ['other'])
})

test('weak evidence is flagged for review', () => {
  assert.deepEqual(check(booking({ completedBy: undefined })).flags, ['COMPLETION_NOT_VERIFIED'])
  assert.deepEqual(check(booking({ paymentMethod: 'CASH', cashConfirmedBy: { role: 'CUSTOMER' } })).flags, [
    'CASH_NOT_CONFIRMED_BY_PROVIDER',
  ])
  assert.deepEqual(check(booking({ paymentMethod: 'CASH', cashConfirmedBy: { role: 'PROVIDER' } })).flags, [])
  assert.deepEqual(check(booking({ completedAt: at(3, 2) })).flags, ['COMPLETED_TOO_FAST'])
})

test('a cancelled first order does not use up the chance', () => {
  const bookings = [booking({ _id: 'first', status: 'CANCELLED' }), booking({ _id: 'second', createdAt: at(4) })]
  assert.deepEqual(decideReferral({ bookings, referral: referral() }), {
    decision: 'QUALIFY',
    bookingIds: ['second'],
    flags: [],
  })
})

test('required order count, review and admin approval', () => {
  const two = referral({ rulesSnapshot: { requiredOrders: 2 } })
  assert.equal(decideReferral({ bookings: [booking()], referral: two }).decision, 'WAIT')

  const flagged = [booking({ completedBy: undefined })]
  assert.equal(decideReferral({ bookings: flagged, referral: referral() }).decision, 'REVIEW')
  assert.equal(decideReferral({ bookings: flagged, referral: referral({ reviewApproved: true }) }).decision, 'QUALIFY')
  assert.equal(
    decideReferral({ bookings: [booking()], referral: referral(), referralFlags: ['SHARED_DEVICE'] }).decision,
    'REVIEW',
  )
  // Approval never pays an order that is not completed and paid
  const unpaid = [booking({ paymentStatus: 'PENDING' })]
  assert.equal(decideReferral({ bookings: unpaid, referral: referral({ reviewApproved: true }) }).decision, 'WAIT')
})

test('successful and undone orders', () => {
  assert.equal(isOrderSuccessful(booking()), true)
  assert.equal(isOrderSuccessful(null), false)
  assert.equal(isOrderUndone(null), true)
  assert.equal(isOrderUndone(booking({ status: 'REFUNDED' })), true)
  assert.equal(isOrderUndone(booking()), false)
})

test('referral money is used by platform charges before it stops being locked', () => {
  const tx = (minute, context, amount, over = {}) => ({ context, amount, type: 'DEBIT', createdAt: at(1, minute), ...over })
  assert.equal(lockedReferralAmount([tx(1, 'REFERRAL_BONUS', 200, { type: 'CREDIT' })]), 200)
  assert.equal(
    lockedReferralAmount([
      tx(0, 'PENALTY', 500), // before the reward: no effect
      tx(1, 'REFERRAL_BONUS', 200, { type: 'CREDIT' }),
      tx(2, 'CASH_BOOKING_SETTLEMENT', 90, { chargesBreakdown: { totalDeducted: 50 } }),
      tx(3, 'PENALTY', 30),
      tx(4, 'WITHDRAWAL', 100),
    ]),
    120,
  )
  assert.equal(
    lockedReferralAmount([tx(1, 'REFERRAL_BONUS', 100, { type: 'CREDIT' }), tx(2, 'REFERRAL_REVERSAL', 100)]),
    0,
  )
})

test('the bill is computed on the server', () => {
  assert.equal(getBookingAmountDue({ totalAmount: 750 }), 750)
  const contractor = {
    basePrice: 1000,
    platformFee: 50,
    taxes: 100,
    totalAmount: 1150,
    hours: 1,
    contractorInfo: { services: [{ serviceId: 's1', quantity: 2, price: 500 }] },
    assignments: [
      { serviceId: 's1', status: 'COMPLETED' },
      { serviceId: 's1', status: 'ACCEPTED' },
    ],
  }
  assert.equal(getBookingAmountDue(contractor), 600) // 500 + 50 fee + half the tax
})
