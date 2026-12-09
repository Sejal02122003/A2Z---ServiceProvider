import React, { useState, useEffect, useMemo, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  Trash2,
  Plus,
  Minus,
  Sparkles,
  ShoppingBag,
  Clock,
  MapPin,
  Calendar,
  CreditCard,
  Banknote,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronRight,
  ShieldCheck,
  Tag,
  Wallet as WalletIcon
} from 'lucide-react'
import { useBookingCart } from '../../../context/BookingCartContext.jsx'
import { useAuth } from '../../../hooks/useAuth.js'
import { bookingsApi } from '../../../api/bookingsApi.js'
import { paymentsApi } from '../../../api/paymentsApi.js'
import { readAppUserLocation } from '../../../lib/appUserLocationStorage.js'
import { ensureCoords, LOCATION_NOT_FOUND_MESSAGE } from '../../../lib/geocodeAddress.js'
import { GlassPanel } from '../../../components/ui/GlassPanel.jsx'
import { MinimumBookingAlert } from '../../../components/app/booking/MinimumBookingAlert.jsx'
import { getCategoryImageUrl, onCategoryImgError } from '../../../lib/labourCategoryDisplay.js'
import { SelectAddressSheet } from '../../../components/app/address/SelectAddressSheet.jsx'

const SCHEDULE_SLOTS = [
  { label: '08:00 AM - 11:00 AM', startHour: 8 },
  { label: '11:00 AM - 02:00 PM', startHour: 11 },
  { label: '02:00 PM - 05:00 PM', startHour: 14 },
  { label: '05:00 PM - 08:00 PM', startHour: 17 },
]

function localISODate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** Slots whose start time is still in the future (for today); all slots for later dates; none for past dates. */
function getAvailableSlots(dateStr) {
  const now = new Date()
  const today = localISODate(now)
  if (!dateStr || dateStr < today) return []
  if (dateStr > today) return SCHEDULE_SLOTS
  const nowHours = now.getHours() + now.getMinutes() / 60
  return SCHEDULE_SLOTS.filter((s) => s.startHour > nowHours)
}


function formatDuration(mins) {
  const m = Math.max(1, Math.round(Number(mins) || 45))
  const hrs = Math.floor(m / 60)
  const remainingMins = m % 60
  if (hrs > 0 && remainingMins > 0) {
    return `${hrs} hr ${remainingMins} mins`
  }
  if (hrs > 0 && remainingMins === 0) {
    return `${hrs} hr${hrs > 1 ? 's' : ''}`
  }
  return `${m} mins`
}

export function MultiServiceCartPage() {
  const navigate = useNavigate()
  const { realUser } = useAuth()
  const {
    cartItems,
    cartCount,
    cartTotalDurationMins,
    cartHasSetDuration,
    removeFromCart,
    updateQuantity,
    clearCart,
  } = useBookingCart()

  // Booking settings state
  const [bookingType, setBookingType] = useState('INSTANT')
  const [scheduledDate, setScheduledDate] = useState(() => localISODate(new Date()))
  const [timeSlot, setTimeSlot] = useState('')
  const [notes, setNotes] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('CASH')

  // Only offer slots that start in the future (past slots of today are hidden)
  const availableSlots = useMemo(() => getAvailableSlots(scheduledDate), [scheduledDate])
  useEffect(() => {
    if (timeSlot && !availableSlots.some((s) => s.label === timeSlot)) setTimeSlot('')
  }, [availableSlots, timeSlot])
  const [useWallet, setUseWallet] = useState(false)

  // Address state
  const [locationText, setLocationText] = useState('')
  const [coordinates, setCoordinates] = useState({ lat: null, lng: null })

  // Authoritative calculation state
  const [billData, setBillData] = useState(null)
  const [calcLoading, setCalcLoading] = useState(false)
  const [calcError, setCalcError] = useState('')

  // Submit state
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [bookingSuccessData, setBookingSuccessData] = useState(null)
  const [addressSheetOpen, setAddressSheetOpen] = useState(false)

  // Auto-fill user location / address
  useEffect(() => {
    const saved = readAppUserLocation()
    if (saved?.address) {
      setLocationText(saved.address)
    } else if (realUser?.savedAddress?.text) {
      setLocationText(realUser.savedAddress.text)
    }

    // Coordinates must come from the same source as the address text
    if (saved?.address) {
      setCoordinates({ lat: saved.lat, lng: saved.lng })
    } else if (realUser?.savedAddress?.lat && realUser?.savedAddress?.lng) {
      setCoordinates({ lat: realUser.savedAddress.lat, lng: realUser.savedAddress.lng })
    }
  }, [realUser])

  // Call authoritative backend calculateBill whenever cartItems change
  useEffect(() => {
    if (cartItems.length === 0) {
      setBillData(null)
      return
    }

    let isMounted = true
    setCalcLoading(true)
    setCalcError('')

    const payload = {
      items: cartItems.map((it) => ({
        serviceId: it.serviceId,
        subServiceId: it.subServiceId || undefined,
        quantity: it.quantity || 1,
        hours: it.hours || 1,
      })),
      lat: coordinates.lat || undefined,
      lng: coordinates.lng || undefined,
      useWallet,
    }

    bookingsApi
      .calculateBill(payload)
      .then((res) => {
        if (!isMounted) return
        setBillData(res.data)
      })
      .catch((err) => {
        if (!isMounted) return
        console.error('Calculate bill error:', err)
        setCalcError(err?.message || 'Failed to calculate bill accurately from server.')
      })
      .finally(() => {
        if (isMounted) setCalcLoading(false)
      })

    return () => {
      isMounted = false
    }
  }, [cartItems, coordinates.lat, coordinates.lng, useWallet])

  // Wallet discount calculations
  const walletInfo = billData?.walletInfo
  const walletAvailable = Number(walletInfo?.walletBalance ?? walletInfo?.availableBalance ?? 0)
  // Only a limited share of the wallet balance can be used; the rest is paid by Cash / Online
  const walletUsable = Number(walletInfo?.walletDeduction || 0)
  const walletPct = Number(walletInfo?.percentage || 0)
  const canUseWallet = walletUsable > 0

  const subTotal = billData?.subTotal ?? 0
  const originalSubTotal = billData?.originalSubTotal ?? subTotal
  const savings = billData?.totalSavings ?? Math.max(0, originalSubTotal - subTotal)
  const taxes = billData?.taxes ?? 0
  const platformFee = billData?.platformFee ?? 0
  const userCommissionAmount = billData?.userCommissionAmount ?? 0

  const walletActive = Boolean(useWallet && canUseWallet)
  const walletDiscountApplied = walletActive ? walletUsable : 0
  const billTotal = Math.max(0, billData?.totalAmount ?? subTotal + platformFee + taxes + userCommissionAmount)
  const totalAmount = Math.max(0, billTotal - walletDiscountApplied)
  const walletCoversBill = walletActive && walletUsable >= billTotal
  const minimumBooking = billData?.minimumBooking
  const isBelowMinimumBooking = Boolean(minimumBooking && minimumBooking.isMet === false)

  // If the bill changes so the wallet can no longer be used, switch the wallet toggle off
  useEffect(() => {
    if (billData && useWallet && !canUseWallet) setUseWallet(false)
  }, [billData, useWallet, canUseWallet])

  const handleCheckout = async () => {
    setSubmitError('')

    if (cartItems.length === 0) {
      setSubmitError('Cart is empty. Please add services first.')
      return
    }

    if (isBelowMinimumBooking) {
      setSubmitError(
        minimumBooking?.message ||
          `Minimum booking amount of ₹${Number(minimumBooking?.minimumAmount || 0).toLocaleString('en-IN')} is required.`
      )
      return
    }

    if (!locationText.trim()) {
      setSubmitError('Please provide a complete service address.')
      return
    }

    if (bookingType === 'SCHEDULED' && (!scheduledDate || !timeSlot)) {
      setSubmitError('Please choose a preferred schedule date and time slot.')
      return
    }
    if (bookingType === 'SCHEDULED' && !getAvailableSlots(scheduledDate).some((s) => s.label === timeSlot)) {
      setSubmitError('The selected time slot has already passed. Please choose a future slot.')
      return
    }

    // Require authentication
    if (!realUser?._id) {
      navigate('/users/auth?redirect=/user/cart')
      return
    }

    setIsSubmitting(true)

    try {
      const coords = await ensureCoords(locationText, coordinates.lat, coordinates.lng)
      if (!coords) {
        setSubmitError(LOCATION_NOT_FOUND_MESSAGE)
        setIsSubmitting(false)
        return
      }

      const payload = {
        items: cartItems.map((it) => ({
          serviceId: it.serviceId,
          subServiceId: it.subServiceId || undefined,
          serviceName: it.serviceName,
          subServiceName: it.subServiceName || undefined,
          quantity: it.quantity || 1,
          hours: it.hours || 1,
          estimatedDurationMins: Number(it.estimatedDurationMins) > 0 ? Number(it.estimatedDurationMins) : null,
          totalDurationMins: Number(it.estimatedDurationMins) > 0 ? Number(it.estimatedDurationMins) * (it.quantity || 1) : 0,
        })),
        serviceId: cartItems[0]?.serviceId,
        subcategoryId: cartItems[0]?.subcategoryId,
        type: bookingType,
        scheduledAt: bookingType === 'SCHEDULED' ? scheduledDate : undefined,
        timeSlot: bookingType === 'SCHEDULED' ? timeSlot : 'INSTANT',
        locationText: locationText.trim(),
        lat: coords.lat,
        lng: coords.lng,
        // WALLET only when the allowed wallet share covers the whole bill. Otherwise Cash / Online as chosen.
        paymentMethod: walletCoversBill ? 'WALLET' : (paymentMethod === 'WALLET' ? 'CASH' : paymentMethod),
        useWallet: walletActive,
        notes: notes.trim() || undefined,
      }

      const res = await bookingsApi.createBooking(payload)
      const createdBooking = res.data?.booking

      if (!createdBooking) {
        throw new Error('Booking could not be created.')
      }

      // If payment is ONLINE, trigger Razorpay
      if (!walletCoversBill && paymentMethod === 'ONLINE' && createdBooking.totalAmount > 0) {
        try {
          const payRes = await paymentsApi.initPayment({
            amount: createdBooking.totalAmount,
            purpose: 'BOOKING',
            bookingId: createdBooking._id,
          })
          const order = payRes.data?.order

          if (order && window.Razorpay) {
            const rzp = new window.Razorpay({
              key: import.meta.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_placeholder',
              amount: order.amount,
              currency: order.currency || 'INR',
              order_id: order.id,
              name: 'A2Z Service Provider',
              description: `Multi-Service Booking #${String(createdBooking._id).slice(-6).toUpperCase()}`,
              prefill: {
                name: realUser?.fullName || '',
                contact: realUser?.phone || '',
                email: realUser?.email || '',
              },
              handler: async function (response) {
                try {
                  await paymentsApi.verifyPayment({
                    razorpayOrderId: response.razorpay_order_id,
                    razorpayPaymentId: response.razorpay_payment_id,
                    razorpaySignature: response.razorpay_signature,
                  })
                } catch (verifyErr) {
                  console.error('Payment verification error:', verifyErr)
                } finally {
                  clearCart()
                  navigate(`/user/tracking/${createdBooking._id}`)
                }
              },
              modal: {
                ondismiss: () => {
                  clearCart()
                  navigate(`/user/tracking/${createdBooking._id}`)
                },
              },
              theme: { color: '#015F6C' },
            })
            rzp.open()
            return
          }
        } catch (payErr) {
          console.warn('Payment init issue, proceeding with booking confirmation:', payErr)
        }
      }

      // Successful Cash Booking
      clearCart()
      setBookingSuccessData(createdBooking)
    } catch (err) {
      console.error('Booking submission error:', err)
      setSubmitError(err?.message || 'Failed to confirm booking. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  // Success Confirmation Screen
  if (bookingSuccessData) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-12">
        <div className="w-full max-w-md bg-white rounded-3xl p-6 sm:p-8 text-center shadow-xl border border-slate-100 space-y-4">
          <div className="flex h-16 w-16 mx-auto items-center justify-center rounded-full bg-emerald-100 text-emerald-600 shadow-sm animate-bounce">
            <CheckCircle2 className="h-10 w-10 stroke-[2.5]" />
          </div>
          <h2 className="text-xl font-black text-slate-900">Multi-Service Booking Confirmed!</h2>
          <p className="text-xs text-slate-500 font-medium leading-relaxed">
            All <strong>{bookingSuccessData.multiServiceBooking?.items?.length || cartCount}</strong> services have been scheduled under Booking{' '}
            <span className="font-mono font-bold text-slate-800">
              #{String(bookingSuccessData._id).slice(-6).toUpperCase()}
            </span>. Our top-rated experts are being assigned!
          </p>

          <div className="rounded-2xl bg-slate-50 border border-slate-100 p-4 text-left space-y-2">
            <div className="flex justify-between text-xs font-semibold text-slate-700">
              <span>Total Services:</span>
              <span className="font-bold text-slate-900">
                {bookingSuccessData.multiServiceBooking?.items?.length || cartCount} Services
              </span>
            </div>
            <div className="flex justify-between text-xs font-semibold text-slate-700">
              <span>Estimated Service Timing:</span>
              <span className="font-bold text-teal-800 flex items-center gap-1">
                <Clock className="h-3 w-3 text-brand" />
                {bookingSuccessData.formattedDuration || formatDuration(bookingSuccessData.totalDurationMins || (bookingSuccessData.hours * 60))}
              </span>
            </div>
            <div className="flex justify-between text-xs font-semibold text-slate-700">
              <span>Payment Mode:</span>
              <span className="font-bold text-slate-900">{bookingSuccessData.paymentMethod}</span>
            </div>
            <div className="flex justify-between text-xs font-semibold text-slate-700">
              <span>Total Payable:</span>
              <span className="font-extrabold text-blue-600 text-sm font-mono">
                ₹{bookingSuccessData.totalAmount?.toLocaleString('en-IN')}
              </span>
            </div>
          </div>

          <div className="pt-2 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => navigate(`/user/tracking/${bookingSuccessData._id}`)}
              className="w-full rounded-2xl bg-brand py-3 text-sm font-black uppercase tracking-wider text-white shadow-md shadow-brand/25 transition active:scale-98 hover:bg-brand/90"
            >
              Track Live Booking
            </button>
            <button
              type="button"
              onClick={() => navigate('/user')}
              className="w-full rounded-2xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Empty Cart State
  if (cartItems.length === 0) {
    return (
      <div className="min-h-screen bg-slate-50 pb-20">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h1 className="text-base font-black tracking-tight text-slate-900">Booking Cart</h1>
          </div>
        </header>

        <div className="flex flex-col items-center justify-center px-4 py-24 text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-slate-100 text-slate-400 mb-4">
            <ShoppingBag className="h-10 w-10 stroke-[1.5]" />
          </div>
          <h2 className="text-lg font-black text-slate-900">Your Booking Cart is Empty</h2>
          <p className="mt-1.5 max-w-xs text-xs font-medium text-slate-500 leading-relaxed">
            Explore our categories and add multiple home services to book them together in a single unified checkout!
          </p>
          <button
            type="button"
            onClick={() => navigate('/user')}
            className="mt-6 rounded-2xl bg-brand px-6 py-3 text-xs font-black uppercase tracking-wider text-white shadow-md shadow-brand/25 transition active:scale-95 hover:bg-brand/90"
          >
            Explore Services
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-36">
      {/* Top Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div>
              <h1 className="text-base font-black tracking-tight text-slate-900 leading-none">
                Booking Cart
              </h1>
              <p className="text-[11px] font-semibold text-slate-500 mt-0.5">
                {cartCount} {cartCount === 1 ? 'service item' : 'service items'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={clearCart}
            className="text-xs font-bold text-rose-600 hover:text-rose-700 flex items-center gap-1 transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-4 space-y-4">
        {/* Selected Services Section */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-500">
              Selected Services ({cartItems.length})
            </h2>
            <button
              type="button"
              onClick={() => navigate('/user')}
              className="text-xs font-bold text-brand hover:underline flex items-center gap-0.5"
            >
              <span>+ Add more services</span>
            </button>
          </div>

          <div className="space-y-2.5">
            {cartItems.map((item) => {
              const serverLine = billData?.breakdown?.find(
                (b) =>
                  String(b.serviceId) === String(item.serviceId) &&
                  String(b.subServiceId || '') === String(item.subServiceId || '')
              )
              const lineFinalPrice = serverLine ? serverLine.subTotal : item.price * (item.quantity || 1)
              const lineOrigHours = serverLine
                ? ((serverLine.chargeType || item.chargeType || 'PER_HOUR') === 'PER_HOUR' ? (serverLine.hours || item.hours || 1) : 1)
                : 1
              const lineOrigPrice = serverLine
                ? (serverLine.originalHourlyRate || serverLine.hourlyRate) * lineOrigHours * (serverLine.quantity || item.quantity || 1)
                : item.originalPrice * (item.quantity || 1)
              const showLineBadge = Boolean(item.offerBadge) && (!billData?.specialOffer || billData.specialOffer.isEligible)

              return (
              <div
                key={item.id}
                className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-xs transition hover:border-slate-300"
              >
                <div className="flex items-start gap-3">
                  {/* Thumbnail */}
                  <div className="h-14 w-14 shrink-0 rounded-xl overflow-hidden bg-slate-100 border border-slate-100">
                    {item.iconUrl ? (
                      <img
                        src={getCategoryImageUrl({ name: item.serviceName, imageUrl: item.iconUrl })}
                        alt={item.serviceName}
                        className="h-full w-full object-cover"
                        onError={onCategoryImgError}
                      />
                    ) : (
                      <div className="h-full w-full flex items-center justify-center text-slate-300">
                        <ShoppingBag className="h-6 w-6" />
                      </div>
                    )}
                  </div>

                  {/* Details */}
                  <div className="flex-1 min-w-0 pr-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h3 className="text-sm font-bold text-slate-900 leading-snug break-words">
                        {item.displayName || item.serviceName}
                      </h3>
                      {showLineBadge && (
                        <span className="text-[9px] font-extrabold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-md border border-amber-200">
                          {item.offerBadge}
                        </span>
                      )}
                    </div>
                    {item.categoryName && (
                      <p className="text-[11px] text-slate-400 font-medium line-clamp-1">
                        {item.categoryName}
                      </p>
                    )}
                    {Number(item.estimatedDurationMins) > 0 && (
                      <div className="flex items-center gap-2 mt-1.5 text-[11px] text-slate-500 font-medium flex-wrap">
                        <span className="inline-flex items-center gap-1 text-slate-700 font-semibold bg-teal-50/80 px-2 py-0.5 rounded-md border border-teal-200/60">
                          <Clock className="h-3 w-3 text-brand" />
                          <span>
                            Timing:{' '}
                            <strong className="text-teal-900">
                              {formatDuration(item.estimatedDurationMins * (item.quantity || 1))}
                            </strong>
                            {(item.quantity || 1) > 1 && (
                              <span className="text-teal-700/80 font-normal ml-1">
                                ({item.estimatedDurationMins}m × {item.quantity})
                              </span>
                            )}
                          </span>
                        </span>
                      </div>
                    )}

                    {/* Price and Stepper */}
                    <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-sm font-black text-blue-600">
                          ₹{Math.round(lineFinalPrice).toLocaleString('en-IN')}
                        </span>
                        {lineOrigPrice > lineFinalPrice && (
                          <span className="text-[11px] font-medium text-slate-400 line-through">
                            ₹{Math.round(lineOrigPrice).toLocaleString('en-IN')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {/* Quantity Stepper */}
                        <div className="flex items-center border border-slate-200 rounded-xl bg-slate-50 overflow-hidden shadow-2xs">
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, (item.quantity || 1) - 1)}
                            className="p-1.5 text-slate-600 hover:bg-slate-200 transition"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="px-2.5 text-xs font-bold text-slate-800 font-mono">
                            {item.quantity || 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateQuantity(item.id, (item.quantity || 1) + 1)}
                            className="p-1.5 text-slate-600 hover:bg-slate-200 transition"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Remove Action */}
                        <button
                          type="button"
                          onClick={() => removeFromCart(item.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 transition"
                          title="Remove service"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              )
            })}
          </div>
        </section>

        {/* Schedule & Fulfillment Details */}
        <section className="bg-white rounded-3xl border border-slate-200/80 p-4 shadow-xs space-y-4">
          <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Calendar className="h-4 w-4 text-brand" />
            Scheduling & Timing
          </h2>

          {/* Type Toggle */}
          <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-2xl">
            <button
              type="button"
              onClick={() => setBookingType('INSTANT')}
              className={`py-2 text-xs font-extrabold rounded-xl transition ${
                bookingType === 'INSTANT'
                  ? 'bg-white text-brand shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              ⚡ Instant (30-45 mins)
            </button>
            <button
              type="button"
              onClick={() => setBookingType('SCHEDULED')}
              className={`py-2 text-xs font-extrabold rounded-xl transition ${
                bookingType === 'SCHEDULED'
                  ? 'bg-white text-brand shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📅 Schedule for Later
            </button>
          </div>

          {bookingType === 'SCHEDULED' && (
            <div className="space-y-3 pt-1">
              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase">Select Date</label>
                <input
                  type="date"
                  min={localISODate(new Date())}
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs font-bold text-slate-800 focus:border-brand focus:bg-white focus:outline-hidden"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 uppercase">Select Preferred Time Slot</label>
                {availableSlots.length === 0 && (
                  <p className="mt-1 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                    No more slots available for this date. Please pick another date.
                  </p>
                )}
                <div className="grid grid-cols-2 gap-2 mt-1">
                  {availableSlots.map(({ label: slot }) => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => setTimeSlot(slot)}
                      className={`p-2.5 text-xs font-bold rounded-xl border text-center transition ${
                        timeSlot === slot
                          ? 'border-brand bg-brand/5 text-brand ring-1 ring-brand/30'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      {slot}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Service Address */}
          <div className="pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-bold text-slate-500 uppercase flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-brand" />
                Service Address
              </label>
              <button
                type="button"
                onClick={() => setAddressSheetOpen(true)}
                className="text-[11px] font-bold text-brand hover:text-brand/80 transition"
              >
                Change address
              </button>
            </div>
            <div
              onClick={() => setAddressSheetOpen(true)}
              className="w-full cursor-pointer rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs font-semibold text-slate-800 transition hover:border-slate-300 flex items-center justify-between"
            >
              <span className="truncate">
                {locationText || 'Tap to select or add address'}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </div>
          </div>

          {/* Additional Instructions */}
          <div>
            <label className="text-[11px] font-bold text-slate-500 uppercase mb-1 block">
              Instructions or Landmark (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="e.g. Near city park, call before arrival"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs font-medium text-slate-800 focus:border-brand focus:bg-white focus:outline-hidden resize-none"
            />
          </div>
        </section>

        {/* Wallet Discount Option */}
        {walletAvailable > 0 ? (
          <section className="bg-gradient-to-r from-amber-50 to-orange-50 rounded-3xl border border-amber-200/80 p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-xs">
                  <WalletIcon className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-xs font-bold text-amber-950">A2Z Customer Wallet</h3>
                  <p className="text-[11px] font-medium text-amber-800">
                    Balance: ₹{walletAvailable}{canUseWallet ? ` • Usable now: ₹${walletUsable} (${walletPct}%)` : ''}
                  </p>
                </div>
              </div>
              {canUseWallet ? (
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(useWallet)}
                    onChange={(e) => setUseWallet(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
                </label>
              ) : (
                <span className="text-[10px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md">
                  {walletInfo?.enabled === false
                    ? 'Unavailable'
                    : walletInfo?.meetsMinimum === false
                      ? `Min order ₹${walletInfo?.minimumBookingAmount || 0}`
                      : 'Balance too low'}
                </span>
              )}
            </div>
            {useWallet && canUseWallet && (
              <div className="mt-2.5 pt-2 border-t border-amber-200/80 flex justify-between items-center text-xs font-bold text-emerald-800">
                <span>✓ Paid from wallet</span>
                <span className="font-mono text-sm">-₹{walletDiscountApplied}</span>
              </div>
            )}
          </section>
        ) : (
          <section className="bg-slate-50 rounded-2xl border border-slate-200/80 p-3 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-lg bg-slate-200 text-slate-500 flex items-center justify-center">
                <WalletIcon className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-xs font-bold text-slate-800">A2Z Wallet</h3>
                <p className="text-[11px] text-slate-500">Balance: ₹0 • Earn 15% cashback on completion</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/user/wallet')}
              className="text-xs font-bold text-brand hover:underline px-2 py-1"
            >
              View Wallet
            </button>
          </section>
        )}

        {/* Payment Method Section */}
        <section className="bg-white rounded-3xl border border-slate-200/80 p-4 shadow-xs space-y-3">
          <h2 className="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <CreditCard className="h-4 w-4 text-brand" />
            Payment Mode
          </h2>
          <div className="grid gap-2 grid-cols-2">
            <button
              type="button"
              disabled={walletCoversBill}
              aria-disabled={walletCoversBill}
              onClick={() => setPaymentMethod('CASH')}
              className={`p-3 rounded-2xl border flex items-center gap-2 text-left transition ${
                walletCoversBill
                  ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-300 opacity-60'
                  : paymentMethod !== 'ONLINE'
                    ? 'border-brand bg-brand/5 text-slate-900 ring-1 ring-brand/30 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Banknote className="h-4 w-4 text-emerald-600 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold leading-tight truncate">Cash</p>
                <p className="text-[10px] text-slate-500 font-medium truncate">Pay on service</p>
              </div>
            </button>

            <button
              type="button"
              disabled={walletCoversBill}
              aria-disabled={walletCoversBill}
              onClick={() => setPaymentMethod('ONLINE')}
              className={`p-3 rounded-2xl border flex items-center gap-2 text-left transition ${
                walletCoversBill
                  ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-300 opacity-60'
                  : paymentMethod === 'ONLINE'
                    ? 'border-brand bg-brand/5 text-slate-900 ring-1 ring-brand/30 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <CreditCard className="h-4 w-4 text-blue-600 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold leading-tight truncate">Online</p>
                <p className="text-[10px] text-slate-500 font-medium truncate">UPI & Cards</p>
              </div>
            </button>
          </div>
          {walletCoversBill ? (
            <p className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
              Your A2Z Wallet covers this whole bill. Turn the wallet off to pay by Cash or Online.
            </p>
          ) : walletActive ? (
            <p className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
              ₹{walletUsable.toLocaleString('en-IN')} comes from your wallet. Pay the remaining ₹{totalAmount.toLocaleString('en-IN')} by {paymentMethod === 'ONLINE' ? 'Online' : 'Cash'}.
            </p>
          ) : null}
        </section>

        {/* Price Breakdown Section */}
        <section className="bg-white rounded-3xl border border-slate-200/80 p-4 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-700">
              Bill Summary (Validated by Server)
            </h2>
            {calcLoading && (
              <span className="flex items-center gap-1 text-[11px] font-bold text-brand">
                <Loader2 className="h-3 w-3 animate-spin" />
                Calculating...
              </span>
            )}
          </div>

          <div className="space-y-1.5 text-xs">
            {cartHasSetDuration && (
              <div className="flex justify-between items-center bg-teal-50/70 border border-teal-200/70 rounded-xl px-2.5 py-2 text-xs font-semibold text-teal-950">
                <span className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-brand" />
                  <span>Estimated Service Timing</span>
                </span>
                <span className="font-extrabold text-teal-900">
                  ~{formatDuration(cartTotalDurationMins)}
                </span>
              </div>
            )}

            <div className="flex justify-between text-slate-600 font-medium pt-1">
              <span>Items Total ({cartCount})</span>
              <span className="font-semibold text-slate-900 font-mono">
                ₹{originalSubTotal.toLocaleString('en-IN')}
              </span>
            </div>

            {savings > 0 && (
              <div className="flex justify-between text-emerald-600 font-bold">
                <span>Special Offer Savings</span>
                <span className="font-mono">-₹{savings.toLocaleString('en-IN')}</span>
              </div>
            )}

            <div className="flex justify-between text-slate-600 font-medium">
              <span>Subtotal</span>
              <span className="font-semibold text-slate-900 font-mono">
                ₹{subTotal.toLocaleString('en-IN')}
              </span>
            </div>

            {platformFee > 0 && (
              <div className="flex justify-between text-slate-600 font-medium">
                <span>Platform Fee</span>
                <span className="font-semibold text-slate-900 font-mono">
                  +₹{Math.round(platformFee).toLocaleString('en-IN')}
                </span>
              </div>
            )}

            {taxes > 0 && (
              <div className="flex justify-between text-slate-600 font-medium">
                <span>Taxes & GST (Calculated per Category)</span>
                <span className="font-semibold text-slate-900 font-mono">
                  +₹{Math.round(taxes).toLocaleString('en-IN')}
                </span>
              </div>
            )}

            {userCommissionAmount > 0 && (
              <div className="flex justify-between text-slate-600 font-medium">
                <span>Platform Commission</span>
                <span className="font-semibold text-slate-900 font-mono">
                  +₹{Math.round(userCommissionAmount).toLocaleString('en-IN')}
                </span>
              </div>
            )}

            {/* Wallet Deduction in Bill Breakdown */}
            <div className="flex justify-between font-semibold">
              <span className="flex items-center gap-1.5 text-slate-700">
                <WalletIcon className="h-3.5 w-3.5 text-amber-600" />
                Wallet Deduction
              </span>
              {walletActive && walletDiscountApplied > 0 ? (
                <span className="font-mono text-emerald-600 font-bold">
                  -₹{walletDiscountApplied.toLocaleString('en-IN')}
                </span>
              ) : (
                <span className="font-mono text-slate-400 font-medium">₹0</span>
              )}
            </div>

            <div className="border-t border-slate-200/80 pt-2.5 flex justify-between items-baseline">
              <span className="text-sm font-black text-slate-900">Total Payable Amount</span>
              <span className="text-lg font-black text-blue-600 font-mono">
                ₹{Math.round(totalAmount).toLocaleString('en-IN')}
              </span>
            </div>
            {billData?.specialOffer?.isLimitEnabled && (
              <div
                className={`mt-2 rounded-xl border px-3 py-2 text-[11px] font-semibold ${
                  billData.specialOffer.isEligible
                    ? 'border-amber-200 bg-amber-50/90 text-amber-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                {billData.specialOffer.message}
              </div>
            )}
          </div>
        </section>

        {/* Minimum Booking Requirement Alert */}
        <MinimumBookingAlert
          minimumBooking={minimumBooking}
          actionLabel="Add More Services"
          onAction={() => navigate('/user/services')}
        />

        {/* Error message */}
        {(calcError || submitError) && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 flex items-center gap-2 text-rose-700 text-xs font-semibold">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{submitError || calcError}</span>
          </div>
        )}

        {/* Trust Badge */}
        <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold text-slate-400 py-1">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <span>100% Verified Partners • Safe & Secure Booking</span>
        </div>
      </main>

      {/* Floating Curved Bottom Bar with Bottom Padding */}
      <div
        style={{
          bottom: 'calc(0.85rem + env(safe-area-inset-bottom, 0px))',
        }}
        className="fixed inset-x-3 sm:inset-x-4 z-40 max-w-2xl mx-auto rounded-3xl bg-white/95 border border-slate-200/90 px-4 py-3 sm:px-5 sm:py-3.5 backdrop-blur-md shadow-[0_12px_40px_rgba(0,0,0,0.14),0_4px_16px_rgba(0,0,0,0.06)]"
      >
        {isBelowMinimumBooking && (
          <div className="mb-2 flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] font-bold text-rose-800">
            <span>Min. booking required: ₹{Number(minimumBooking?.minimumAmount || 0).toLocaleString('en-IN')}</span>
            <span className="font-mono text-rose-700">
              Add ₹{Number(minimumBooking?.shortfall || 0).toLocaleString('en-IN')} more
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Payable</p>
            <p className="text-xl font-black text-blue-600 font-mono leading-none mt-0.5">
              ₹{Math.round(totalAmount).toLocaleString('en-IN')}
            </p>
          </div>

          <button
            type="button"
            disabled={isSubmitting || calcLoading || isBelowMinimumBooking}
            onClick={handleCheckout}
            className="flex-1 max-w-xs rounded-full bg-brand py-3.5 px-4 text-xs font-black uppercase tracking-wider text-white shadow-md shadow-brand/25 transition active:scale-98 hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Processing...</span>
              </>
            ) : (
              <>
                <span>
                  {isBelowMinimumBooking
                    ? `Min ₹${Number(minimumBooking?.minimumAmount || 0).toLocaleString('en-IN')} Required`
                    : `Confirm Booking (${cartCount})`}
                </span>
                <ChevronRight className="h-4 w-4 stroke-[2.5]" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Select Address Sheet */}
      <SelectAddressSheet
        open={addressSheetOpen}
        onClose={() => setAddressSheetOpen(false)}
        onSelectAddress={(saved) => {
          if (saved) {
            const display = saved.addressDetails
              ? `${saved.addressDetails}, ${saved.locationText}`
              : saved.locationText || saved.address || ''
            setLocationText(display)
            setCoordinates({ lat: saved.lat || null, lng: saved.lng || null })
          }
        }}
      />
    </div>
  )
}
export default MultiServiceCartPage
