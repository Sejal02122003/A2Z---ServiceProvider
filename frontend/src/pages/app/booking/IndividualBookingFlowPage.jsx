import { useCallback, useEffect, useState, useRef, useMemo } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  IndianRupee,
  MapPin,
  MapPinned,
  MessageCircle,
  Navigation,
  Phone,
  Star,
  Wallet,
  Zap,
  Trash2,
  Sparkles,
  Loader2,
  Package,
  ShieldCheck,
  Clock,
} from 'lucide-react'
import { AppStackScreenHeader } from '../../../components/app/AppStackScreenHeader.jsx'
import { AppButton } from '../../../components/app-ui/buttons/AppButton.jsx'
import { AppTextInput } from '../../../components/app-ui/inputs/AppTextInput.jsx'
import { AppSearchableSelect } from '../../../components/app-ui/inputs/AppSearchableSelect.jsx'
import { GlassPanel } from '../../../components/ui/GlassPanel.jsx'
import { MinimumBookingAlert } from '../../../components/app/booking/MinimumBookingAlert.jsx'
import { fetchLabourCategoriesGrouped } from '../../../api/labourCategoriesApi.js'
import { bookingsApi } from '../../../api/bookingsApi.js'
import { paymentsApi } from '../../../api/paymentsApi.js'
import { getPublicSettings } from '../../../api/adminSettingsApi.js'
import { calculateCompletedBookingBill } from '../../../lib/completedBillingHelper.js'
import { getServiceChargePrice } from '../../../lib/serviceOfferUtils.js'

function buildHourSelectOptions(minHours, maxHours) {
  const rawMin = Number(minHours) || 0
  const rawMax = Number(maxHours) || 0
  const minH = rawMin > 0 ? rawMin : 0.5
  const maxH = rawMax > 0 ? Math.max(minH, rawMax) : Math.max(24, minH)
  const values = new Set()
  if (minH <= 0.5 && maxH >= 0.5) values.add(0.5)
  const hasNonHalfFraction = (rawMin > 0.5 && !Number.isInteger(rawMin)) || (rawMax > 0 && !Number.isInteger(rawMax))
  const step = hasNonHalfFraction ? 0.5 : 1
  const start = minH <= 0.5 ? 1 : minH
  for (let h = start; h <= maxH + 1e-9; h = Math.round((h + step) * 10) / 10) {
    values.add(h)
  }
  values.add(maxH)
  return Array.from(values)
    .sort((a, b) => a - b)
    .map((h) => ({ value: h, label: formatDuration(h) }))
}

function resolveDraftBookingHours(draft) {
  if (!draft || (draft.chargeType || 'PER_HOUR') !== 'PER_HOUR') return 1
  const minH = Number(draft.minHours) || 0
  const maxH = Number(draft.maxHours) || 0
  const days = durationKindToDays(draft.durationKind, draft.durationDays)
  const kind = draft.durationKind || 'few_hours'
  let raw = 1
  if (draft.bookingType === 'instant' || kind === 'few_hours' || days <= 0) {
    raw = parseFloat(draft.hours) || (minH > 0 ? minH : 1)
  } else if (days > 0) {
    raw = days * 8
  } else {
    raw = kind === 'half_day' ? 4 : 8
  }
  if (minH > 0 && raw < minH) raw = minH
  if (maxH > 0 && raw > maxH) raw = maxH
  return raw
}

function loadRazorpay() {
  return new Promise((resolve) => {
    if (window.Razorpay) { resolve(true); return }
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.onload = () => resolve(true)
    script.onerror = () => resolve(false)
    document.body.appendChild(script)
  })
}
import { uploadMedia, assetUrlFromUpload } from '../../../api/uploadApi.js'
import { BookingFindingScreen } from '../../../components/app/booking/BookingFindingScreen.jsx'
import { TimeInput12h } from '../../../components/app/booking/TimeInput12h.jsx'
import { BookingTypeSheet } from '../../../components/app/booking/BookingTypeSheet.jsx'
import { BookingCancellationInfo } from '../../../components/app/booking/BookingCancellationInfo.jsx'
import { BookingStepProgress } from '../../../components/app/booking/BookingStepProgress.jsx'
import { BookingServiceHighlight } from '../../../components/app/booking/BookingServiceHighlight.jsx'
import { BookingReviewModal } from '../../../components/app/booking/BookingReviewModal.jsx'
import { CancelBookingModal } from '../../../components/app/booking/CancelBookingModal.jsx'
import { SelectAddressSheet } from '../../../components/app/address/SelectAddressSheet.jsx'
import { useBookingSocket } from '../../../hooks/useBookingSocket.js'
import { useBookingLiveSync } from '../../../hooks/useBookingLiveSync.js'
import { useAuth } from '../../../hooks/useAuth.js'
import { useBranding } from '../../../context/BrandingContext.jsx'
import {
  PAYMENT_METHODS,
  durationKindLabel,
  durationKindToDays,
  formatDuration,
  formatInr,
  todayISODate,
  maxISODate,
} from '../../../lib/individualBookings.js'
import {
  clearBookingDraft,
  patchBookingDraft,
  readBookingDraft,
  writeBookingDraft,
} from '../../../lib/individualBookingDraft.js'
import { readAppUserLocation, writeAppUserLocation } from '../../../lib/appUserLocationStorage.js'
import { ensureCoords, LOCATION_NOT_FOUND_MESSAGE } from '../../../lib/geocodeAddress.js'
import {
  APP_HOME_LOCATION,
  BOOKING_FLOW_PATH,
  buildBookingFlowPath,
} from '../../../lib/bookingFlowNavigation.js'

const TIME_SLOTS = ['9:00 AM – 12:00 PM', '12:00 PM – 3:00 PM', '3:00 PM – 6:00 PM', '6:00 PM – 9:00 PM']
// Keep in sync with CRON_BROADCAST_LEAD_MS in backend/src/controllers/bookingController.js
const BROADCAST_DEFER_THRESHOLD_MS = 65 * 60 * 1000

function FieldLabel({ children, optional, htmlFor }) {
  const Tag = htmlFor ? 'label' : 'div'
  return (
    <Tag className="lc-booking-flow-label" htmlFor={htmlFor}>
      {children}
      {optional ? <span className="lc-booking-flow-muted font-normal"> (optional)</span> : null}
    </Tag>
  )
}

function BookingPrimaryButton({ children, className = '', ...rest }) {
  return (
    <button type="button" className={`lc-booking-btn-primary ${className}`} {...rest}>
      {children}
    </button>
  )
}

export function IndividualBookingFlowPage() {
  const navigate = useNavigate()
  const { realUser } = useAuth()
  const location = useLocation()
  const reduce = useReducedMotion()
  const [searchParams] = useSearchParams()
  const step = searchParams.get('step') || 'type'

  const categoryIdParam = searchParams.get('categoryId')?.trim() || ''
  const groupIdParam = searchParams.get('groupId')?.trim() || ''
  const packageIdParam = searchParams.get('packageId')?.trim() || ''
  const bookingIdParam = searchParams.get('bookingId')?.trim() || searchParams.get('ref')?.trim() || ''

  const [draft, setDraft] = useState(() => readBookingDraft() || {})
  const [formError, setFormError] = useState('')
  const [typeSheetOpen, setTypeSheetOpen] = useState(false)
  const [activeBookingId, setActiveBookingId] = useState(() => bookingIdParam || readBookingDraft()?.lastRef || null)
  const [activeBooking, setActiveBooking] = useState(null)
  const [cancelModalOpen, setCancelModalOpen] = useState(false)
  const [bookingLoading, setBookingLoading] = useState(false)
  
  useEffect(() => {
    if (bookingIdParam && bookingIdParam !== activeBookingId) {
      setActiveBookingId(bookingIdParam)
    }
  }, [bookingIdParam, activeBookingId])

  const [noMatch, setNoMatch] = useState(false)
  const [researching, setResearching] = useState(false)
  const [reBroadcastNotice, setReBroadcastNotice] = useState('')
  const [imageFiles, setImageFiles] = useState([])
  const [availableServicesList, setAvailableServicesList] = useState([])

  const contractorServiceNames = useMemo(() => {
    if (realUser?.role !== 'contractor' || !draft.contractorServices) return ''
    return draft.contractorServices
      .map(cs => {
        const found = availableServicesList.find(s => s.value === cs.serviceId)
        return found ? found.name : ''
      })
      .filter(Boolean)
      .join(', ')
  }, [realUser, draft.contractorServices, availableServicesList])

  const [calculatedBill, setCalculatedBill] = useState(null)
  // Wallet is a discount toggle that works WITH Cash / Online (it only covers part of the bill).
  // Older drafts stored it as the payment method, so restore that as the toggle.
  const [useWallet, setUseWallet] = useState(() => readBookingDraft()?.paymentMethod === 'WALLET')
  const [isCalculating, setIsCalculating] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewQueue, setReviewQueue] = useState([])
  const [currentReviewIndex, setCurrentReviewIndex] = useState(0)
  const [paymentSuccess, setPaymentSuccess] = useState(false)
  const [restrictionError, setRestrictionError] = useState(null)
  const { supportContact } = useBranding()
  const [acceptedPartnerEvent, setAcceptedPartnerEvent] = useState(null)

  const lastHandledEventTimestampRef = useRef(0)
  const lastHandledPartnerIdRef = useRef(null)
  const lastFetchedStatusBookingIdRef = useRef(null)
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])
  const activeBookingIdRef = useRef(activeBookingId)
  useEffect(() => {
    activeBookingIdRef.current = activeBookingId
  }, [activeBookingId])
  const locationRef = useRef(location)
  useEffect(() => {
    locationRef.current = location
  }, [location])

  const playAcceptedChime = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      if (ctx.state === 'suspended') {
        ctx.resume()
      }
      const now = ctx.currentTime
      const freqs = [523.25, 659.25, 783.99] // C5 -> E5 -> G5 cheerful chime
      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'triangle'
        osc.frequency.setValueAtTime(freq, now + idx * 0.1)
        gain.gain.setValueAtTime(0.25, now + idx * 0.1)
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.28)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(now + idx * 0.1)
        osc.stop(now + idx * 0.1 + 0.28)
      })
    } catch (e) {
      console.warn('[Audio Chime]', e)
    }
  }, [])

  const handleOpenReview = useCallback(() => {
    if (realUser?.role === 'contractor' && activeBooking?.assignments?.length > 0) {
      setReviewQueue(activeBooking.assignments.map(a => a.labourId).filter(Boolean))
      setCurrentReviewIndex(0)
    } else {
      setReviewQueue([])
    }
    setReviewOpen(true)
  }, [realUser, activeBooking])

  const handleReviewSubmitted = useCallback(() => {
    if (reviewQueue.length > 0 && currentReviewIndex < reviewQueue.length - 1) {
      // Force modal to briefly close and reopen for animation / reset
      setReviewOpen(false)
      setTimeout(() => {
        setCurrentReviewIndex(prev => prev + 1)
        setReviewOpen(true)
      }, 300)
    } else {
      setReviewOpen(false)
      clearBookingDraft()
      navigate('/user', { replace: true })
    }
  }, [reviewQueue, currentReviewIndex, navigate, clearBookingDraft])


  const inputRef = useRef(null)
  const autocompleteRef = useRef(null)
  const [mapsLoaded, setMapsLoaded] = useState(false)
  const [forceInput, setForceInput] = useState(false)
  const [addressSheetOpen, setAddressSheetOpen] = useState(false)
  const mapRef = useRef(null)
  const mapInstance = useRef(null)
  const markerInstance = useRef(null)


  const { bookingEvent, acceptedPartner, clearEvent } = useBookingSocket(activeBookingId)

  useEffect(() => {
    if (draftRef.current?.paymentMethod === 'WALLET') {
      setDraft((prev) => ({ ...prev, paymentMethod: 'CASH' }))
    }
  }, [])

  const syncDraft = useCallback((patch) => {
    setDraft((prev) => {
      let changed = false
      for (const k of Object.keys(patch)) {
        if (prev[k] !== patch[k]) {
          changed = true
          break
        }
      }
      if (!changed) return prev
      const next = { ...prev, ...patch }
      writeBookingDraft(next)
      return next
    })
  }, [])

  const flowQuery = useCallback(
    () => ({
      categoryId: draftRef.current?.categoryId || categoryIdParam,
      groupId: draftRef.current?.groupId || groupIdParam,
      packageId: draftRef.current?.packageId || packageIdParam,
      ref: activeBookingIdRef.current || draftRef.current?.lastRef || bookingIdParam,
    }),
    [categoryIdParam, groupIdParam, packageIdParam, bookingIdParam],
  )

  const goStep = useCallback(
    (nextStep) => {
      const currentSearchParams = new URLSearchParams(locationRef.current.search)
      const currentStep = currentSearchParams.get('step') || 'type'
      const currentRef = currentSearchParams.get('ref') || currentSearchParams.get('bookingId')
      const targetRef = activeBookingIdRef.current || draftRef.current?.lastRef || currentRef || ''

      const query = {
        categoryId: draftRef.current?.categoryId || currentSearchParams.get('categoryId') || '',
        groupId: draftRef.current?.groupId || currentSearchParams.get('groupId') || '',
        packageId: draftRef.current?.packageId || currentSearchParams.get('packageId') || '',
        ref: targetRef,
      }
      const targetPath = buildBookingFlowPath(nextStep, query)
      const currentPathWithSearch = `${locationRef.current.pathname}${locationRef.current.search}`
      if (currentStep === nextStep && currentPathWithSearch === targetPath) {
        return
      }
      navigate(targetPath, { replace: true })
    },
    [navigate],
  )

  const leaveFlow = useCallback(() => {
    navigate(APP_HOME_LOCATION, { replace: true })
  }, [navigate])

  useEffect(() => {
    const stored = readBookingDraft()
    if (stored) {
      setDraft((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(stored)) return prev
        return stored
      })
    }
  }, [packageIdParam, categoryIdParam])

  // Pre-fill location from stored app user location if draft.address is empty
  useEffect(() => {
    if (!draft.address) {
      const loc = readAppUserLocation()
      if (loc && (loc.address || loc.city)) {
        syncDraft({
          address: loc.address || loc.city,
          lat: loc.lat || null,
          lng: loc.lng || null,
        })
      }
    }
  }, [draft.address, syncDraft])

  // Pre-fill default serviceDate and timeSlot if scheduled booking is chosen
  useEffect(() => {
    if (draft.bookingType === 'scheduled' && !draft.serviceDate) {
      const nextHour = new Date()
      nextHour.setHours(nextHour.getHours() + 2, 0, 0, 0)
      const timeStr = `${String(nextHour.getHours()).padStart(2, '0')}:00`
      syncDraft({
        serviceDate: todayISODate(),
        timeSlot: draft.timeSlot || timeStr,
      })
    }
  }, [draft.bookingType, draft.serviceDate, draft.timeSlot, syncDraft])

  useEffect(() => {
    if (!autocompleteRef.current) return
    const handleSelect = async (e) => {
      if (!e.place) return
      await e.place.fetchFields({ fields: ['location', 'formattedAddress', 'displayName'] })
      if (e.place.location) {
        syncDraft({
          lat: e.place.location.lat(),
          lng: e.place.location.lng(),
          address: e.place.formattedAddress || e.place.displayName || ''
        })
        setForceInput(true)
      }
    }
    const current = autocompleteRef.current
    current.addEventListener('gmp-placeselect', handleSelect)
    return () => current.removeEventListener('gmp-placeselect', handleSelect)
  }, [mapsLoaded, syncDraft])

  useEffect(() => {
    if (draft.address) setForceInput(true)
  }, [draft.address])

  useEffect(() => {
    if (!categoryIdParam && !groupIdParam && !packageIdParam) return
    const patch = {}
    if (categoryIdParam) patch.categoryId = categoryIdParam
    if (groupIdParam) patch.groupId = groupIdParam
    if (packageIdParam) patch.packageId = packageIdParam
    syncDraft(patch)
  }, [categoryIdParam, groupIdParam, packageIdParam, syncDraft])

  // Package Auto-Hydration: Load package details when packageId is present
  useEffect(() => {
    const pkgId = packageIdParam || draft.packageId
    if (!pkgId) return
    if (draft.packageName && draft.packageId === pkgId && draft.packagePrice && draft.isPackage) return

    let cancelled = false
    import('../../../api/packagesApi.js').then(({ fetchPublicPackageDetails }) => {
      fetchPublicPackageDetails(pkgId).then((res) => {
        if (cancelled) return
        const pkg = res.data?.package
        if (pkg) {
          syncDraft({
            entryPoint: 'package',
            isPackage: true,
            packageId: pkg._id,
            packageName: pkg.name,
            packagePrice: pkg.price,
            packageOriginalPrice: pkg.originalPrice,
            packageInclusions: pkg.inclusions || [],
            packageDuration: pkg.estimatedDurationMins || 60,
            packageBadge: pkg.badge,
            packageImage: pkg.imageUrl,
            categoryId: pkg.categoryId?._id || pkg.categoryId,
            categoryName: pkg.categoryId?.name || 'Service Package',
            subcategoryId: pkg.subcategoryId?._id || pkg.subcategoryId,
            serviceId: pkg.inclusions?.[0]?.serviceId?._id || pkg.inclusions?.[0]?.serviceId,
            serviceName: pkg.name,
            bookingType: draft.bookingType || 'scheduled',
            durationKind: 'few_hours',
            hours: pkg.estimatedDurationMins ? parseFloat((pkg.estimatedDurationMins / 60).toFixed(1)) : 1,
          })
        }
      }).catch((err) => {
        console.error('Failed to load package details for booking:', err)
      })
    }).catch(console.error)

    return () => { cancelled = true }
  }, [packageIdParam, draft.packageId, draft.packageName, draft.packagePrice, draft.isPackage, draft.bookingType, syncDraft])

  useEffect(() => {
    if (!realUser) return

    if (step === 'active' || step === 'billing' || step === 'payment') {
      if (!activeBookingId) {
        const draftLastRef = readBookingDraft()?.lastRef
        if (draftLastRef) {
          setActiveBookingId(draftLastRef)
          return
        }

        setBookingLoading(true)
        bookingsApi
          .getMyBookings()
          .then((res) => {
            const list = res.data?.bookings || []
            const active =
              list.find((b) => {
                const s = (b.status || '').toUpperCase()
                const matchesCat = !categoryIdParam || String(b.category?._id || b.category) === categoryIdParam
                return matchesCat && ['CREATED', 'BROADCASTING', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED'].includes(s)
              }) ||
              list.find((b) => ['CREATED', 'BROADCASTING', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED'].includes((b.status || '').toUpperCase()))

            if (active) {
              setActiveBookingId(active._id)
              setActiveBooking(active)
            }
          })
          .catch((err) => console.error('Failed to load user bookings:', err))
          .finally(() => setBookingLoading(false))
      } else {
        lastFetchedStatusBookingIdRef.current = activeBookingId
        setBookingLoading(true)
        bookingsApi
          .getBookingStatus(activeBookingId)
          .then((res) => {
            const b = res.data?.booking
            if (b) {
              setActiveBooking(b)
            }
          })
          .catch((err) => console.error(err))
          .finally(() => setBookingLoading(false))
      }
    } else if (activeBookingId && lastFetchedStatusBookingIdRef.current !== activeBookingId) {
      lastFetchedStatusBookingIdRef.current = activeBookingId
      bookingsApi
        .getBookingStatus(activeBookingId)
        .then((res) => {
          const b = res.data?.booking
          if (b) {
            setActiveBooking(b)
          }
        })
        .catch((err) => console.error(err))
    }
  }, [step, activeBookingId, realUser, categoryIdParam])

  useEffect(() => {
    if (!acceptedPartner) return
    const partnerKey = acceptedPartner.laborId || acceptedPartner.partner?.id || acceptedPartner.partner?._id || acceptedPartner.partnerName || 'partner'
    if (lastHandledPartnerIdRef.current === partnerKey && acceptedPartnerEvent) return
    lastHandledPartnerIdRef.current = partnerKey

    setAcceptedPartnerEvent(acceptedPartner)
    playAcceptedChime()
    const targetBookingId = activeBookingId || acceptedPartner.bookingId
    if (targetBookingId) {
      clearBookingDraft()
      navigate(`/user/tracking/${targetBookingId}`, { replace: true })
    } else if (step === 'searching') {
      goStep('active')
    }
  }, [acceptedPartner, acceptedPartnerEvent, playAcceptedChime, step, goStep, activeBookingId, navigate, clearBookingDraft])

  useEffect(() => {
    if (!bookingEvent) return
    if (bookingEvent.timestamp && bookingEvent.timestamp === lastHandledEventTimestampRef.current) {
      return
    }
    lastHandledEventTimestampRef.current = bookingEvent.timestamp || Date.now()

    const isAcceptedType =
      bookingEvent.type === 'BOOKING_ACCEPTED' ||
      (bookingEvent.type === 'BOOKING_STATUS_UPDATE' &&
        ['ACCEPTED', 'PARTIALLY_ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED'].includes(bookingEvent.data?.status))

    if (isAcceptedType) {
      setReBroadcastNotice('')
      const bId = activeBookingId || bookingEvent.data?.bookingId
      if (bId && bId !== activeBookingId) setActiveBookingId(bId)
      if (bookingEvent.data?.partner || bookingEvent.data?.partnerName) {
        setAcceptedPartnerEvent(bookingEvent.data)
      }
      playAcceptedChime()

      const partnerObj = bookingEvent.data?.partner || (bookingEvent.data?.partnerName ? {
        _id: bookingEvent.data?.laborId,
        fullName: bookingEvent.data?.partnerName,
        phone: bookingEvent.data?.partnerPhone,
        profileImageUrl: bookingEvent.data?.partnerAvatar,
        rating: bookingEvent.data?.partnerRating,
        totalReviews: bookingEvent.data?.partnerTotalReviews,
        completedBookingsCount: bookingEvent.data?.partnerCompletedBookings,
        experienceYears: bookingEvent.data?.partnerExperience,
      } : null)

      setActiveBooking((prev) => {
        const base = prev || { _id: bId }
        const pObj = partnerObj || base.laborId || base.acceptedLabourId
        return {
          ...base,
          status: bookingEvent.data?.status || 'ACCEPTED',
          startOtp: bookingEvent.data?.startOtp || base.startOtp,
          completionOtp: bookingEvent.data?.completionOtp || base.completionOtp,
          ...(pObj ? { laborId: pObj, acceptedLabourId: pObj } : {}),
          assignments: (base.assignments && base.assignments.length > 0)
            ? base.assignments.map((a, idx) => idx === 0 ? {
                ...a,
                ...(pObj ? { labourId: pObj } : {}),
                startOtp: bookingEvent.data?.startOtp || a.startOtp,
                completionOtp: bookingEvent.data?.completionOtp || a.completionOtp,
                status: 'ACCEPTED',
              } : a)
            : (pObj ? [{
                labourId: pObj,
                startOtp: bookingEvent.data?.startOtp,
                completionOtp: bookingEvent.data?.completionOtp,
                status: 'ACCEPTED',
              }] : base.assignments),
        }
      })

      if (bId) {
        clearBookingDraft()
        navigate(`/user/tracking/${bId}`, { replace: true })
        return
      }
      if (step === 'searching') {
        goStep('active')
      }
      if (bId) {
        bookingsApi.getBookingStatus(bId).then(res => {
          if (res.data?.booking) setActiveBooking(res.data.booking)
        }).catch(err => console.error(err))
      }
    } else if (bookingEvent.type === 'BOOKING_FAILED') {
      setNoMatch(true)
    } else if (bookingEvent.type === 'BOOKING_STATUS_UPDATE') {
      const newStatus = String(bookingEvent.data?.status || '').toUpperCase()
      const isRebroadcast =
        Boolean(bookingEvent.data?.reBroadcasted) ||
        (String(bookingEvent.data?.cancelledBy || '').toUpperCase() === 'LABOUR' && ['CREATED', 'BROADCASTING'].includes(newStatus))

      if (isRebroadcast) {
        lastHandledPartnerIdRef.current = null
        clearEvent()
        setAcceptedPartnerEvent(null)
        setReBroadcastNotice(
          bookingEvent.data?.message ||
            'Your previous service provider cancelled. Finding another nearby service provider...'
        )
        setActiveBooking((prev) =>
          prev
            ? {
                ...prev,
                status: bookingEvent.data?.status,
                laborId: null,
                acceptedLabourId: null,
                acceptedLabourIds: [],
                assignments: [],
                startOtp: undefined,
                completionOtp: undefined,
              }
            : null
        )
      } else {
        setActiveBooking((prev) =>
          prev
            ? {
                ...prev,
                status: bookingEvent.data?.status,
                ...(newStatus === 'CANCELLED'
                  ? {
                      cancelledBy: bookingEvent.data?.cancelledBy || prev.cancelledBy,
                      cancellationReason: bookingEvent.data?.cancellationReason || prev.cancellationReason,
                    }
                  : {}),
              }
            : null
        )
      }
      if (newStatus === 'COMPLETED') {
        const bId = activeBookingId || bookingEvent.data?.bookingId
        if (bId) {
          bookingsApi.getBookingStatus(bId).then(res => {
            if (res.data?.booking) {
              setActiveBooking(res.data.booking)
              if (res.data.booking.paymentStatus === 'PAID') {
                handleOpenReview(res.data.booking)
              }
            }
          }).catch(() => {})
        }
      }
    } else if (bookingEvent.type === 'BOOKING_CANCELLED') {
      setActiveBooking(prev => prev ? { ...prev, status: 'CANCELLED', ...bookingEvent.data } : null)
      clearBookingDraft()
    }
  }, [bookingEvent, activeBookingId, goStep, playAcceptedChime, handleOpenReview, clearBookingDraft, clearEvent, step, navigate])

  // Polling fallback to ensure instant transition when provider accepts
  const hasWorkerAssigned = Boolean(
    (typeof activeBooking?.laborId === 'object' && activeBooking.laborId?.fullName) ||
    (typeof activeBooking?.acceptedLabourId === 'object' && activeBooking.acceptedLabourId?.fullName) ||
    (activeBooking?.assignments && activeBooking.assignments.some(a => a.labourId && (a.labourId.fullName || a.labourId._id)))
  )

  useEffect(() => {
    if (!realUser || !activeBookingId) return

    const bookingStatus = (activeBooking?.status || '').toUpperCase()
    const needsPolling =
      step === 'searching' ||
      !activeBooking ||
      ['CREATED', 'BROADCASTING', 'PARTIALLY_ACCEPTED'].includes(bookingStatus) ||
      (['ACCEPTED', 'ASSIGNED'].includes(bookingStatus) && !hasWorkerAssigned)

    if (!needsPolling) return

    const interval = setInterval(() => {
      bookingsApi
        .getBookingStatus(activeBookingId)
        .then((res) => {
          const fetchedBooking = res.data?.booking
          if (!fetchedBooking) return

          setActiveBooking(fetchedBooking)
          const s = (fetchedBooking.status || '').toUpperCase()

          if (s === 'CANCELLED' || s === 'FAILED' || s === 'REJECTED') {
            clearBookingDraft()
            return
          }

          const workerAssigned = Boolean(
            (typeof fetchedBooking.laborId === 'object' && fetchedBooking.laborId?.fullName) ||
            (typeof fetchedBooking.acceptedLabourId === 'object' && fetchedBooking.acceptedLabourId?.fullName) ||
            (fetchedBooking.assignments && fetchedBooking.assignments.some(a => a.labourId && (a.labourId.fullName || a.labourId._id)))
          )
          const isNowAccepted = ['ACCEPTED', 'PARTIALLY_ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED', 'COMPLETED'].includes(s) || workerAssigned

          if (isNowAccepted && (step === 'searching' || !hasWorkerAssigned)) {
            playAcceptedChime()
            clearBookingDraft()
            navigate(`/user/tracking/${activeBookingId}`, { replace: true })
            return
          }
        })
        .catch((err) => {
          console.warn('[Booking Polling]', err.message)
        })
    }, 3000)

    return () => clearInterval(interval)
  }, [realUser, activeBookingId, activeBooking?.status, hasWorkerAssigned, step, goStep, playAcceptedChime, navigate, clearBookingDraft])

  useEffect(() => {
    const cid = categoryIdParam
    const gid = groupIdParam
    if (!cid) return

    const current = readBookingDraft()
    if (current?.categoryName && (!gid || current?.groupName) && current?.minHours !== undefined && current?.chargeType !== undefined) return

    let cancelled = false
    const loc = readAppUserLocation()
    fetchLabourCategoriesGrouped(loc?.lat, loc?.lng, loc?.city, loc?.address)
      .then((res) => {
        if (cancelled) return
        const groups = res.data?.groups ?? []
        for (const g of groups) {
          if (gid && String(g._id) !== gid) continue
          const cat = (g.categories || []).find((c) => String(c._id) === String(cid))
          if (cat) {
            const srv = current?.serviceId ? (cat.services || []).find(s => String(s._id) === current.serviceId) : (cat.services || [])[0]
            const srvCt = srv?.chargeType || 'PER_HOUR'
            const srvMinH = srvCt === 'PER_HOUR' && Number(srv?.minHours) > 0 ? Number(srv.minHours) : 0
            const srvMaxH = srvCt === 'PER_HOUR' && Number(srv?.maxHours) > 0 ? Number(srv.maxHours) : 0
            syncDraft({
              categoryId: String(cat._id),
              serviceId: srv ? String(srv._id) : String(cat._id),
              categoryName: cat.name || '',
              serviceName: srv ? srv.name : '',
              chargeType: srvCt,
              unitName: srv?.unitName || '',
              groupId: String(g._id),
              groupName: g.name || '',
              minHours: srvMinH,
              maxHours: srvMaxH,
              ...(srvCt === 'PER_HOUR'
                ? (srvMinH > 0 && !(Number(current?.hours) >= srvMinH) ? { hours: srvMinH } : {})
                : { hours: 1 }),
            })
            return
          }
        }
      })
      .catch(() => { })

    return () => {
      cancelled = true
    }
  }, [categoryIdParam, groupIdParam, syncDraft])

  useEffect(() => {
    if (realUser?.role !== 'contractor') return
    let cancelled = false
    const loc = readAppUserLocation()
    fetchLabourCategoriesGrouped(loc?.lat, loc?.lng, loc?.city, loc?.address)
      .then((res) => {
        if (cancelled) return
        const groups = res.data?.groups ?? []
        let allServices = []
        for (const g of groups) {
          for (const c of (g.categories || [])) {
            for (const s of (c.services || [])) {
              const sPrice = getServiceChargePrice(s)
              const sCt = s.chargeType || 'PER_HOUR'
              const rateSuffix = sCt === 'UNIT_WISE'
                ? `/${s.unitName || 'unit'}`
                : sCt === 'NONE'
                  ? ' (Fixed)'
                  : (s.minHours === 0.5 ? '/30min' : '/hr')
              const displayAmt = sCt === 'PER_HOUR' && s.minHours === 0.5 ? Math.round(sPrice / 2) : sPrice
              allServices.push({ 
                ...s, 
                categoryName: c.name, 
                groupName: g.name,
                label: `${s.name} - ₹${displayAmt}${rateSuffix}`,
                value: String(s._id)
              })
            }
          }
        }
        setAvailableServicesList(allServices)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [realUser])

  const [paymentModes, setPaymentModes] = useState({ cashEnabled: true, onlineEnabled: true })
  
  useEffect(() => {
    let cancelled = false
    getPublicSettings().then(res => {
      if (!cancelled && res.data?.paymentModes) {
        setPaymentModes(res.data.paymentModes)
      }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (location.pathname !== BOOKING_FLOW_PATH) return
    if (step === 'active' || step === 'payment' || step === 'billing') return // allow active flows without a draft
    if (!draft.categoryId && !categoryIdParam && !draft.packageId && !packageIdParam) {
      // If they somehow enter without a category or package, they need to pick one.
      navigate('/user/search', { replace: true })
    }
  }, [categoryIdParam, draft.categoryId, draft.packageId, packageIdParam, navigate, location.pathname, step])

  useEffect(() => {
    if (location.pathname !== BOOKING_FLOW_PATH) return
    if (step !== 'type' || !draft.bookingType) return
    if (draft.entryPoint !== 'category') return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      goStep('details')
    })
    return () => {
      cancelled = true
    }
  }, [draft.bookingType, draft.entryPoint, goStep, location.pathname, step])

  useEffect(() => {
    if (step !== 'details') return
    if (window.google?.maps?.places && window.google?.maps?.Map) {
      initMaps()
      return
    }

    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY
    if (!apiKey) return

    if (!document.querySelector('#google-maps-script')) {
      const script = document.createElement('script')
      script.id = 'google-maps-script'
      script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places`
      script.async = true
      script.onload = initMaps
      document.head.appendChild(script)
    } else {
      const script = document.querySelector('#google-maps-script')
      script.addEventListener('load', initMaps)
    }

    function initMaps() {
      setMapsLoaded(true)

      if (mapRef.current && !mapInstance.current) {
        const currentPos = {
          lat: draft.lat || 28.7041,
          lng: draft.lng || 77.1025
        }

        mapInstance.current = new window.google.maps.Map(mapRef.current, {
          center: currentPos,
          zoom: 15,
          disableDefaultUI: true,
          zoomControl: true,
        })

        markerInstance.current = new window.google.maps.Marker({
          position: currentPos,
          map: mapInstance.current,
          draggable: true,
          animation: window.google.maps.Animation.DROP,
        })

        markerInstance.current.addListener('dragend', () => {
          const pos = markerInstance.current.getPosition()
          const lat = pos.lat()
          const lng = pos.lng()

          const geocoder = new window.google.maps.Geocoder()
          geocoder.geocode({ location: pos }, (results, status) => {
            if (status === 'OK' && results[0]) {
              syncDraft({ lat, lng, address: results[0].formatted_address })
            } else {
              syncDraft({ lat, lng })
            }
          })
        })
      }
    }
  }, [step, syncDraft])

  useEffect(() => {
    if (step !== 'summary') {
      if (calculatedBill) setCalculatedBill(null)
      return
    }

    if (calculatedBill && (calculatedBill.totalAmount > 0 || calculatedBill.subTotal > 0)) {
      return
    }

    if (!draft.categoryId && !draft.serviceId && !draft.packageId && !packageIdParam) {
      goStep('type')
      return
    }

    let cancelled = false
    setIsCalculating(true)
    const hours = resolveDraftBookingHours(draft)
    bookingsApi.calculateBill({
      serviceId: draft.serviceId || draft.categoryId,
      subServiceId: draft.subServiceId || undefined,
      packageId: draft.packageId || packageIdParam || undefined,
      hours,
      quantity: draft.quantity || 1,
      address: draft.address,
      ...(realUser?.role === 'contractor' ? { contractorServices: draft.contractorServices } : {})
    }).then(res => {
      if (!cancelled && res.data) {
        setCalculatedBill(res.data)
        syncDraft({ billAmount: res.data.totalAmount })
      }
    }).catch(err => {
      if (!cancelled) {
        setFormError(err.message || 'Failed to calculate bill.')
        goStep('details')
      }
    }).finally(() => {
      if (!cancelled) setIsCalculating(false)
    })
    return () => { cancelled = true }
  }, [step, calculatedBill, draft.categoryId, draft.serviceId, draft.subServiceId, draft.packageId, draft.bookingType, draft.durationKind, draft.durationDays, draft.chargeType, draft.minHours, draft.maxHours, draft.hours, draft.quantity, draft.address, goStep, syncDraft])

  useEffect(() => {
    if (mapInstance.current && markerInstance.current && draft.lat && draft.lng) {
      const pos = { lat: draft.lat, lng: draft.lng }
      mapInstance.current.panTo(pos)
      markerInstance.current.setPosition(pos)
    }
  }, [draft.lat, draft.lng])

  const pickLocation = () => {
    if (!navigator.geolocation) return
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude
        const lng = pos.coords.longitude
        if (window.google?.maps?.Geocoder) {
          const geocoder = new window.google.maps.Geocoder()
          geocoder.geocode({ location: { lat, lng } }, (results, status) => {
            if (status === 'OK' && results[0]) {
              syncDraft({ lat, lng, address: results[0].formatted_address })
              setForceInput(true)
            } else {
              syncDraft({ lat, lng })
            }
          })
        } else {
          syncDraft({ lat, lng })
        }
      },
      () => { },
      { enableHighAccuracy: true, timeout: 10_000 },
    )
  }

  const applySavedAddress = () => {
    setAddressSheetOpen(true)
  }

  const handleSelectAddressFromSheet = (saved) => {
    if (saved) {
      const displayAddress = saved.addressDetails
        ? `${saved.addressDetails}, ${saved.locationText}`
        : saved.locationText || saved.address || ''
      syncDraft({
        address: displayAddress,
        lat: saved.lat,
        lng: saved.lng,
      })
      if (mapInstance.current && saved.lat && saved.lng) {
        mapInstance.current.panTo({ lat: saved.lat, lng: saved.lng })
        if (markerInstance.current) {
          markerInstance.current.setPosition({ lat: saved.lat, lng: saved.lng })
        }
      }
      setForceInput(true)
      setFormError('')
    }
  }

  const validateDetails = () => {
    if (realUser?.role === 'contractor') {
      if (!draft.companyName?.trim()) {
        setFormError('Please enter a Company Name.')
        return false
      }
      if (!draft.gstNumber?.trim()) {
        setFormError('Please enter a GST Number.')
        return false
      }
      if (!draft.projectName?.trim()) {
        setFormError('Please enter a Project Name.')
        return false
      }
      if (!draft.siteContactNumber?.trim()) {
        setFormError('Please enter a Site Contact Number.')
        return false
      }
    }

    if (!draft.address?.trim()) {
      setFormError('Add your work location to continue.')
      return false
    }

    const now = new Date()
    const hh = String(now.getHours()).padStart(2, '0')
    const mm = String(now.getMinutes()).padStart(2, '0')
    const currentIstStr = `${hh}:${mm}`

    if (draft.bookingType === 'scheduled') {
      if (!draft.serviceDate) {
        setFormError('Choose a date for scheduled booking.')
        return false
      }
      if (draft.serviceDate < todayISODate()) {
        setFormError('Date cannot be in the past.')
        return false
      }
      if (!draft.timeSlot) {
        setFormError('Pick a start time.')
        return false
      }
      if (draft.serviceDate === todayISODate() && draft.timeSlot < currentIstStr) {
        setFormError('Start time cannot be in the past.')
        return false
      }
    }
    setFormError('')
    return true
  }

  const [isPaying, setIsPaying] = useState(false)
  const completedBill = useMemo(() => calculateCompletedBookingBill(activeBooking), [activeBooking])

  // Contractor bookings are online only; otherwise follow the admin's enabled payment modes
  const isContractorPayer = realUser?.role === 'contractor' || completedBill.isContractorBooking
  const showBillingCash = !isContractorPayer && paymentModes?.cashEnabled !== false
  const showBillingOnline = isContractorPayer || paymentModes?.onlineEnabled !== false

  const [isSwitchingMethod, setIsSwitchingMethod] = useState(false)

  // Saved on the server straight away so the provider knows whether to collect cash
  const handleSelectBillingMethod = async (method) => {
    if (!activeBooking?._id || isSwitchingMethod || activeBooking.paymentMethod === method) return
    setIsSwitchingMethod(true)
    try {
      await bookingsApi.updatePaymentMethod(activeBooking._id, method)
      setActiveBooking(prev => prev ? { ...prev, paymentMethod: method } : prev)
      syncDraft({ paymentMethod: method })
    } catch (err) {
      alert(err.message || 'Could not change the payment method. Please try again.')
    } finally {
      setIsSwitchingMethod(false)
    }
  }

  // Picks up the provider's cash confirmation even if the socket event is missed
  const syncBillingBooking = useCallback((b) => {
    if (b.paymentStatus === 'PAID' && activeBooking?.paymentStatus !== 'PAID') {
      handleOpenReview()
    }
    setActiveBooking(prev => (prev && JSON.stringify(prev) === JSON.stringify(b) ? prev : b))
  }, [activeBooking?.paymentStatus, handleOpenReview])
  useBookingLiveSync({
    bookingId: activeBooking?._id,
    enabled: step === 'billing' && !isSwitchingMethod && activeBooking?.paymentStatus !== 'PAID',
    onBooking: syncBillingBooking,
  })

  const handlePayNow = async () => {
    if (!activeBooking) return
    setIsPaying(true)
    try {
      const razorpayLoaded = await loadRazorpay()
      if (!razorpayLoaded) {
        alert('Payment gateway failed to load. Please try again.')
        return
      }
      const payAmount = completedBill.isContractorBooking
        ? completedBill.completedTotalAmount
        : activeBooking.totalAmount

      const payRes = await paymentsApi.initPayment({
        amount: payAmount,
        purpose: 'BOOKING',
        bookingId: activeBooking._id,
      })
      const order = payRes.data?.order
      if (!order) throw new Error('Payment initialization failed')

      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_placeholder',
        amount: order.amount,
        currency: order.currency || 'INR',
        order_id: order.id,
        name: 'A2Z',
        description: `Payment for Booking`,
        prefill: {
          name: realUser?.fullName || '',
          contact: realUser?.phone || '',
          email: realUser?.email || ''
        },
        handler: async function (response) {
          try {
            await paymentsApi.verifyPayment({
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            })
            // Payment successful!
            setActiveBooking(prev => prev ? { ...prev, paymentStatus: 'PAID' } : null)
            if (activeBooking?.type === 'SCHEDULED') {
              setPaymentSuccess(true)
            } else {
              handleOpenReview()
            }
          } catch (err) {
            alert('Payment verification failed. Contact support.')
          }
        },
        modal: {
          ondismiss: () => {
            setIsPaying(false)
          }
        },
        theme: { color: '#015F6C' },
      }

      const rzp = new window.Razorpay(options)
      rzp.open()
    } catch (err) {
      alert(err.message || 'Payment failed')
    } finally {
      setIsPaying(false)
    }
  }

  const handleReviewBooking = async () => {
    if (!validateDetails()) return
    setIsCalculating(true)
    try {
      const hours = resolveDraftBookingHours(draft)
      const res = await bookingsApi.calculateBill({
        serviceId: draft.serviceId || draft.categoryId, // Fallback
        subServiceId: draft.subServiceId || undefined,
        packageId: draft.packageId || packageIdParam || undefined,
        hours,
        quantity: draft.quantity || 1,
        address: draft.address,
        ...(realUser?.role === 'contractor' ? { contractorServices: draft.contractorServices } : {})
      })
      setCalculatedBill(res.data)
      syncDraft({ billAmount: res.data.totalAmount })

      const modes = res.data.paymentModes || { cashEnabled: true, onlineEnabled: true }
      let currentPaymentMethod = draft.paymentMethod || 'CASH'
      
      if (realUser?.role === 'contractor') {
        currentPaymentMethod = 'ONLINE'
      } else if (currentPaymentMethod !== 'WALLET') {
        if (currentPaymentMethod === 'CASH' && !modes.cashEnabled && modes.onlineEnabled) {
          currentPaymentMethod = 'ONLINE'
        } else if (currentPaymentMethod === 'ONLINE' && !modes.onlineEnabled && modes.cashEnabled) {
          currentPaymentMethod = 'CASH'
        }
      }
      
      if (currentPaymentMethod !== draft.paymentMethod) {
        syncDraft({ paymentMethod: currentPaymentMethod })
      }

      goStep('summary')
    } catch (err) {
      setFormError(err.message || 'Failed to calculate bill.')
    } finally {
      setIsCalculating(false)
    }
  }

  // Only a limited share of the wallet balance can be used; the rest is paid by Cash / Online
  const walletUsable = Number(calculatedBill?.walletInfo?.walletDeduction || 0)
  const walletPct = Number(calculatedBill?.walletInfo?.percentage || 0)
  const walletActive = Boolean(useWallet && walletUsable > 0)
  const walletCoversBill = walletActive && walletUsable >= Number(calculatedBill?.totalAmount || 0)
  const minimumBooking = calculatedBill?.minimumBooking
  const isBelowMinimumBooking = Boolean(minimumBooking && minimumBooking.isMet === false)

  // If the bill changes so the wallet can no longer be used, switch the wallet toggle off
  useEffect(() => {
    if (calculatedBill && useWallet && !(walletUsable > 0)) setUseWallet(false)
  }, [calculatedBill, useWallet, walletUsable])

  // "Search again": restart the provider search for the SAME booking (no duplicate booking)
  const handleResearch = async () => {
    const bookingIdToRetry = activeBookingId || activeBooking?._id
    if (!bookingIdToRetry) {
      setNoMatch(false)
      confirmBooking()
      return
    }
    setResearching(true)
    try {
      const res = await bookingsApi.researchBooking(bookingIdToRetry)
      const fresh = res?.data?.booking
      setActiveBooking((prev) => ({ ...(prev || {}), ...(fresh || {}), status: 'BROADCASTING' }))
      setNoMatch(false)
      setReBroadcastNotice('')
      goStep('searching')
    } catch (err) {
      console.error(err)
      alert(err?.message || 'Could not restart the search. Please try again.')
    } finally {
      setResearching(false)
    }
  }

  const confirmBooking = async () => {
    if (!validateDetails()) return
    if (isBelowMinimumBooking) {
      setFormError(
        minimumBooking?.message ||
          `Minimum booking amount of ₹${Number(minimumBooking?.minimumAmount || 0).toLocaleString('en-IN')} is required.`
      )
      return
    }
    if (!realUser) {
      navigate('/auth', { replace: true, state: { from: location.pathname + location.search } })
      return
    }
    try {
      const coords = await ensureCoords(draft.address, draft.lat, draft.lng)
      if (!coords) {
        setFormError(LOCATION_NOT_FOUND_MESSAGE)
        goStep('details')
        return
      }
      writeAppUserLocation({ address: draft.address.trim(), ...coords })

      const uploadedImageUrls = []
      for (const file of imageFiles) {
        const res = await uploadMedia(file, 'job-posters')
        const url = assetUrlFromUpload(res)
        if (url) uploadedImageUrls.push(url)
      }

      const days = durationKindToDays(draft.durationKind, draft.durationDays)
      const hours = resolveDraftBookingHours(draft)
      const payload = {
        serviceId: draft.serviceId || draft.categoryId,
        subServiceId: draft.subServiceId || undefined,
        subServiceName: draft.subServiceName || undefined,
        packageId: draft.packageId || packageIdParam || undefined,
        type: draft.bookingType === 'scheduled' ? 'SCHEDULED' : 'INSTANT',
        locationText: draft.address.trim(),
        lat: coords.lat,
        lng: coords.lng,
        // WALLET only when the allowed wallet share covers the whole bill. Otherwise Cash / Online as chosen.
        paymentMethod: walletCoversBill
          ? 'WALLET'
          : (realUser?.role === 'contractor'
            ? 'ONLINE'
            : (draft.paymentMethod && draft.paymentMethod !== 'WALLET' ? draft.paymentMethod : 'CASH')),
        notes: draft.notes,
        durationKind: draft.durationKind,
        durationDays: days,
        hours,
        quantity: draft.quantity || 1,
        timeSlot: draft.timeSlot,
        scheduledAt: draft.serviceDate,
        imageNames: uploadedImageUrls,
        useWallet: walletActive,
        ...(realUser?.role === 'contractor' ? {
          contractorInfo: {
            companyName: draft.companyName,
            gstNumber: draft.gstNumber,
            projectName: draft.projectName,
            siteContactNumber: draft.siteContactNumber,
            services: draft.contractorServices || [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }]
          }
        } : {})
      }

      const res = await bookingsApi.createBooking(payload)
      const createdBooking = res.data.booking
      setActiveBookingId(createdBooking._id)
      setActiveBooking(createdBooking)
      patchBookingDraft({ lastRef: createdBooking._id })
      setNoMatch(false)

      // Mirrors the backend's CRON_BROADCAST_LEAD_MS: a scheduled job more than 65 mins away
      // isn't broadcast to providers yet (broadcastCron.js picks it up closer to the slot), so
      // show the "scheduled" confirmation instead of a live "searching" screen that never resolves.
      const scheduledAtDate = draft.bookingType === 'scheduled' && draft.serviceDate && draft.timeSlot
        ? new Date(`${draft.serviceDate}T${draft.timeSlot}:00`)
        : null
      const isDeferredScheduled = Boolean(
        scheduledAtDate &&
        !isNaN(scheduledAtDate.getTime()) &&
        scheduledAtDate.getTime() - Date.now() > BROADCAST_DEFER_THRESHOLD_MS
      )

      goStep(isDeferredScheduled ? 'scheduled_success' : 'searching')
    } catch (err) {
      console.error(err)
      const isRestricted =
        err.status === 403 ||
        err.statusCode === 403 ||
        err.data?.isRestricted ||
        String(err.message || '').toLowerCase().includes('restrict')

      if (err?.code === 'MINIMUM_BOOKING_AMOUNT_NOT_MET' && err?.data?.minimumBooking) {
        setCalculatedBill((prev) => (prev ? { ...prev, minimumBooking: err.data.minimumBooking } : prev))
        setFormError(err.message)
      } else if (isRestricted) {
        setRestrictionError({
          message: err.message || 'Your account is currently restricted from creating new bookings.',
          restrictedUntil: err.data?.restrictedUntil,
          reason: err.data?.reason,
        })
      } else {
        alert(err.message || 'Failed to create booking')
      }
    } finally {
      setIsCreating(false)
    }
  }

  const effectivePartnerData = acceptedPartnerEvent || acceptedPartner
  const rawLabor = activeBooking?.laborId
  const rawAcceptedLabor = activeBooking?.acceptedLabourId
  const assignmentLabor = activeBooking?.assignments?.[0]?.labourId
  const eventPartner = effectivePartnerData?.partner ? {
    _id: effectivePartnerData.partner.id || effectivePartnerData.partner._id || effectivePartnerData.laborId,
    fullName: effectivePartnerData.partner.name || effectivePartnerData.partner.fullName || effectivePartnerData.partnerName,
    phone: effectivePartnerData.partner.phone || effectivePartnerData.partnerPhone,
    profileImageUrl: effectivePartnerData.partner.profileImageUrl || effectivePartnerData.partnerAvatar,
    rating: effectivePartnerData.partner.rating ?? effectivePartnerData.partnerRating,
    totalReviews: effectivePartnerData.partner.totalReviews ?? effectivePartnerData.partnerTotalReviews,
    completedBookingsCount: effectivePartnerData.partner.completedBookingsCount ?? effectivePartnerData.partnerCompletedBookings,
    experienceYears: effectivePartnerData.partnerExperience,
  } : (effectivePartnerData?.partnerName ? {
    _id: effectivePartnerData.laborId || effectivePartnerData.partner?.id,
    fullName: effectivePartnerData.partnerName,
    phone: effectivePartnerData.partnerPhone,
    profileImageUrl: effectivePartnerData.partnerAvatar,
    rating: effectivePartnerData.partnerRating,
    totalReviews: effectivePartnerData.partnerTotalReviews,
    completedBookingsCount: effectivePartnerData.partnerCompletedBookings,
    experienceYears: effectivePartnerData.partnerExperience,
  } : null)

  const worker =
    (typeof rawLabor === 'object' && rawLabor?.fullName ? rawLabor : null) ||
    (typeof rawAcceptedLabor === 'object' && rawAcceptedLabor?.fullName ? rawAcceptedLabor : null) ||
    (typeof assignmentLabor === 'object' && assignmentLabor?.fullName ? assignmentLabor : null) ||
    eventPartner ||
    (typeof rawLabor === 'object' && rawLabor?._id ? rawLabor : null) ||
    (typeof rawAcceptedLabor === 'object' && rawAcceptedLabor?._id ? rawAcceptedLabor : null) ||
    (typeof assignmentLabor === 'object' && assignmentLabor?._id ? assignmentLabor : null)

  const bookingStatus = (activeBooking?.status || effectivePartnerData?.status || '').toUpperCase()
  const isTerminal = ['CANCELLED', 'FAILED', 'REJECTED'].includes(bookingStatus)
  const isAccepted =
    !isTerminal &&
    (['ACCEPTED', 'PARTIALLY_ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED', 'COMPLETED'].includes(bookingStatus) ||
      Boolean(worker?.fullName || (activeBooking?.assignments && activeBooking.assignments.length > 0) || activeBooking?.acceptedLabourId))

  const displayStartOtp =
    activeBooking?.assignments?.[0]?.startOtp ||
    activeBooking?.startOtp ||
    effectivePartnerData?.startOtp

  const displayCompletionOtp =
    activeBooking?.assignments?.[0]?.completionOtp ||
    activeBooking?.completionOtp ||
    effectivePartnerData?.completionOtp

  useEffect(() => {
    if ((step === 'searching' || step === 'active') && isAccepted) {
      const targetId = activeBookingId || effectivePartnerData?.bookingId
      if (targetId) {
        clearBookingDraft()
        navigate(`/user/tracking/${targetId}`, { replace: true })
      } else if (step === 'searching') {
        goStep('active')
      }
    }
  }, [step, isAccepted, activeBookingId, effectivePartnerData, navigate, goStep, clearBookingDraft])

  const wizardIndex = step === 'type' ? 0 : step === 'details' ? 1 : step === 'summary' ? 2 : 3

  if (step === 'scheduled_success') {
    return (
      <div className="space-y-4 pb-8">
        <AppStackScreenHeader title="Booking confirmed" onBack={() => navigate('/user')} />
        <GlassPanel className="p-6 text-center">
          <CheckCircle2 className="mx-auto h-16 w-16 text-blue-600" aria-hidden />
          <p className="mt-4 text-lg font-black text-slate-900">Your job is scheduled!</p>
          {(draft.isPackage || draft.packageName) && (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-brand/10 px-3 py-1 text-xs font-extrabold text-brand">
              <Package className="h-3.5 w-3.5" />
              <span>{draft.packageName}</span>
            </div>
          )}
          <p className="mt-2 text-sm font-medium text-slate-600">
            We have confirmed your requirement. A service provider will be assigned to you before your scheduled time.
          </p>
          <div className="mt-4 text-left rounded-xl bg-slate-50 border border-slate-100 p-4 space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-slate-500 font-semibold">Date</span>
              <span className="text-slate-900 font-bold">{new Date(draft.serviceDate).toLocaleDateString()}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-slate-500 font-semibold">Time</span>
              <span className="text-slate-900 font-bold">{draft.timeSlot}</span>
            </div>
          </div>
          <motion.div className="mt-6 flex flex-col gap-2">
            <BookingPrimaryButton type="button" onClick={() => {
              window.scrollTo(0, 0);
              const targetId = activeBookingId || readBookingDraft()?.lastRef;
              clearBookingDraft();
              if (targetId) {
                navigate(`/user/tracking/${targetId}`, { replace: true });
              } else {
                navigate('/user/my-bookings', { replace: true });
              }
            }}>
              Track Booking & Service Provider
            </BookingPrimaryButton>
            <AppButton type="button" variant="secondary" onClick={() => { window.scrollTo(0, 0); clearBookingDraft(); navigate('/user', { replace: true }) }}>
              Back to home
            </AppButton>
          </motion.div>
        </GlassPanel>
      </div>
    )
  }

  const isFailedBooking = (activeBooking?.status || '').toUpperCase() === 'FAILED'

  if (step === 'searching' && !noMatch && !isFailedBooking) {
    const isCancelled = ['CANCELLED', 'REJECTED'].includes((activeBooking?.status || '').toUpperCase())
    if (isCancelled) {
      return (
        <div className="flex min-h-[60vh] flex-col items-center justify-center space-y-4 py-16 px-4 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-rose-100 text-rose-600 shadow-sm">
            <AlertCircle className="h-8 w-8" />
          </div>
          <h3 className="text-xl font-black text-slate-900">Booking Cancelled</h3>
          <p className="text-xs font-medium text-slate-500 max-w-xs">
            This service booking was cancelled. No service partner will be assigned.
          </p>
          <button
            type="button"
            onClick={() => {
              clearBookingDraft()
              navigate('/user', { replace: true })
            }}
            className="mt-2 rounded-xl bg-slate-900 px-6 py-3 text-xs font-bold text-white shadow-sm hover:bg-slate-800 transition active:scale-95"
          >
            Return to Home
          </button>
        </div>
      )
    }

    if (isAccepted) {
      return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center space-y-3 py-16 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
          <p className="text-sm font-bold text-slate-700">Connecting with your assigned provider...</p>
        </div>
      )
    }

    // Deferred scheduled booking: still sitting in CREATED, not yet broadcast to providers (the admin's
    // broadcastLeadMinutes window hasn't opened yet). Show a calm "waiting" screen instead of the live
    // "Matching service provider" radar, which would otherwise spin indefinitely with nothing happening.
    const isDeferredScheduledWaiting =
      draft.bookingType === 'scheduled' &&
      (activeBooking?.status || '').toUpperCase() === 'CREATED'

    if (isDeferredScheduledWaiting) {
      const hasProviderCancelled =
        Boolean(reBroadcastNotice) ||
        (activeBooking?.cancellationRecordId?.reBroadcasted && activeBooking?.cancellationRecordId?.cancellationStatus === 'CANCELLED') ||
        Boolean(activeBooking?.reBroadcastReason)
      return (
        <div className="space-y-4 pb-8">
          <AppStackScreenHeader title="Booking scheduled" onBack={() => {
            clearBookingDraft()
            navigate('/user', { replace: true })
          }} />
          <GlassPanel className="p-6 text-center">
            <Clock className="mx-auto h-16 w-16 text-blue-600" aria-hidden />
            <p className="mt-4 text-lg font-black text-slate-900">
              {hasProviderCancelled ? 'Finding Replacement Service Provider' : 'Your job is scheduled!'}
            </p>
            <p className="mt-2 text-sm font-medium text-slate-600">
              {hasProviderCancelled
                ? (reBroadcastNotice ||
                  (activeBooking?.reBroadcastReason
                    ? `Previous provider unavailable (${activeBooking.reBroadcastReason}). We are matching a replacement provider for your scheduled date and time.`
                    : 'Your previous service provider cancelled. We are matching a replacement provider for your scheduled date and time.'))
                : "We'll start matching you with a nearby service provider closer to your scheduled time. You'll get a notification the moment one accepts."}
            </p>
            <div className="mt-4 text-left rounded-xl bg-slate-50 border border-slate-100 p-4 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-slate-500 font-semibold">Date</span>
                <span className="text-slate-900 font-bold">{draft.serviceDate ? new Date(draft.serviceDate).toLocaleDateString() : '-'}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-500 font-semibold">Time</span>
                <span className="text-slate-900 font-bold">{draft.timeSlot || '-'}</span>
              </div>
            </div>
            <motion.div className="mt-6 flex flex-col gap-2">
              <AppButton type="button" variant="secondary" onClick={() => { window.scrollTo(0, 0); navigate('/user/my-bookings') }}>
                View My Bookings
              </AppButton>
              <button
                type="button"
                onClick={() => {
                  if (activeBooking && activeBooking._id) {
                    setCancelModalOpen(true)
                  } else {
                    clearBookingDraft()
                    navigate('/user', { replace: true })
                  }
                }}
                className="w-full rounded-2xl border border-rose-200 bg-rose-50/80 py-3.5 px-4 text-sm font-bold text-rose-700 hover:bg-rose-100 hover:border-rose-300 transition shadow-sm active:scale-95"
              >
                Cancel Booking
              </button>
            </motion.div>
          </GlassPanel>
          <CancelBookingModal
            open={cancelModalOpen}
            booking={activeBooking}
            onClose={() => setCancelModalOpen(false)}
            onSuccess={(updatedBooking) => {
              clearBookingDraft()
              if (updatedBooking) {
                setActiveBooking(updatedBooking)
              }
            }}
          />
        </div>
      )
    }

    return (
      <div className="pb-8">
        <AppStackScreenHeader title="Matching service provider" onBack={() => {
          clearBookingDraft()
          navigate('/user', { replace: true })
        }} />
        <BookingServiceHighlight categoryName={draft.categoryName} serviceName={realUser?.role === 'contractor' && contractorServiceNames ? contractorServiceNames : draft.serviceName} />

        {(reBroadcastNotice ||
          (activeBooking?.cancellationRecordId?.reBroadcasted && activeBooking?.cancellationRecordId?.cancellationStatus === 'CANCELLED') ||
          Boolean(activeBooking?.reBroadcastReason)) && (
          <div className="px-4 mt-4">
            <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-3.5 text-left">
              <p className="text-xs font-extrabold text-amber-950">Previous Service Provider Cancelled</p>
              <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                {reBroadcastNotice ||
                  (activeBooking?.reBroadcastReason
                    ? `Previous provider unavailable (${activeBooking.reBroadcastReason}). Searching for another nearby provider for you...`
                    : 'Your previous service provider cancelled. Searching for another nearby provider for you...')}
              </p>
            </div>
          </div>
        )}

        <div className="px-4 mt-6">
          <div className="lc-booking-flow-card">
            <p className="lc-booking-flow-label mb-2">Booking Details</p>
            <div className="space-y-2 text-sm text-slate-700">
              <div className="flex justify-between">
                <span className="font-semibold text-slate-500">Date</span>
                <span className="font-medium text-slate-900">{draft.bookingType === 'scheduled' ? new Date(draft.serviceDate).toLocaleDateString() : 'ASAP'}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-semibold text-slate-500">Time</span>
                <span className="font-medium text-slate-900">{draft.bookingType === 'scheduled' ? draft.timeSlot : 'Earliest available'}</span>
              </div>
              <div className="flex flex-col">
                <span className="font-semibold text-slate-500">Location</span>
                <span className="line-clamp-2 mt-0.5 text-slate-900 font-medium">{draft.address}</span>
              </div>
              <div className="flex justify-between border-t border-slate-100 pt-2 font-bold text-slate-900 mt-2">
                <span>Total Bill</span>
                <span>₹{draft.billAmount?.toLocaleString('en-IN') || 0}</span>
              </div>
            </div>
          </div>
        </div>

        <BookingFindingScreen
          categoryLabel={draft.categoryName}
          onComplete={() => { }}
          onNoMatch={() => { }}
        />

        <div className="px-4 mt-2">
          <button
            type="button"
            onClick={() => {
              if (activeBooking && activeBooking._id && !['CANCELLED', 'COMPLETED'].includes((activeBooking.status || '').toUpperCase())) {
                setCancelModalOpen(true)
              } else {
                clearBookingDraft()
                navigate('/user', { replace: true })
              }
            }}
            className="w-full rounded-2xl border border-rose-200 bg-rose-50/80 py-3.5 px-4 text-sm font-bold text-rose-700 hover:bg-rose-100 hover:border-rose-300 transition shadow-sm flex items-center justify-center gap-2 active:scale-95"
          >
            <span>Cancel Search</span>
          </button>
        </div>

        <CancelBookingModal
          open={cancelModalOpen}
          booking={activeBooking}
          onClose={() => setCancelModalOpen(false)}
          onSuccess={(updatedBooking) => {
            clearBookingDraft()
            if (updatedBooking) {
              setActiveBooking(updatedBooking)
            }
          }}
        />
      </div>
    )
  }

  if (noMatch || (step === 'searching' && isFailedBooking)) {
    return (
      <div className="space-y-4 pb-8">
        <AppStackScreenHeader title="No match" onBack={() => { window.scrollTo(0, 0); navigate('/user') }} />
        <GlassPanel className="p-6 text-center">
          <AlertCircle className="mx-auto h-10 w-10 text-amber-500" aria-hidden />
          <p className="mt-3 text-sm font-bold text-slate-900">Service providers are currently not available</p>
          <p className="mt-2 text-xs text-slate-600">Please try searching again in a few minutes.</p>
          <motion.div className="mt-5 flex flex-col gap-2">
            <BookingPrimaryButton type="button" onClick={handleResearch} disabled={researching}>
              {researching ? 'Searching…' : 'Search again'}
            </BookingPrimaryButton>
            <AppButton type="button" variant="secondary" onClick={() => { window.scrollTo(0, 0); navigate('/user') }}>
              Cancel
            </AppButton>
          </motion.div>
        </GlassPanel>
      </div>
    )
  }

  if (step === 'active' || step === 'payment' || step === 'billing') {
    const booking = activeBooking
    const statusSequence = ['CREATED', 'BROADCASTING', 'ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED']
    const timelineIdx = booking ? statusSequence.indexOf(booking.status) - 2 : 0

    return (
      <div className="space-y-4 pb-8">
        <AppStackScreenHeader
          title={
            step === 'payment'
              ? 'Payment'
              : (step === 'billing' || booking?.status === 'COMPLETED')
              ? 'Billing'
              : booking?.status === 'CANCELLED'
              ? 'Booking Cancelled'
              : isAccepted
              ? 'Booking Accepted'
              : 'Finding Service Provider'
          }
          onBack={() => (step === 'payment' ? goStep(booking?.status === 'COMPLETED' ? 'billing' : 'active') : navigate('/user', { replace: true }))}
        />
        <BookingServiceHighlight
          categoryName={draft.categoryName || booking?.category?.name || 'Service'}
          serviceName={realUser?.role === 'contractor' && contractorServiceNames ? contractorServiceNames : (draft.serviceName || booking?.service?.name)}
        />

        {bookingLoading && !booking && (
          <GlassPanel className="p-8 text-center">
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-brand" />
            <p className="mt-3 text-sm font-semibold text-slate-600">Loading booking status...</p>
          </GlassPanel>
        )}

        {!bookingLoading && !booking && (
          <GlassPanel className="p-6 text-center space-y-3">
            <p className="text-sm font-bold text-slate-800">No active booking details found</p>
            <p className="text-xs text-slate-500">We could not find an ongoing booking for this session.</p>
            <div className="pt-2 flex flex-col gap-2">
              {activeBookingId ? (
                <button
                  type="button"
                  onClick={() => navigate(`/user/tracking/${activeBookingId}`)}
                  className="w-full rounded-xl bg-slate-900 py-3 text-sm font-bold text-white shadow-sm hover:bg-slate-800 transition"
                >
                  Track My Booking
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('/user/my-bookings')}
                  className="w-full rounded-xl bg-slate-900 py-3 text-sm font-bold text-white shadow-sm hover:bg-slate-800 transition"
                >
                  View My Bookings
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/user')}
                className="w-full rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700 hover:bg-slate-50 transition"
              >
                Book a Service
              </button>
            </div>
          </GlassPanel>
        )}

        {booking?.status === 'CANCELLED' && (
          <GlassPanel className="p-6 text-center space-y-4">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-rose-100 text-rose-600">
              <AlertCircle className="h-8 w-8" />
            </div>
            <div>
              <h3 className="text-lg font-black text-slate-900">Booking Cancelled</h3>
              <p className="text-xs font-semibold text-slate-500 mt-1">
                Booking #{booking._id?.slice(-8).toUpperCase()}
              </p>
            </div>
            <div className="rounded-2xl bg-rose-50/70 border border-rose-100 p-4 text-left space-y-2">
              {booking.cancellationReason && (
                <div className="text-xs">
                  <span className="font-bold text-rose-900">Reason: </span>
                  <span className="font-semibold text-rose-700">{booking.cancellationReason}</span>
                </div>
              )}
              {booking.cancelledBy && (
                <div className="text-xs">
                  <span className="font-bold text-rose-900">Cancelled By: </span>
                  <span className="font-semibold text-rose-700">
                    {booking.cancelledBy === 'CUSTOMER'
                      ? 'Customer'
                      : booking.cancelledBy === 'LABOUR'
                        ? 'Service Provider'
                        : booking.cancelledBy}
                  </span>
                </div>
              )}
              {booking.cancelledAt && (
                <div className="text-xs text-rose-600 font-medium">
                  Cancelled on {new Date(booking.cancelledAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
              )}
              {!booking.cancellationReason && (
                <p className="text-xs text-rose-700 font-medium">
                  This booking has been cancelled and is no longer active.
                </p>
              )}
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => navigate('/user/my-bookings')}
                className="w-full rounded-xl bg-slate-900 py-3 text-sm font-bold text-white shadow-sm hover:bg-slate-800 transition"
              >
                View My Bookings
              </button>
              <button
                type="button"
                onClick={() => {
                  clearBookingDraft()
                  navigate('/user')
                }}
                className="w-full rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700 hover:bg-slate-50 transition"
              >
                Book Another Service
              </button>
            </div>
          </GlassPanel>
        )}

        {booking && booking.status !== 'CANCELLED' && !isAccepted && step !== 'billing' && ['CREATED', 'BROADCASTING'].includes(booking.status) && (
          <GlassPanel className="p-5 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand mb-3">
              <Sparkles className="h-6 w-6 animate-pulse" />
            </div>
            <p className="text-base font-extrabold text-slate-900">Searching for Available Service Providers</p>
            <p className="mt-1 text-xs text-slate-500">
              {booking.type === 'SCHEDULED' 
                ? 'Broadcasting your scheduled request to qualified nearby service providers...' 
                : 'Broadcasting your request to qualified nearby service providers...'}
            </p>
          </GlassPanel>
        )}

        {/* Accepted Announcement Card */}
        {step !== 'billing' && booking && booking.status !== 'CANCELLED' && isAccepted && (
          <GlassPanel className="border-emerald-200/90 bg-gradient-to-br from-emerald-500 via-teal-600 to-emerald-700 p-5 text-white shadow-lg shadow-emerald-950/15">
            <div className="flex items-start gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/20 backdrop-blur-md text-white shadow-inner">
                <CheckCircle2 className="h-7 w-7 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/20 backdrop-blur-sm px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white">
                    <Sparkles className="h-3 w-3" /> Booking Accepted
                  </span>
                  {booking?._id && (
                    <span className="text-[11px] font-mono text-emerald-100">
                      #{String(booking._id).slice(-6).toUpperCase()}
                    </span>
                  )}
                </div>
                <h3 className="mt-1.5 text-lg font-black tracking-tight text-white">
                  Your booking has been accepted!
                </h3>
                <p className="mt-0.5 text-xs font-medium text-emerald-100">
                  {booking.quantity > 1 
                    ? 'Service providers are confirmed and preparing for your request.'
                    : 'A qualified service partner has confirmed your request and is assigned to your job.'}
                </p>
              </div>
            </div>
          </GlassPanel>
        )}

        {/* Multi-Worker Bookings */}
        {step !== 'billing' && booking && booking.status !== 'CANCELLED' && booking.quantity > 1 ? (
          <div className="space-y-4">
            <div className="lc-booking-flow-card flex items-center justify-between">
              <div>
                <p className="lc-booking-flow-label font-bold">Assigned Service Providers</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {booking.assignments?.length || 0} of {booking.quantity} confirmed
                </p>
              </div>
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 border border-emerald-200">
                {booking.assignments?.length || 0}/{booking.quantity} Assigned
              </span>
            </div>

            {booking.assignments?.map((assignment, idx) => {
              const workerItem = assignment.labourId;
              const assignTimelineIdx = statusSequence.indexOf(assignment.status) - 2;
              return (
                <div key={workerItem?._id || idx} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex gap-3.5 items-center">
                    <img
                      src={workerItem?.profileImageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(workerItem?.fullName || `Service Provider ${idx + 1}`)}&background=059669&color=fff&size=128`}
                      alt=""
                      className="h-14 w-14 rounded-2xl object-cover ring-2 ring-emerald-500/20"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="text-base font-black text-slate-900 truncate">{workerItem?.fullName || `Service Provider #${idx + 1}`}</p>
                        <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                      </div>
                      <p className="text-xs font-semibold text-emerald-700">{workerItem?.phone || 'Contact via app'}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">{assignment.serviceName || draft.categoryName}</p>

                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        <div className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 border border-amber-200/60">
                          <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-500" />
                          <span>
                            {workerItem?.rating != null
                              ? Number(workerItem.rating).toFixed(1)
                              : (workerItem?.labourProfile?.rating ? Number(workerItem.labourProfile.rating).toFixed(1) : '5.0')}
                          </span>
                          {Number(workerItem?.totalReviews || 0) > 0 ? (
                            <span className="text-[9px] text-amber-600/80">({workerItem.totalReviews})</span>
                          ) : (
                            <span className="text-[9px] text-amber-600/80">(New)</span>
                          )}
                        </div>
                        <div className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 border border-blue-200/60">
                          <CheckCircle2 className="h-2.5 w-2.5 text-blue-600" />
                          <span>
                            {Number(workerItem?.completedBookingsCount || 0) > 0
                              ? `${workerItem.completedBookingsCount} Done`
                              : 'New Partner'}
                          </span>
                        </div>
                      </div>
                    </div>
                    {workerItem?.phone && (
                      <a
                        href={`tel:${workerItem.phone}`}
                        className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 transition"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                    )}
                  </div>

                  {assignment.status !== 'COMPLETED' && assignment.startOtp && (
                    <div className="rounded-xl bg-emerald-50/60 border border-emerald-200/70 p-3 flex gap-3 text-center">
                      <div className="flex-1">
                        <p className="text-[9px] font-bold text-emerald-800 uppercase tracking-wider">Start OTP</p>
                        <p className="text-lg font-black text-slate-900 tracking-widest">{assignment.startOtp}</p>
                      </div>
                      {assignment.completionOtp && (
                        <div className="flex-1 border-l border-emerald-200/60">
                          <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">Completion OTP</p>
                          <p className="text-lg font-black text-slate-900 tracking-widest">{assignment.completionOtp}</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}

            {/* Broadcast pulse if still finding remaining workers */}
            {(booking.assignments?.length || 0) < booking.quantity && (
              <GlassPanel className="p-4 text-center border-amber-200 bg-amber-50/50">
                <div className="flex items-center justify-center gap-2 text-amber-800 text-xs font-bold">
                  <Sparkles className="h-4 w-4 animate-spin text-amber-600" />
                  <span>Searching for {booking.quantity - (booking.assignments?.length || 0)} more service provider(s)...</span>
                </div>
              </GlassPanel>
            )}
          </div>
        ) : (
          /* Single Worker Flow */
          (isAccepted || worker) && step !== 'billing' ? (
            <div className="space-y-4">
              <GlassPanel className="overflow-hidden border-slate-200/90 p-0 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-4 py-2.5">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Assigned Service Provider
                  </p>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-700 border border-emerald-200/60">
                    <ShieldCheck className="h-3 w-3 text-emerald-600" /> Verified Partner
                  </span>
                </div>

                <div className="p-4">
                  <div className="flex items-center gap-4">
                    <div className="relative">
                      <img
                        src={worker?.profileImageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(worker?.fullName || 'Service Provider')}&background=059669&color=fff&size=128`}
                        alt={worker?.fullName || 'Service Provider'}
                        className="h-16 w-16 rounded-2xl object-cover ring-2 ring-emerald-500/20 shadow-sm"
                      />
                      <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-white">
                        <Check className="h-3 w-3" />
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <h4 className="text-lg font-black text-slate-900 truncate">
                        {worker?.fullName || 'Service Provider'}
                      </h4>
                      <p className="text-xs font-medium text-slate-500 mt-0.5">
                        {draft.categoryName || booking?.category?.name || 'Requested Service'}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <div className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-700 border border-amber-200/70">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                          <span>
                            {worker?.rating != null
                              ? Number(worker.rating).toFixed(1)
                              : (worker?.labourProfile?.rating ? Number(worker.labourProfile.rating).toFixed(1) : '5.0')}
                          </span>
                          {Number(worker?.totalReviews || 0) > 0 ? (
                            <span className="text-[10px] font-semibold text-amber-600/80">
                              ({worker.totalReviews} review{worker.totalReviews > 1 ? 's' : ''})
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold text-amber-600/80">(New)</span>
                          )}
                        </div>

                        <div className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700 border border-blue-200/70">
                          <CheckCircle2 className="h-3.5 w-3.5 text-blue-600" />
                          <span>
                            {Number(worker?.completedBookingsCount || 0) > 0
                              ? `${worker.completedBookingsCount} Job${worker.completedBookingsCount > 1 ? 's' : ''} Done`
                              : 'New Partner'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {worker?.phone && (
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2">
                      <a
                        href={`tel:${worker.phone}`}
                        className="flex-1 flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 px-4 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 active:scale-[0.98] transition"
                      >
                        <Phone className="h-4 w-4" />
                        <span>Call Provider ({worker.phone})</span>
                      </a>
                    </div>
                  )}
                </div>
              </GlassPanel>

              {/* Security OTPs Card */}
              {displayStartOtp && booking?.status !== 'COMPLETED' && (
                <div className="lc-booking-flow-card">
                  <div className="flex items-center justify-between mb-2">
                    <p className="lc-booking-flow-label">Security OTPs</p>
                    <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">Verification Codes</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-3.5 text-center">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Start OTP</p>
                      <p className="text-2xl font-black text-slate-900 tracking-[0.2em] mt-1">{displayStartOtp}</p>
                      <p className="text-[9px] text-slate-500 mt-1 font-medium">Share upon arrival</p>
                    </div>
                    {displayCompletionOtp && (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-center">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-600">Completion OTP</p>
                        <p className="text-2xl font-black text-slate-900 tracking-[0.2em] mt-1">{displayCompletionOtp}</p>
                        <p className="text-[9px] text-slate-500 mt-1 font-medium">Share after job done</p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Live Status Stepper */}
              <div className="lc-booking-flow-card">
                <p className="lc-booking-flow-label">Status</p>
                <ol className="mt-3 space-y-2">
                  {[
                    { id: 'accepted', label: 'Accepted' },
                    { id: 'en_route', label: 'En Route' },
                    { id: 'started', label: 'Job Started' },
                    { id: 'completed', label: 'Completed' },
                  ].map((t, i) => {
                    const done = i <= Math.max(0, timelineIdx)
                    return (
                      <li key={t.id} className="flex items-center gap-3">
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                            done ? 'bg-brand text-white' : 'bg-slate-100 text-slate-400'
                          }`}
                        >
                          {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
                        </span>
                        <span className={`text-sm font-semibold ${done ? 'text-black' : 'text-black/40'}`}>
                          {t.label}
                        </span>
                      </li>
                    )
                  })}
                </ol>
              </div>
            </div>
          ) : null
        )}

        {booking && step !== 'billing' && (
          <div className="space-y-4">
            <div className="lc-booking-flow-card">
              <p className="lc-booking-flow-label mb-2">Booking Details</p>
              <div className="space-y-2 text-sm text-slate-700">
                <div className="flex justify-between">
                  <span className="font-semibold text-slate-500">Date</span>
                  <span className="font-medium text-slate-900">{booking.type === 'SCHEDULED' ? new Date(booking.scheduledAt).toLocaleDateString() : 'ASAP'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-semibold text-slate-500">Time</span>
                  <span className="font-medium text-slate-900">{booking.type === 'SCHEDULED' ? booking.timeSlot : 'Earliest available'}</span>
                </div>
                <div className="flex flex-col">
                  <span className="font-semibold text-slate-500">Location</span>
                  <span className="line-clamp-2 mt-0.5 text-slate-900 font-medium">{booking.address?.locationText}</span>
                </div>
                <div className="flex justify-between border-t border-slate-100 pt-2 font-bold text-slate-900 mt-2">
                  <span>Total Bill</span>
                  <span>₹{booking.totalAmount?.toLocaleString('en-IN') || 0}</span>
                </div>
              </div>
            </div>

            {booking && booking.status !== 'CANCELLED' && ['CREATED', 'BROADCASTING', 'ACCEPTED', 'ASSIGNED'].includes(booking.status) && (
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(true)}
                  className="w-full rounded-2xl border border-rose-200 bg-rose-50/80 py-3.5 px-4 text-sm font-bold text-rose-700 hover:bg-rose-100 hover:border-rose-300 transition shadow-sm flex items-center justify-center gap-2"
                >
                  <span>Cancel Booking</span>
                </button>
                <p className="text-center text-[11px] text-slate-400">
                  Free cancellation available before service provider is on the way
                </p>
              </div>
            )}
          </div>
        )}
            
            {(step === 'billing' || booking?.status === 'COMPLETED') && (
              <div className="lc-booking-flow-card space-y-4 text-sm lc-booking-flow-body">
                {completedBill.isContractorBooking ? (
                  <div>
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <span className="font-extrabold text-slate-900 text-sm">Contractor Services Breakdown</span>
                      <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                        {completedBill.totalCompletedLabours} / {completedBill.totalRequestedLabours} Service Providers Completed
                      </span>
                    </div>

                    <div className="mt-3 space-y-3">
                      {completedBill.serviceBreakdown.map((item, idx) => (
                        <div key={item.serviceId || idx} className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="font-bold text-slate-900 text-sm">{item.name}</p>
                              <p className="text-xs text-slate-500">
                                ₹{item.pricePerHour}/hr × {item.bookingHours} hr(s)
                                {item.extraHours > 0 && <span className="text-brand font-semibold"> + {item.extraHours} extra hr(s)</span>}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-black text-slate-900 text-sm">₹{item.completedAmount.toLocaleString('en-IN')}</p>
                              {item.deductedAmount > 0 && (
                                <p className="text-[10px] font-bold text-rose-600">-₹{item.deductedAmount.toLocaleString('en-IN')} cut</p>
                              )}
                            </div>
                          </div>

                          <div className="mt-2 flex items-center justify-between pt-2 border-t border-slate-200/60 text-xs">
                            <span className="text-slate-600 font-medium">Service Provider Attendance:</span>
                            {item.isFullyCompleted ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                <Check className="h-3 w-3" /> {item.completedQty} / {item.requestedQty} Completed
                              </span>
                            ) : item.isPartiallyCompleted ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                <AlertCircle className="h-3 w-3" /> {item.completedQty} / {item.requestedQty} Completed ({item.pendingQty} Incomplete)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                                ✕ 0 / {item.requestedQty} Completed (Unfulfilled)
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-between gap-2">
                    <span className="lc-booking-flow-muted">Service</span>
                    <span className="text-right font-bold text-black">
                      <span className="lc-booking-highlight-title block text-base">{booking?.category?.name || draft.categoryName}</span>
                      {booking?.service?.name || draft.serviceName ? <span className="text-xs font-semibold">{booking?.service?.name || draft.serviceName}</span> : null}
                    </span>
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <div className="flex justify-between">
                    <span className="lc-booking-flow-muted">Booking</span>
                    <span className="font-bold capitalize text-black">{booking?.type?.toLowerCase() || 'scheduled'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="lc-booking-flow-muted">Date</span>
                    <span className="font-bold text-black">
                      {booking?.type === 'INSTANT' ? 'Today (ASAP)' : booking?.scheduledAt ? new Date(booking.scheduledAt).toLocaleDateString() : 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="lc-booking-flow-muted">Time</span>
                    <span className="font-bold text-black">
                      {booking?.type === 'INSTANT' ? 'Earliest Available' : booking?.timeSlot || 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="lc-booking-flow-muted">Duration</span>
                    <span className="font-bold text-black">
                      {booking?.duration != null || booking?.hours != null
                        ? formatDuration(booking.duration ?? booking.hours)
                        : 'Few hours'}
                    </span>
                  </div>

                  <p className="flex items-start gap-2 font-medium text-black pt-1">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                    {booking?.address?.locationText || 'N/A'}
                  </p>
                </div>

                <div className="border-t border-slate-200 pt-3 mt-2">
                  <div className="flex justify-between font-semibold text-black">
                    <span className="flex flex-col">
                      <span>{completedBill.isContractorBooking ? 'Completed Service Fee' : 'Service fee'}</span>
                      {completedBill.extraHours > 0 && (
                        <span className="text-xs text-brand font-medium">Includes {completedBill.extraHours} extra hour(s)</span>
                      )}
                    </span>
                    <span>₹{completedBill.completedBasePrice.toLocaleString('en-IN')}</span>
                  </div>

                  {completedBill.isContractorBooking && completedBill.deductedBasePrice > 0 && (
                    <div className="mt-1.5 flex justify-between text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1.5 rounded-lg border border-emerald-100">
                      <span>Deductions (Unfulfilled / Pending)</span>
                      <span>-₹{completedBill.deductedBasePrice.toLocaleString('en-IN')}</span>
                    </div>
                  )}

                  {completedBill.completedPlatformFee > 0 && (
                    <div className="flex justify-between lc-booking-flow-muted">
                      <span>Platform Fee</span>
                      <span>₹{completedBill.completedPlatformFee.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  {completedBill.completedTaxes > 0 && (
                    <div className="flex justify-between lc-booking-flow-muted">
                      <span>Taxes (GST)</span>
                      <span>₹{completedBill.completedTaxes.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  {completedBill.completedUserCommission > 0 && (
                    <div className="flex justify-between lc-booking-flow-muted">
                      <span>Platform Commission</span>
                      <span>₹{completedBill.completedUserCommission.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  <div className="mt-2 flex justify-between text-base font-extrabold text-black border-t border-slate-100 pt-2">
                    <span>Total</span>
                    <span>₹{completedBill.completedTotalAmount.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>
            )}
            {step === 'billing' && booking && booking.paymentStatus !== 'PAID' && (
              <div className="lc-booking-flow-card space-y-3 mt-4">
                <p className="lc-booking-flow-label font-bold text-slate-800">Payment Method</p>
                <div className={`grid gap-3 ${showBillingCash && showBillingOnline ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {[
                    showBillingOnline ? { id: 'ONLINE', label: 'Online', Icon: Zap } : null,
                    showBillingCash ? { id: 'CASH', label: 'Cash (COD)', Icon: IndianRupee } : null,
                  ].filter(Boolean).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      disabled={isSwitchingMethod}
                      onClick={() => handleSelectBillingMethod(id)}
                      className={`flex items-center justify-center gap-2 rounded-xl border-2 px-4 py-3 font-bold transition-all disabled:opacity-60 ${booking.paymentMethod === id
                          ? 'border-brand bg-brand/5 text-brand'
                          : 'border-slate-200 text-slate-500 hover:border-brand/30 hover:bg-slate-50'
                        }`}
                    >
                      <Icon className="h-5 w-5" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
        {step === 'payment' ? (
          <motion.div className="space-y-4">
            <FieldLabel>Select Payment Method</FieldLabel>
            <motion.div className={`grid gap-2 ${paymentModes?.cashEnabled && paymentModes?.onlineEnabled ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {[
                paymentModes?.cashEnabled !== false ? { id: 'CASH', label: 'Cash' } : null,
                paymentModes?.onlineEnabled !== false ? { id: 'ONLINE', label: 'Online' } : null
              ].filter(Boolean).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => syncDraft({ paymentMethod: m.id })}
                  className="lc-booking-slot"
                  data-active={(draft.paymentMethod || activeBooking?.paymentMethod) === m.id ? 'true' : 'false'}
                >
                  {m.label}
                </button>
              ))}
            </motion.div>
            <div className="lc-booking-flow-card text-sm lc-booking-flow-body">
              <div className="flex justify-between font-semibold">
                <span className="flex flex-col">
                  <span>{completedBill.isContractorBooking ? 'Completed Subtotal' : 'Subtotal'}</span>
                  {completedBill.extraHours > 0 && (
                    <span className="text-xs text-brand font-medium">Includes {completedBill.extraHours} extra hour(s)</span>
                  )}
                </span>
                <span>{formatInr(completedBill.completedBasePrice)}</span>
              </div>
              {completedBill.isContractorBooking && completedBill.deductedBasePrice > 0 && (
                <div className="mt-1.5 flex justify-between text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1.5 rounded-lg border border-emerald-100">
                  <span>Deductions (Unfulfilled slots)</span>
                  <span>-₹{completedBill.deductedBasePrice.toLocaleString('en-IN')}</span>
                </div>
              )}
              {completedBill.completedPlatformFee > 0 && (
                <div className="mt-1 flex justify-between lc-booking-flow-muted">
                  <span>Platform Fee</span>
                  <span>{formatInr(completedBill.completedPlatformFee)}</span>
                </div>
              )}
              {completedBill.completedTaxes > 0 && (
                <div className="mt-1 flex justify-between lc-booking-flow-muted">
                  <span>Taxes (GST)</span>
                  <span>{formatInr(completedBill.completedTaxes)}</span>
                </div>
              )}
              {completedBill.completedUserCommission > 0 && (
                <div className="mt-1 flex justify-between lc-booking-flow-muted">
                  <span>Platform Commission</span>
                  <span>{formatInr(completedBill.completedUserCommission)}</span>
                </div>
              )}
              <div className="mt-2 flex justify-between border-t border-slate-200 pt-2 text-base font-extrabold text-black">
                <span>Total</span>
                <span>{formatInr(completedBill.completedTotalAmount)}</span>
              </div>
            </div>
            <BookingPrimaryButton
              type="button"
              onClick={async () => {
                if (activeBookingId) {
                  try {
                    await bookingsApi.updatePaymentMethod(activeBookingId, draft.paymentMethod || activeBooking?.paymentMethod || 'CASH')
                  } catch (e) {
                    alert(e.message || 'Failed to update payment method')
                    return
                  }
                }
                clearBookingDraft()
                navigate(`/user/my-bookings`)
              }}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              Confirm payment
            </BookingPrimaryButton>
          </motion.div>
        ) : (
          <div className="sticky bottom-2 z-10 space-y-2 pt-2">
            {activeBooking?.paymentStatus !== 'PAID' ? (
              activeBooking?.paymentMethod === 'ONLINE' ? (
                <BookingPrimaryButton type="button" onClick={handlePayNow} disabled={isPaying || isSwitchingMethod}>
                  <IndianRupee className="h-4 w-4" aria-hidden />
                  {isPaying ? 'Processing...' : 'Proceed to pay'}
                </BookingPrimaryButton>
              ) : activeBooking?.status === 'COMPLETED' ? (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-center text-xs font-semibold text-amber-900">
                  Please complete the cash payment to the service provider. You can rate your experience right after payment.
                </p>
              ) : null
            ) : activeBooking?.status === 'COMPLETED' && activeBooking?.paymentStatus === 'PAID' ? (
              !reviewOpen ? (
                <BookingPrimaryButton type="button" onClick={handleOpenReview}>
                  <Star className="h-4 w-4" aria-hidden />
                  Rate your experience
                </BookingPrimaryButton>
              ) : null
            ) : null}
            {activeBooking?.status !== 'COMPLETED' && activeBooking?.status !== 'CANCELLED' && step !== 'billing' ? (
              <BookingPrimaryButton type="button" onClick={() => goStep('payment')}>
                <Wallet className="h-4 w-4" aria-hidden />
                Change payment method
              </BookingPrimaryButton>
            ) : null}
          </div>
        )}

        <BookingReviewModal
          open={reviewOpen}
          bookingId={activeBookingId}
          workerName={
            (reviewQueue[currentReviewIndex]?.fullName || reviewQueue[currentReviewIndex]?.name) ||
            (activeBooking?.laborId?.fullName || activeBooking?.laborId?.name) || ''
          }
          workerAvatar={
            reviewQueue[currentReviewIndex]?.profileImageUrl ||
            activeBooking?.laborId?.profileImageUrl ||
            activeBooking?.assignments?.[0]?.labourId?.profileImageUrl
          }
          serviceName={activeBooking?.serviceId?.name || activeBooking?.subcategoryId?.name}
          revieweeId={
            reviewQueue[currentReviewIndex]?._id ||
            reviewQueue[currentReviewIndex] ||
            activeBooking?.laborId?._id ||
            activeBooking?.acceptedLabourId?._id ||
            activeBooking?.assignments?.[0]?.labourId?._id ||
            activeBooking?.laborId
          }
          onClose={() => setReviewOpen(false)}
          onSubmitted={handleReviewSubmitted}
        />

        <CancelBookingModal
          open={cancelModalOpen}
          booking={activeBooking}
          onClose={() => setCancelModalOpen(false)}
          onSuccess={(updatedBooking) => {
            clearBookingDraft()
            if (updatedBooking) {
              setActiveBooking(updatedBooking)
            }
          }}
        />

        {paymentSuccess && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl text-center"
            >
              <div className="relative mx-auto mb-8 mt-4 flex h-24 w-24 items-center justify-center">
                <motion.div
                  initial={{ scale: 0.5, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: "spring", bounce: 0.5, duration: 0.6 }}
                  className="relative z-10 flex h-full w-full items-center justify-center rounded-full bg-gradient-to-tr from-blue-600 to-indigo-500 shadow-xl shadow-blue-500/40"
                >
                  <CheckCircle2 className="h-12 w-12 text-white" strokeWidth={2.5} />
                </motion.div>
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Payment Successful!</h3>
              <p className="text-sm text-slate-500 mb-6 leading-relaxed">
                Thank you for your payment. Your transaction has been successfully processed.
              </p>
              <button
                type="button"
                onClick={() => {
                  setPaymentSuccess(false)
                  handleOpenReview()
                }}
                className="w-full rounded-xl bg-brand py-3 text-sm font-bold text-white transition hover:bg-brand/90 active:scale-95"
              >
                Continue to Review
              </button>
            </motion.div>
          </div>
        )}



        {activeBooking?.status === 'COMPLETED' && activeBooking?.paymentMethod === 'CASH' && activeBooking?.paymentStatus !== 'PAID' && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl text-center"
            >
              <div className="relative mx-auto mb-8 mt-4 flex h-24 w-24 items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-blue-400 opacity-75 animate-ping" style={{ animationDuration: '2s' }} />
                <div className="absolute inset-0 rounded-full bg-indigo-400 opacity-50 animate-ping" style={{ animationDuration: '2s', animationDelay: '1s' }} />
                <div className="relative z-10 flex h-full w-full items-center justify-center rounded-full bg-gradient-to-tr from-blue-600 to-indigo-500 shadow-xl shadow-blue-500/40">
                  <Wallet className="h-10 w-10 text-white" strokeWidth={2} />
                </div>
              </div>
              <h3 className="text-xl font-bold text-slate-900 mb-2">Cash Payment</h3>
              <p className="text-sm text-slate-500 mb-6 leading-relaxed">
                Please hand over <span className="font-bold text-slate-900">₹{activeBooking?.totalAmount?.toLocaleString('en-IN') || 0}</span> in cash to the service provider. Click the button below once paid.
              </p>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await bookingsApi.confirmCashPayment(activeBookingId)
                    setActiveBooking(prev => prev ? { ...prev, paymentStatus: 'PAID' } : null)
                    if (activeBooking?.type === 'SCHEDULED') {
                      setPaymentSuccess(true)
                    } else {
                      handleOpenReview()
                    }
                  } catch (e) {
                    alert('Failed to confirm cash payment')
                  }
                }}
                className="w-full rounded-xl bg-brand py-3 text-sm font-bold text-white transition hover:bg-brand/90 active:scale-95"
              >
                Paid
              </button>
              {showBillingOnline && !activeBooking?.assignments?.some(a => a.paymentStatus === 'PAID') && (
                <button
                  type="button"
                  disabled={isSwitchingMethod}
                  onClick={() => handleSelectBillingMethod('ONLINE')}
                  className="mt-3 w-full rounded-xl bg-slate-100 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-200 active:scale-95 disabled:opacity-60"
                >
                  Pay online instead
                </button>
              )}
            </motion.div>
          </div>
        )}
      </div>
    )
  }

  const flowTitle =
    (draft.isPackage || draft.packageId || packageIdParam)
      ? (step === 'details' ? 'Package Booking' : step === 'summary' ? 'Package Billing' : 'Review & confirm')
      : (step === 'type' ? 'Booking type' : step === 'details' ? 'Job details' : step === 'summary' ? 'Billing' : 'Review & confirm')

  return (
    <div className="-mx-4 space-y-4 bg-white pb-8">
      <AppStackScreenHeader
        className="mx-4"
        title={flowTitle}
        onBack={() => {
          if (step === 'type') leaveFlow()
          else if (step === 'details') {
            if (draft.entryPoint === 'category') navigate(-1)
            else if (draft.isPackage || draft.packageId || packageIdParam) navigate('/user/packages')
            else goStep('type')
          }
          else goStep('details')
        }}
      />

      <div className="space-y-4 px-4">
        <BookingServiceHighlight
          categoryName={
            draft.isPackage || draft.packageId || packageIdParam
              ? (draft.packageName || draft.categoryName || 'Service Package')
              : draft.categoryName
          }
          serviceName={
            draft.isPackage || draft.packageId || packageIdParam
              ? (draft.packageInclusions?.length ? `${draft.packageInclusions.length} Services Bundle` : 'Curated Service Package')
              : (realUser?.role === 'contractor' && contractorServiceNames ? contractorServiceNames : draft.serviceName)
          }
          kicker={draft.isPackage || draft.packageId || packageIdParam ? 'Package Booking' : 'Booking for'}
        />

        {step !== 'searching' ? (
          <div className="lc-booking-flow-card py-3">
            <BookingStepProgress step={wizardIndex} total={3} />
          </div>
        ) : null}

        {step === 'type' ? (
          <motion.div initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
            <button
              type="button"
              onClick={() => setTypeSheetOpen(true)}
              className="flex w-full items-center gap-3 rounded-2xl border border-slate-200/90 bg-white p-4 text-left shadow-sm"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand/10 text-brand">
                {draft.bookingType === 'scheduled' ? (
                  <Calendar className="h-5 w-5" aria-hidden />
                ) : (
                  <Zap className="h-5 w-5" aria-hidden />
                )}
              </span>
              <span className="flex-1">
                <p className="text-sm font-bold text-black">
                  {draft.bookingType === 'scheduled' ? 'Schedule booking' : draft.bookingType === 'instant' ? 'Instant booking' : 'Choose booking type'}
                </p>
                <p className="text-xs text-black/55">Tap to change</p>
              </span>
              <ArrowRight className="h-5 w-5 text-slate-300" aria-hidden />
            </button>
            <BookingPrimaryButton type="button" disabled={!draft.bookingType} onClick={() => goStep('details')}>
              Continue
              <ArrowRight className="h-4 w-4" aria-hidden />
            </BookingPrimaryButton>
          </motion.div>
        ) : null}

        {step === 'details' ? (
          <motion.div className="space-y-4">
            {/* Package Overview & Mode Selector Card */}
            {(draft.isPackage || draft.packageId || packageIdParam) && (
              <div className="overflow-hidden rounded-2xl border border-brand/20 bg-gradient-to-br from-brand/5 via-white to-indigo-50/40 p-4 shadow-xs space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-brand">
                      <Package className="h-3 w-3" />
                      {draft.packageBadge || 'Service Package'}
                    </span>
                    <h3 className="text-base font-extrabold text-slate-900 leading-snug">
                      {draft.packageName || 'Selected Package Bundle'}
                    </h3>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-base font-black text-slate-900">
                      ₹{Number(draft.packagePrice || 0).toLocaleString('en-IN')}
                    </p>
                    {draft.packageOriginalPrice && draft.packageOriginalPrice > draft.packagePrice && (
                      <p className="text-[11px] font-bold text-emerald-600">
                        Save ₹{(draft.packageOriginalPrice - draft.packagePrice).toLocaleString('en-IN')}
                      </p>
                    )}
                  </div>
                </div>

                {/* Package Details & Description */}
                {(draft.packageDescription || draft.description) && (
                  <div className="rounded-xl bg-white/90 p-2.5 text-xs text-slate-700 border border-slate-200/80 shadow-2xs space-y-0.5">
                    <span className="font-extrabold text-slate-900 block text-[10px] uppercase tracking-wider text-slate-500">
                      Description & Details:
                    </span>
                    <p className="leading-relaxed text-slate-600 font-medium">
                      {draft.packageDescription || draft.description}
                    </p>
                  </div>
                )}

                {draft.packageInclusions && draft.packageInclusions.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-100">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
                      <span>Services Included ({draft.packageInclusions.length}):</span>
                      {draft.packageDuration && (
                        <span className="text-slate-400 font-semibold">~{draft.packageDuration} mins</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {draft.packageInclusions.map((inc, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-800 border border-slate-200/80 shadow-2xs"
                        >
                          <Check className="h-2.5 w-2.5 text-emerald-600 stroke-[3]" />
                          {inc.name} {inc.quantity > 1 ? `(x${inc.quantity})` : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">Choose Booking Mode</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => syncDraft({ bookingType: 'instant' })}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border-2 py-2.5 px-2.5 text-xs font-bold transition cursor-pointer ${
                        draft.bookingType === 'instant'
                          ? 'border-brand bg-brand/10 text-brand shadow-xs'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <Zap className="h-3.5 w-3.5" />
                      <span>Instant (ASAP)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => syncDraft({ bookingType: 'scheduled' })}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border-2 py-2.5 px-2.5 text-xs font-bold transition cursor-pointer ${
                        draft.bookingType === 'scheduled'
                          ? 'border-brand bg-brand/10 text-brand shadow-xs'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <Calendar className="h-3.5 w-3.5" />
                      <span>Scheduled</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
            <div>
              <FieldLabel htmlFor="work-location">Work location</FieldLabel>
              {!mapsLoaded ? (
                <input
                  id="work-location"
                  name="workLocation"
                  ref={inputRef}
                  type="text"
                  value={draft.address || ''}
                  onChange={(e) => syncDraft({ address: e.target.value, lat: null, lng: null })}
                  placeholder="House, street, area, city"
                  className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
                />
              ) : (
                <div className="relative w-full">
                  <div className="w-full rounded-xl border border-slate-200 overflow-hidden focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20 [&>gmp-place-autocomplete]:w-full [&>gmp-place-autocomplete]:block">
                    <gmp-place-autocomplete
                      id="work-location"
                      name="workLocation"
                      ref={autocompleteRef}
                    ></gmp-place-autocomplete>
                  </div>

                  {forceInput && (
                    <input
                      id="work-location-display"
                      name="workLocationDisplay"
                      type="text"
                      value={draft.address || ''}
                      readOnly
                      onClick={() => setForceInput(false)}
                      placeholder="House, street, area, city"
                      className="absolute top-0 left-0 h-full w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-900 outline-none cursor-text"
                    />
                  )}
                </div>
              )}
              <div
                ref={mapRef}
                className="mt-3 h-48 w-full rounded-xl bg-slate-100 ring-1 ring-black/5 overflow-hidden"
              />
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={pickLocation}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-brand/25 bg-brand/5 py-2.5 text-[11px] font-bold text-brand transition hover:bg-brand/10"
                >
                  <Navigation className="h-3.5 w-3.5" aria-hidden />
                  Current location
                </button>
                <button
                  type="button"
                  onClick={applySavedAddress}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-brand/25 bg-brand/5 py-2.5 text-[11px] font-bold text-brand transition hover:bg-brand/10"
                >
                  <MapPin className="h-3.5 w-3.5" aria-hidden />
                  Saved address
                </button>
              </div>
            </div>

            <motion.div>
              <FieldLabel optional htmlFor="work-note">Work note</FieldLabel>
              <textarea
                id="work-note"
                name="workNote"
                value={draft.notes || ''}
                onChange={(e) => syncDraft({ notes: e.target.value })}
                rows={2}
                placeholder="Describe the work briefly…"
                className="w-full resize-none rounded-xl border border-slate-200 px-4 py-3 text-sm font-medium text-black outline-none focus:border-brand focus:ring-0 placeholder:text-black/40"
              />
            </motion.div>

              {realUser?.role === 'contractor' ? (
                <>
                  <motion.div className="mb-4">
                    <FieldLabel>Company Name *</FieldLabel>
                    <input
                      value={draft.companyName || ''}
                      onChange={(e) => syncDraft({ companyName: e.target.value })}
                      placeholder="Enter company name"
                      className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-black outline-none focus:border-brand focus:ring-1"
                    />
                  </motion.div>
                  <motion.div className="mb-4">
                    <FieldLabel>GST Number *</FieldLabel>
                    <input
                      value={draft.gstNumber || ''}
                      onChange={(e) => syncDraft({ gstNumber: e.target.value })}
                      placeholder="Enter GST number"
                      className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-black outline-none focus:border-brand focus:ring-1"
                    />
                  </motion.div>
                  <motion.div className="mb-4">
                    <FieldLabel>Project Name *</FieldLabel>
                    <input
                      value={draft.projectName || ''}
                      onChange={(e) => syncDraft({ projectName: e.target.value })}
                      placeholder="Enter project name"
                      className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-black outline-none focus:border-brand focus:ring-1"
                    />
                  </motion.div>
                  <motion.div className="mb-4">
                    <FieldLabel>Site Contact Number *</FieldLabel>
                    <input
                      type="tel"
                      value={draft.siteContactNumber || ''}
                      onChange={(e) => syncDraft({ siteContactNumber: e.target.value })}
                      placeholder="Enter site contact number"
                      className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-black outline-none focus:border-brand focus:ring-1"
                    />
                  </motion.div>
                  <motion.div className="mb-4">
                    <FieldLabel>Services Required *</FieldLabel>
                    {(draft.contractorServices?.length ? draft.contractorServices : [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }]).map((cs, idx) => (
                      <div key={idx} className="flex gap-2 items-start mb-2">
                        <div className="flex-1">
                          <AppSearchableSelect
                            value={cs.serviceId}
                            onChange={(val) => {
                              const newList = [...(draft.contractorServices?.length ? draft.contractorServices : [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }])]
                              const selectedService = availableServicesList.find(s => s.value === val)
                              newList[idx] = { ...newList[idx], serviceId: val, price: getServiceChargePrice(selectedService) }
                              syncDraft({ contractorServices: newList })
                            }}
                            options={availableServicesList}
                            placeholder="Select Service"
                          />
                        </div>
                        <div className="w-32">
                          <input
                            type="number"
                            min="1"
                            value={cs.quantity || ''}
                            onChange={(e) => {
                              const newList = [...(draft.contractorServices?.length ? draft.contractorServices : [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }])]
                              newList[idx] = { ...newList[idx], quantity: parseInt(e.target.value, 10) || 1 }
                              syncDraft({ contractorServices: newList })
                            }}
                            placeholder="No. of Service Providers"
                            className="w-full rounded-xl border border-slate-200 px-3 py-3 text-sm font-semibold text-black outline-none focus:border-brand focus:ring-1 h-[46px]"
                          />
                        </div>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const newList = [...(draft.contractorServices?.length ? draft.contractorServices : [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }])]
                              newList.splice(idx, 1)
                              syncDraft({ contractorServices: newList })
                            }}
                            className="h-[46px] px-3 flex items-center justify-center rounded-xl bg-red-50 text-red-500 font-bold hover:bg-red-100"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        const newList = [...(draft.contractorServices?.length ? draft.contractorServices : [{ serviceId: draft.serviceId || draft.categoryId, quantity: draft.quantity || 1 }])]
                        newList.push({ serviceId: '', quantity: 1, price: 0 })
                        syncDraft({ contractorServices: newList })
                      }}
                      className="text-brand font-semibold text-sm mt-1 hover:underline text-left block"
                    >
                      + Add more services
                    </button>
                  </motion.div>
                </>
              ) : null}

            {!draft.isPackage &&
              !draft.packageId &&
              !packageIdParam &&
              (draft.chargeType || 'PER_HOUR') === 'PER_HOUR' &&
              (Number(draft.minHours) > 0 || Number(draft.maxHours) > 0) ? (
                <motion.div>
                  <FieldLabel>
                    Select Hours
                    <span className="ml-1.5 text-[11px] font-semibold text-teal-700 normal-case">
                      ({Number(draft.minHours) > 0 && Number(draft.maxHours) > 0
                        ? `Min ${formatDuration(draft.minHours)} – Max ${formatDuration(draft.maxHours)}`
                        : Number(draft.minHours) > 0
                          ? `Min ${formatDuration(draft.minHours)}`
                          : `Max ${formatDuration(draft.maxHours)}`})
                    </span>
                  </FieldLabel>
                  <AppSearchableSelect
                    value={resolveDraftBookingHours(draft)}
                    onChange={(val) => syncDraft({ hours: parseFloat(val) || Number(draft.minHours) || 1 })}
                    hideSearch
                    options={buildHourSelectOptions(draft.minHours, draft.maxHours)}
                  />
                </motion.div>
              ) : null}

            {draft.bookingType !== 'instant' ? (
              <div className="space-y-3">
                <motion.div>
                  <FieldLabel htmlFor="service-date">Date</FieldLabel>
                  <input
                    id="service-date"
                    name="serviceDate"
                    type="date"
                    min={todayISODate()}
                    max={maxISODate(5)}
                    value={draft.serviceDate || ''}
                    onChange={(e) => syncDraft({ serviceDate: e.target.value })}
                    className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-black"
                  />
                </motion.div>
                <div className="grid grid-cols-1 gap-4">
                  <motion.div>
                    <FieldLabel htmlFor="scheduled-time">Start Time</FieldLabel>
                    <TimeInput12h
                      id="scheduled-time"
                      value={draft.timeSlot || ''}
                      onChange={(timeSlot) => syncDraft({ timeSlot })}
                      hasError={Boolean(
                        draft.timeSlot &&
                          draft.serviceDate === todayISODate() &&
                          draft.timeSlot < `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`,
                      )}
                    />
                    <p className="mt-1 text-[11px] font-medium text-slate-500">
                      Type the time, e.g. 9 : 30 and choose AM or PM.
                    </p>
                  </motion.div>
                </div>
              </div>
            ) : null}

            {formError ? (
              <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-950">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                {formError}
              </p>
            ) : null}

            <BookingPrimaryButton type="button" onClick={handleReviewBooking} disabled={isCalculating}>
              {isCalculating ? 'Calculating...' : 'Review booking'}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </BookingPrimaryButton>
          </motion.div>
        ) : null}

        {step === 'summary' ? (
          !calculatedBill ? (
            <div className="flex flex-col items-center justify-center p-8 gap-3">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-brand border-t-transparent" />
              <span className="text-sm font-semibold text-slate-500">Loading billing details...</span>
            </div>
          ) : (
            <motion.div className="space-y-4">
              <div className="lc-booking-flow-card space-y-3 text-sm lc-booking-flow-body">
                <div className="flex justify-between gap-2">
                  <span className="lc-booking-flow-muted">Service</span>
                  <span className="text-right font-bold text-black">
                    <span className="lc-booking-highlight-title block text-base">
                      {draft.isPackage ? draft.packageName : draft.categoryName}
                    </span>
                    {draft.isPackage ? (
                      <span className="text-xs font-semibold text-brand">All-In-One Package Bundle</span>
                    ) : realUser?.role === 'contractor' && contractorServiceNames ? (
                      <span className="text-xs font-semibold">{contractorServiceNames}</span>
                    ) : draft.serviceName ? (
                      <span className="text-xs font-semibold">{draft.serviceName}</span>
                    ) : null}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="lc-booking-flow-muted">Booking</span>
                  <span className="font-bold capitalize text-black">{draft.bookingType}</span>
                </div>
                <div className="flex justify-between">
                  <span className="lc-booking-flow-muted">Date</span>
                  <span className="font-bold text-black">
                    {draft.bookingType === 'instant' ? 'Today (ASAP)' : new Date(draft.serviceDate).toLocaleDateString()}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="lc-booking-flow-muted">Time</span>
                  <span className="font-bold text-black">
                    {draft.bookingType === 'instant' ? 'Earliest Available' : draft.timeSlot}
                  </span>
                </div>
                {(draft.bookingType !== 'instant' ||
                  ((draft.chargeType || 'PER_HOUR') === 'PER_HOUR' &&
                    (parseFloat(draft.hours) > 0 || parseFloat(draft.minHours) > 0))) && (
                  <div className="flex justify-between">
                    <span className="lc-booking-flow-muted">Duration</span>
                    <span className="font-bold text-black">
                      {draft.bookingType === 'instant'
                        ? formatDuration(resolveDraftBookingHours(draft))
                        : ((draft.chargeType || 'PER_HOUR') === 'PER_HOUR' && (Number(draft.minHours) > 0 || Number(draft.maxHours) > 0))
                          ? formatDuration(resolveDraftBookingHours(draft))
                          : durationKindLabel(draft.durationKind)}
                    </span>
                  </div>
                )}

                <p className="flex items-start gap-2 font-medium text-black">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  {draft.address}
                </p>
                {draft.notes ? (
                  <div className="flex flex-col gap-1 pt-2 border-t border-slate-100">
                    <span className="lc-booking-flow-muted">Instructions</span>
                    <span className="text-sm font-medium text-slate-800 bg-slate-50/50 p-2.5 rounded-lg border border-slate-100">
                      {draft.notes}
                    </span>
                  </div>
                ) : null}
                <div className="border-t border-slate-200 pt-3 mt-2">
                  {calculatedBill.isPackage && calculatedBill.package && (
                    <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-3 mb-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-indigo-900">
                          <Package className="h-4 w-4 text-brand" />
                          {calculatedBill.package.name}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {calculatedBill.package.badge && (
                            <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[9px] font-black text-slate-900 shadow-2xs">
                              {calculatedBill.package.badge}
                            </span>
                          )}
                          {(calculatedBill.package.estimatedDurationMins || draft.packageDuration) && (
                            <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[9px] font-bold text-indigo-800">
                              ~{calculatedBill.package.estimatedDurationMins || draft.packageDuration} min
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Package Description */}
                      {(calculatedBill.package.description || calculatedBill.package.shortDescription || draft.packageDescription) && (
                        <div className="rounded-lg bg-white/90 p-2 text-xs text-slate-700 border border-indigo-100/80 space-y-0.5">
                          <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 block">Package Details:</span>
                          <p className="leading-relaxed text-slate-600 font-medium">
                            {calculatedBill.package.description || calculatedBill.package.shortDescription || draft.packageDescription}
                          </p>
                        </div>
                      )}

                      {calculatedBill.package.inclusions && calculatedBill.package.inclusions.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[11px] font-bold text-slate-600">Includes ({calculatedBill.package.inclusions.length}):</p>
                          <div className="flex flex-wrap gap-1">
                            {calculatedBill.package.inclusions.map((inc, i) => (
                              <span key={i} className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 border border-slate-200 shadow-2xs">
                                ✓ {inc.name} {inc.quantity > 1 ? `(x${inc.quantity})` : ''}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {/* Estimated Service Timing */}
                  {!calculatedBill.isPackage && calculatedBill.hasSetDuration && (
                    <div className="flex justify-between items-center bg-teal-50/80 border border-teal-200/80 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-teal-950 mb-2">
                      <span className="flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-brand" />
                        <span>Estimated Service Timing</span>
                      </span>
                      <span className="font-extrabold text-teal-900">
                        ~{calculatedBill.formattedDuration}
                      </span>
                    </div>
                  )}

                  {calculatedBill.isPackage ? (
                    <div className="flex justify-between font-semibold text-black">
                      <span className="flex flex-col">
                        <span>Package Base Fee</span>
                        <span className="text-[11px] text-slate-500 font-medium">
                          Predefined fixed bundle rate
                        </span>
                      </span>
                      <span>{formatInr(calculatedBill.subTotal || calculatedBill.basePrice)}</span>
                    </div>
                  ) : realUser?.role === 'contractor' && calculatedBill.breakdown && calculatedBill.breakdown.length > 0 ? (
                    calculatedBill.breakdown.map((item, idx) => (
                      <div key={idx} className="flex justify-between font-semibold text-black mb-2">
                        <span className="flex flex-col">
                          <span>{item.name || 'Service fee'}</span>
                          <span className="text-[11px] text-slate-500 font-medium">
                            {`Hourly rate (${formatInr(item.hourlyRate)}/hr) × ${item.hours === 0.5 ? '30 min' : `${item.hours} hrs`}${item.quantity > 1 ? ` × ${item.quantity} service providers` : ''}`}
                          </span>
                        </span>
                        <span>{formatInr(item.subTotal)}</span>
                      </div>
                    ))
                  ) : (
                    <div className="flex justify-between font-semibold text-black">
                      <span className="flex flex-col">
                        <span>Service fee</span>
                        <span className="text-[11px] text-slate-500 font-medium">
                          {(() => {
                            const breakdownItem = calculatedBill.breakdown?.[0]
                            const itemCt = breakdownItem?.chargeType || draft.chargeType || 'PER_HOUR'
                            const itemUnitName = breakdownItem?.unitName || draft.unitName || 'unit'
                            const q = draft.quantity || 1
                            const effectiveSubTotal = Number(calculatedBill.subTotal || calculatedBill.basePrice || draft.servicePrice || 0)
                            if (itemCt === 'NONE') {
                              const unitRate = q > 0 ? effectiveSubTotal / q : effectiveSubTotal
                              return `Fixed / flat rate (${formatInr(unitRate)})${q > 1 ? ` × ${q}` : ''}`
                            }
                            if (itemCt === 'UNIT_WISE') {
                              const unitRate = q > 0 ? effectiveSubTotal / q : effectiveSubTotal
                              return `Unit rate (${formatInr(unitRate)}/${itemUnitName})${q > 1 ? ` × ${q}` : ''}`
                            }
                            const h = breakdownItem?.hours || resolveDraftBookingHours(draft)
                            const hLabel = h === 0.5 ? '30 min' : `${h} ${h === 1 ? 'hr' : 'hrs'}`
                            const unitHourlyRate = (h * q) > 0 ? (effectiveSubTotal / (h * q)) : effectiveSubTotal
                            return `Hourly rate (${formatInr(unitHourlyRate)}/hr) × ${hLabel}${q > 1 ? ` × ${q} service providers` : ''}`
                          })()}
                        </span>
                      </span>
                      <span>{formatInr(calculatedBill.subTotal || calculatedBill.basePrice || Number(draft.servicePrice || 0))}</span>
                    </div>
                  )}
                  {calculatedBill.serviceDiscount > 0 ? (
                    <div className="mt-1.5 flex justify-between font-semibold text-emerald-600">
                      <span className="flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                        Special Service Offer
                      </span>
                      <span>-{formatInr(calculatedBill.serviceDiscount)}</span>
                    </div>
                  ) : null}
                  {calculatedBill.maxHourDiscount > 0 ? (
                    <div className="mt-1 flex justify-between font-semibold text-emerald-600">
                      <span>Duration Discount (8+ hrs)</span>
                      <span>-{formatInr(calculatedBill.maxHourDiscount)}</span>
                    </div>
                  ) : null}
                  {calculatedBill.platformFee > 0 && (
                    <div className="mt-1 flex justify-between lc-booking-flow-muted">
                      <span>Platform Fee</span>
                      <span>{formatInr(calculatedBill.platformFee)}</span>
                    </div>
                  )}
                  {calculatedBill.taxes > 0 && (
                    <div className="mt-1 flex justify-between lc-booking-flow-muted">
                      <span>Taxes (GST)</span>
                      <span>{formatInr(calculatedBill.taxes)}</span>
                    </div>
                  )}
                  {calculatedBill.userCommissionAmount > 0 && (
                    <div className="mt-1 flex justify-between lc-booking-flow-muted">
                      <span>Platform Commission</span>
                      <span>{formatInr(calculatedBill.userCommissionAmount)}</span>
                    </div>
                  )}

                  {/* Wallet Discount Section */}
                  {(() => {
                    const walletInfo = calculatedBill.walletInfo;
                    const walletBalance = Number(walletInfo?.walletBalance ?? walletInfo?.availableBalance ?? 0);
                    const canApplyWallet = walletUsable > 0;

                    if (walletBalance > 0) {
                      return (
                        <div className="mt-3 p-3.5 bg-gradient-to-r from-amber-50 via-orange-50/50 to-amber-50 border border-amber-200/90 rounded-2xl space-y-2.5 shadow-2xs">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2.5">
                              <div className="p-2 rounded-xl bg-amber-500 text-white shadow-2xs">
                                <Wallet className="w-4 h-4" />
                              </div>
                              <div>
                                <p className="text-xs font-bold text-slate-900">A2Z Customer Wallet</p>
                                <p className="text-[11px] font-medium text-amber-900">
                                  Available: <span className="font-bold">{formatInr(walletBalance)}</span>
                                  {canApplyWallet ? ` • Usable now: ${formatInr(walletUsable)} (${walletPct}%)` : ''}
                                </p>
                              </div>
                            </div>
                            {canApplyWallet ? (
                              <label className="relative inline-flex items-center cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(useWallet)}
                                  onChange={(e) => setUseWallet(e.target.checked)}
                                  className="sr-only peer"
                                />
                                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
                              </label>
                            ) : (
                              <span className="text-[10px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md">
                                {walletInfo?.enabled === false
                                  ? 'Unavailable'
                                  : walletInfo?.meetsMinimum === false
                                    ? `Min order ${formatInr(walletInfo?.minimumBookingAmount || 0)}`
                                    : 'Balance too low'}
                              </span>
                            )}
                          </div>
                          {useWallet && canApplyWallet && (
                            <div className="flex justify-between items-center text-xs font-bold text-emerald-700 pt-2 border-t border-amber-200/80">
                              <span className="flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                Paid from wallet:
                              </span>
                              <span className="font-mono text-sm">-{formatInr(walletUsable)}</span>
                            </div>
                          )}
                        </div>
                      )
                    }

                    return (
                      <div className="mt-3 p-3 bg-slate-50 border border-slate-200/80 rounded-2xl flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div className="p-1.5 rounded-lg bg-slate-200/80 text-slate-500">
                            <Wallet className="w-4 h-4" />
                          </div>
                          <div>
                            <p className="text-xs font-bold text-slate-800">A2Z Wallet</p>
                            <p className="text-[11px] text-slate-500">Balance: ₹0 • Wallet Deduction: ₹0 • Earn 15% cashback</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigate('/user/wallet')}
                          className="text-xs font-bold text-brand hover:underline px-2 py-1"
                        >
                          View Wallet
                        </button>
                      </div>
                    )
                  })()}

                  {/* Wallet Deduction in Bill Breakdown */}
                  <div className="mt-2 flex justify-between font-semibold">
                    <span className="flex items-center gap-1.5 text-slate-700">
                      <Wallet className="h-3.5 w-3.5 text-amber-600" />
                      Wallet Deduction
                    </span>
                    {walletActive ? (
                      <span className="font-mono text-emerald-600 font-bold">
                        -{formatInr(walletUsable)}
                      </span>
                    ) : (
                      <span className="font-mono text-slate-400 font-medium">₹0</span>
                    )}
                  </div>

                  <div className="mt-2 flex justify-between text-base font-extrabold text-black">
                    <span>Total Payable</span>
                    <span>
                      {formatInr(
                        Math.max(0, (calculatedBill.totalAmount || calculatedBill.subTotal || calculatedBill.basePrice || Number(draft.servicePrice || 0)) - (walletActive ? walletUsable : 0))
                      )}
                    </span>
                  </div>
                  {(calculatedBill.totalSavings > 0 || calculatedBill.serviceDiscount > 0 || (walletActive && walletUsable > 0)) && (
                    <div className="mt-2.5 rounded-xl bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200/80 p-2 text-center text-xs font-bold text-emerald-800">
                      🎉 Total savings on this booking: {formatInr(Number(calculatedBill.totalSavings || calculatedBill.serviceDiscount || 0) + (walletActive ? Number(walletUsable || 0) : 0))}!
                    </div>
                  )}
                  {calculatedBill.specialOffer?.isLimitEnabled && !calculatedBill.isPackage && (
                    <div
                      className={`mt-2 rounded-xl border px-3 py-2 text-[11px] font-semibold ${
                        calculatedBill.specialOffer.isEligible
                          ? 'border-amber-200 bg-amber-50/90 text-amber-900'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      {calculatedBill.specialOffer.message}
                    </div>
                  )}
                </div>
              </div>

              <div className="lc-booking-flow-card space-y-3">
                <p className="lc-booking-flow-label font-bold text-slate-800">Payment Method</p>
                {(() => {
                  // Cash / Online stay selectable unless the wallet share covers the whole bill
                  const walletOn = walletCoversBill;
                  const method = draft.paymentMethod === 'ONLINE' ? 'ONLINE' : 'CASH';

                  const showCash = calculatedBill?.paymentModes?.cashEnabled !== false && realUser?.role !== 'contractor';
                  const showOnline = calculatedBill?.paymentModes?.onlineEnabled !== false;
                  const colsClass = showCash && showOnline ? 'grid-cols-2' : 'grid-cols-1';
                  const lockedClass = 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-300 opacity-60';

                  return (
                    <>
                      <div className={`grid gap-3 ${colsClass}`}>
                        {showCash && (
                          <button
                            type="button"
                            disabled={walletOn}
                            aria-disabled={walletOn}
                            onClick={() => syncDraft({ paymentMethod: 'CASH' })}
                            className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-3 font-bold transition-all ${walletOn ? lockedClass : method === 'CASH'
                                ? 'border-brand bg-brand/5 text-brand shadow-xs'
                                : 'border-slate-200 text-slate-500 hover:border-brand/30 hover:bg-slate-50'
                              }`}
                          >
                            <IndianRupee className="h-4 w-4" />
                            Cash
                          </button>
                        )}
                        {showOnline && (
                          <button
                            type="button"
                            disabled={walletOn}
                            aria-disabled={walletOn}
                            onClick={() => syncDraft({ paymentMethod: 'ONLINE' })}
                            className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-3 font-bold transition-all ${walletOn ? lockedClass : method === 'ONLINE'
                                ? 'border-brand bg-brand/5 text-brand shadow-xs'
                                : 'border-slate-200 text-slate-500 hover:border-brand/30 hover:bg-slate-50'
                              }`}
                          >
                            <Zap className="h-4 w-4" />
                            Online
                          </button>
                        )}
                      </div>
                      {walletOn ? (
                        <p className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-800">
                          Your A2Z Wallet covers this whole bill. Turn the wallet off to pay by Cash or Online.
                        </p>
                      ) : walletActive ? (
                        <p className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-800">
                          {formatInr(walletUsable)} comes from your wallet. Pay the remaining {formatInr(Math.max(0, calculatedBill.totalAmount - walletUsable))} by {method === 'ONLINE' ? 'Online' : 'Cash'}.
                        </p>
                      ) : null}
                    </>
                  );
                })()}
              </div>

              <MinimumBookingAlert
                minimumBooking={minimumBooking}
                actionLabel={draft.isPackage ? 'Explore Packages' : 'Adjust Details / Duration'}
                onAction={() => {
                  if (draft.isPackage) {
                    navigate('/user/packages')
                  } else {
                    setCalculatedBill(null)
                    goStep('details')
                  }
                }}
              />

              <BookingCancellationInfo bookingType={draft.bookingType} />

              <div className="flex gap-2">
                <button type="button" className="lc-booking-btn-secondary flex-1" onClick={() => { setCalculatedBill(null); goStep('details'); }}>
                  Edit details
                </button>
                <BookingPrimaryButton type="button" className="flex-1" onClick={confirmBooking} disabled={isCreating || isBelowMinimumBooking}>
                  {isCreating
                    ? 'Sending req...'
                    : isBelowMinimumBooking
                      ? `Min ₹${Number(minimumBooking?.minimumAmount || 0).toLocaleString('en-IN')} Required`
                      : 'Send req'}
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                </BookingPrimaryButton>
              </div>
            </motion.div>
          )
        ) : null}

        <BookingTypeSheet
          open={typeSheetOpen}
          onClose={() => setTypeSheetOpen(false)}
          value={draft.bookingType}
          categoryLabel={draft.categoryName}
          onSelect={(id) => {
            syncDraft({ bookingType: id })
            setTypeSheetOpen(false)
            goStep('details')
          }}
        />

        {restrictionError && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl border border-slate-100 text-center space-y-4"
            >
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 border border-rose-100">
                <AlertCircle className="h-8 w-8" />
              </div>
              <div>
                <h3 className="text-lg font-black text-slate-900">Booking Access Restricted</h3>
                <p className="text-xs text-rose-700 font-semibold mt-1">Cancellation Policy Enforcement</p>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed font-medium">
                {restrictionError.message}
              </p>
              {restrictionError.restrictedUntil && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700">
                  <span className="font-bold">Restricted Until: </span>
                  <span>
                    {new Date(restrictionError.restrictedUntil).toLocaleDateString()} {new Date(restrictionError.restrictedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              )}
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-left text-xs text-amber-900 space-y-1">
                <p className="font-bold">Need assistance?</p>
                <p className="text-[11px] text-amber-800">
                  Existing confirmed bookings remain unaffected. If you believe this was an error or would like to request an account review, please contact A2Z Support.
                </p>
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRestrictionError(null)}
                  className="flex-1 rounded-xl bg-slate-900 py-3 text-sm font-bold text-white hover:bg-slate-800 transition"
                >
                  Understood
                </button>
                <a
                  href={`tel:${supportContact.supportPhone}`}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50 transition flex items-center justify-center"
                >
                  Support
                </a>
              </div>
            </motion.div>
          </div>
        )}

        {/* Address Selection Sheet */}
        <SelectAddressSheet
          open={addressSheetOpen}
          onClose={() => setAddressSheetOpen(false)}
          onSelectAddress={handleSelectAddressFromSheet}
        />
      </div>
    </div>
  )
}

