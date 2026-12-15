import { useCallback, useEffect, useState, useRef } from 'react'
import { useBookingLiveSync } from '../../hooks/useBookingLiveSync.js'
import { useNavigate, useParams } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  MapPin,
  Navigation,
  Play,
  X,
  Clock,
  Camera,
  FileText,
  Upload,
  Wallet,
  User,
  Package,
  Boxes,
  Send,
  Sparkles,
  Info,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Banknote,
  Calendar,
} from 'lucide-react'
import { bookingsApi } from '../../api/bookingsApi.js'
import { broadcastsApi } from '../../api/broadcastsApi.js'
import { ApiError } from '../../api/http.js'
import { useSocket } from '../../context/SocketContext.jsx'
import { useSelector } from 'react-redux'
import { AppStackScreenHeader } from '../../components/app/AppStackScreenHeader.jsx'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'
import { uploadMedia, assetUrlFromUpload } from '../../api/uploadApi.js'
import { UPLOAD_FOLDERS } from '../../constants/uploadFolders.js'
import {
  fetchVendorMaterialRequests,
  createVendorMaterialRequest,
  fetchServiceProductMappings,
} from '../../api/inventoryApi.js'
import { LabourBounceCancelModal } from '../../components/labour/LabourBounceCancelModal.jsx'
import {
  getLabourBookingShare,
  getBookingLabourRate,
  getLabourCashCollectAmount,
  getLabourDeductionBreakdown,
} from '../../lib/bookingLabourShare.js'

function formatDateTime(val) {
  if (!val) return '—'
  try {
    const d = new Date(val)
    if (isNaN(d.getTime())) return String(val)
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
  } catch {
    return String(val)
  }
}

function formatDate(val) {
  if (!val) return ''
  try {
    const d = new Date(val)
    if (isNaN(d.getTime())) return String(val)
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
  } catch {
    return String(val)
  }
}

function formatTime(val) {
  if (!val) return ''
  try {
    const d = new Date(val)
    if (isNaN(d.getTime())) return String(val)
    return d.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
  } catch {
    return String(val)
  }
}

function formatCountdown(ms) {
  if (ms <= 0) return '00:00:00'
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
}

const STATUS_CONFIG = {
  ACCEPTED: {
    label: 'Start Journey',
    next: 'EN_ROUTE',
    icon: Navigation,
    color: 'bg-[#1CAE62] shadow-[#1CAE62]/25',
    description: 'Let the customer know you\'re on your way',
  },
  EN_ROUTE: {
    label: 'Start Work',
    next: 'STARTED',
    icon: Play,
    color: 'bg-[#1CAE62] shadow-[#1CAE62]/25',
    description: 'You\'ve arrived — begin the work',
  },
  STARTED: {
    label: 'Finish Job',
    next: 'COMPLETED',
    icon: CheckCircle2,
    color: 'bg-[#1CAE62] shadow-[#1CAE62]/25',
    description: 'Mark the job as completed',
  },
}

const STEP_ORDER = ['ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED']

function isSelfCancelledBooking(b, user) {
  if (!b) return false
  if (String(b.cancelledBy || '').toUpperCase() === 'LABOUR') return true
  const uid = user?._id ? String(user._id) : ''
  if (!uid) return false
  if (Array.isArray(b.rejectedBy) && b.rejectedBy.some((id) => String(id?._id || id) === uid)) {
    return true
  }
  if (
    String(b.cancelledBy || '').toUpperCase() !== 'CUSTOMER' &&
    Array.isArray(b.assignments) &&
    b.assignments.some((a) => {
      const aId = typeof a.labourId === 'object' ? a.labourId?._id : a.labourId
      return String(aId) === uid && a.status === 'CANCELLED'
    })
  ) {
    return true
  }
  return false
}

function isProviderReleasedFromBooking(b, user) {
  if (!b) return false
  const st = String(b.status || '').toUpperCase()
  if (!['CREATED', 'BROADCASTING'].includes(st)) return false
  const uid = user?._id ? String(user._id) : ''
  if (!uid) return false
  const lId = typeof b.laborId === 'object' ? b.laborId?._id : b.laborId
  const accId = typeof b.acceptedLabourId === 'object' ? b.acceptedLabourId?._id : b.acceptedLabourId
  const inAcceptedIds = Array.isArray(b.acceptedLabourIds) && b.acceptedLabourIds.some((id) => String(id?._id || id) === uid)
  const inAssignments = Array.isArray(b.assignments) && b.assignments.some((a) => {
    const aId = typeof a.labourId === 'object' ? a.labourId?._id : a.labourId
    return String(aId) === uid && a.status !== 'CANCELLED'
  })
  return String(lId || '') !== uid && String(accId || '') !== uid && !inAcceptedIds && !inAssignments
}

function isBookingCancelledForLabour(b, user) {
  if (!b) return false
  if (b.status === 'CANCELLED') return true
  if (b.multiServiceBooking?.isMultiService && Array.isArray(b.multiServiceBooking.items)) {
    if (user && user._id) {
      const myItem = b.multiServiceBooking.items.find((it) => {
        const lId = typeof it.assignedLabourId === 'object' ? it.assignedLabourId?._id : it.assignedLabourId
        return String(lId) === String(user._id)
      })
      if (myItem && myItem.status === 'CANCELLED') return true
    }
    if (b.multiServiceBooking.items.every((it) => it.status === 'CANCELLED')) return true
  }
  if (Array.isArray(b.assignments) && b.assignments.length > 0) {
    if (user && user._id) {
      const myAssignment = b.assignments.find((a) => {
        const aId = typeof a.labourId === 'object' ? a.labourId?._id : a.labourId
        return String(aId) === String(user._id)
      })
      if (myAssignment && myAssignment.status === 'CANCELLED') return true
    }
    if (b.assignments.every((a) => a.status === 'CANCELLED')) return true
  }
  return false
}

export function ActiveJob() {
  const { bookingId } = useParams()
  const navigate = useNavigate()
  const socket = useSocket()
  const user = useSelector((state) => state.auth.user)
  const reduce = useReducedMotion()
  const [showPaymentWaiting, setShowPaymentWaiting] = useState(false)
  const [cancelModalOpen, setCancelModalOpen] = useState(false)
  const cancelModalOpenRef = useRef(false)
  const selfCancelledRef = useRef(false)
  const mapRef = useRef(null)
  const markerInstance = useRef(null)

  useEffect(() => {
    cancelModalOpenRef.current = cancelModalOpen
  }, [cancelModalOpen])

  const redirectToHomeOnCancellation = useCallback((reason, cancelledBy = 'CUSTOMER') => {
    const actor = String(cancelledBy || 'CUSTOMER').toUpperCase()
    if (selfCancelledRef.current || actor === 'LABOUR') {
      navigate('/serviceprovider/jobs', { replace: true })
      return
    }
    const defaultMsg =
      actor === 'ADMIN' || actor === 'SYSTEM'
        ? 'This booking was cancelled.'
        : 'This booking was cancelled by the customer.'
    const finalReason = reason || defaultMsg
    navigate('/serviceprovider', {
      replace: true,
      state: {
        cancelledBookingId: bookingId,
        cancellationNotice: finalReason,
        cancellationBy: actor,
      },
    })
  }, [bookingId, navigate])

  const [booking, setBooking] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [updating, setUpdating] = useState(false)
  const [updateError, setUpdateError] = useState('')

  const [otp, setOtp] = useState('')
  const [jobImage, setJobImage] = useState(null)
  const [uploadingImage, setUploadingImage] = useState(false)

  const [reconfirming, setReconfirming] = useState(false)
  const [reconfirmError, setReconfirmError] = useState('')
  const [reconfirmDone, setReconfirmDone] = useState(false)

  const handleReconfirm = useCallback(async () => {
    setReconfirming(true)
    setReconfirmError('')
    try {
      await broadcastsApi.reconfirmBooking(bookingId)
      setReconfirmDone(true)
      setBooking((prev) => (prev ? { ...prev, reconfirmation: { ...prev.reconfirmation, status: 'CONFIRMED' } } : prev))
    } catch (err) {
      setReconfirmError(err instanceof ApiError ? err.message : 'Failed to confirm. Please try again.')
    } finally {
      setReconfirming(false)
    }
  }, [bookingId])

  const handleDeclineReconfirm = useCallback(async () => {
    const confirmed = window.confirm("You will be released from this booking and it will be offered to another provider. Continue?")
    if (!confirmed) return
    selfCancelledRef.current = true
    setReconfirming(true)
    setReconfirmError('')
    try {
      await broadcastsApi.declineReconfirmation(bookingId)
      navigate('/serviceprovider/jobs', { replace: true })
    } catch (err) {
      selfCancelledRef.current = false
      setReconfirmError(err instanceof ApiError ? err.message : 'Failed to update. Please try again.')
      setReconfirming(false)
    }
  }, [bookingId, navigate])

  const [showCashConfirm, setShowCashConfirm] = useState(false)
  const [pendingCashSubmit, setPendingCashSubmit] = useState(null)
  const [confirmingCash, setConfirmingCash] = useState(false)
  const [cashConfirmError, setCashConfirmError] = useState('')

  const handleConfirmCashPayment = useCallback(async () => {
    if (!bookingId) return
    setConfirmingCash(true)
    setCashConfirmError('')
    try {
      const res = await bookingsApi.confirmCashPayment(bookingId)
      const updated = res?.data?.booking
      setBooking((prev) => {
        if (!prev) return updated || prev
        if (updated) {
          // Keep already-populated team member details if the response only has raw ids
          const prevById = new Map(
            (prev.assignments || [])
              .filter((a) => a?.labourId && typeof a.labourId === 'object')
              .map((a) => [String(a.labourId._id), a.labourId])
          )
          const mergedAssignments = Array.isArray(updated.assignments)
            ? updated.assignments.map((a) => {
                if (a?.labourId && typeof a.labourId !== 'object') {
                  const known = prevById.get(String(a.labourId))
                  if (known) return { ...a, labourId: known }
                }
                return a
              })
            : updated.assignments
          return { ...prev, ...updated, assignments: mergedAssignments }
        }
        const uid = String(user?._id || '')
        const nextAssignments = Array.isArray(prev.assignments)
          ? prev.assignments.map((a) => {
              const lid = String(typeof a.labourId === 'object' ? a.labourId?._id : a.labourId)
              return lid === uid ? { ...a, paymentStatus: 'PAID' } : a
            })
          : prev.assignments
        return { ...prev, assignments: nextAssignments, paymentStatus: prev.assignments?.length ? prev.paymentStatus : 'PAID' }
      })
    } catch (err) {
      setCashConfirmError(err instanceof ApiError ? err.message : 'Failed to confirm cash payment')
    } finally {
      setConfirmingCash(false)
    }
  }, [bookingId, user?._id])

  // Material Management State
  const [materialRequest, setMaterialRequest] = useState(null)
  const [serviceProducts, setServiceProducts] = useState([])
  const [loadingMaterials, setLoadingMaterials] = useState(true)
  const [requestingMaterials, setRequestingMaterials] = useState(false)
  const [materialActionMsg, setMaterialActionMsg] = useState('')

  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])

  // Fetch Material Requirements & Request
  const loadMaterialsData = useCallback(async (currentBooking) => {
    if (!bookingId) return
    try {
      setLoadingMaterials(true)
      const res = await fetchVendorMaterialRequests({ bookingId })
      const requests = res?.requests || res?.data?.requests || []
      const existingReq = requests.find(r => String(r.bookingId?._id || r.bookingId) === String(bookingId))
      if (existingReq) {
        setMaterialRequest(existingReq)
      } else if (requests.length > 0) {
        setMaterialRequest(requests[0])
      }

      const sId = currentBooking?.serviceId?._id || currentBooking?.serviceId
      if (sId) {
        const mappings = await fetchServiceProductMappings(sId)
        setServiceProducts(mappings || [])
      }
    } catch (err) {
      console.warn('Could not load material requirements:', err)
    } finally {
      setLoadingMaterials(false)
    }
  }, [bookingId])

  // Fetch booking
  useEffect(() => {
    if (!bookingId) return
    let cancelled = false
    bookingsApi.getBookingStatus(bookingId)
      .then((res) => {
        if (cancelled) return
        const b = res.data?.booking
        if (b && (isSelfCancelledBooking(b, user) || isProviderReleasedFromBooking(b, user))) {
          selfCancelledRef.current = true
          navigate('/serviceprovider/jobs', { replace: true })
          return
        }
        if (b && isBookingCancelledForLabour(b, user)) {
          redirectToHomeOnCancellation(b.cancellationReason, b.cancelledBy || 'CUSTOMER')
          return
        }
        setBooking(b)
        if (b) {
          loadMaterialsData(b)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load job')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [bookingId, loadMaterialsData, redirectToHomeOnCancellation, user])

  // Socket updates
  useEffect(() => {
    if (!socket || !bookingId) return

    const handleStatusUpdate = (data) => {
      if (String(data.bookingId) === String(bookingId)) {
        if (data.status === 'CANCELLED') {
          const actor = String(data.cancelledBy || '').toUpperCase()
          if (selfCancelledRef.current || actor === 'LABOUR') {
            selfCancelledRef.current = true
            if (!cancelModalOpenRef.current) {
              navigate('/serviceprovider/jobs', { replace: true })
            }
            return
          }
          redirectToHomeOnCancellation(data.cancellationReason, actor || 'CUSTOMER')
          return
        }

        setBooking((prev) => {
          if (!prev) return prev
          const newBooking = { ...prev, status: data.status, paymentStatus: data.paymentStatus || prev.paymentStatus }
          if (data.status === 'STARTED' && !newBooking.startedAt) {
            newBooking.startedAt = new Date().toISOString()
          }
          if (newBooking.assignments && newBooking.assignments.length > 0 && user) {
            const myIdx = newBooking.assignments.findIndex(a => {
              const aId = typeof a.labourId === 'object' ? a.labourId._id : a.labourId
              return String(aId) === String(user._id)
            })
            if (myIdx !== -1) {
              newBooking.assignments[myIdx].status = data.status
              if (data.status === 'STARTED' && !newBooking.assignments[myIdx].startedAt) {
                newBooking.assignments[myIdx].startedAt = new Date().toISOString()
              }
            }
          }
          return newBooking
        })
        if (data.paymentStatus === 'PAID') {
          setShowPaymentWaiting(true)
        }
      }
    }

    const handleBookingCancelled = (data) => {
      if (String(data?.bookingId) === String(bookingId)) {
        const actor = String(data?.cancelledBy || '').toUpperCase()
        if (selfCancelledRef.current || actor === 'LABOUR') {
          selfCancelledRef.current = true
          if (!cancelModalOpenRef.current) {
            navigate('/serviceprovider/jobs', { replace: true })
          }
          return
        }
        redirectToHomeOnCancellation(data?.cancellationReason || data?.reason, actor || 'CUSTOMER')
      }
    }

    const handleMaterialUpdate = (data) => {
      if (String(data.bookingId) === String(bookingId) || String(data.requestId) === String(materialRequest?._id)) {
        if (data.request) {
          setMaterialRequest(data.request)
        } else {
          loadMaterialsData(booking)
        }
        if (data.message) {
          setMaterialActionMsg(data.message)
          setTimeout(() => setMaterialActionMsg(''), 7000)
        }
      }
    }

    socket.on('BOOKING_STATUS_UPDATE', handleStatusUpdate)
    socket.on('BOOKING_CANCELLED', handleBookingCancelled)
    socket.on('MATERIAL_REQUEST_UPDATED', handleMaterialUpdate)
    return () => {
      socket.off('BOOKING_STATUS_UPDATE', handleStatusUpdate)
      socket.off('BOOKING_CANCELLED', handleBookingCancelled)
      socket.off('MATERIAL_REQUEST_UPDATED', handleMaterialUpdate)
    }
  }, [socket, bookingId, materialRequest?._id, booking, loadMaterialsData, user, redirectToHomeOnCancellation])

  // Live sync: keeps status, OTPs, payment and the next-step data current without a manual
  // refresh, and redirects if the customer cancels.
  const lastPaymentStatusRef = useRef(null)
  const syncBooking = useCallback((b) => {
    if (isSelfCancelledBooking(b, user) || isProviderReleasedFromBooking(b, user)) {
      selfCancelledRef.current = true
      if (!cancelModalOpenRef.current) {
        navigate('/serviceprovider/jobs', { replace: true })
      }
      return
    }
    if (isBookingCancelledForLabour(b, user)) {
      redirectToHomeOnCancellation(b.cancellationReason, b.cancelledBy || 'CUSTOMER')
      return
    }
    setBooking((prev) => (prev && JSON.stringify(prev) === JSON.stringify(b) ? prev : b))
    const pay = String(b.paymentStatus || '').toUpperCase()
    if (pay === 'PAID' && lastPaymentStatusRef.current && lastPaymentStatusRef.current !== 'PAID') {
      setShowPaymentWaiting(true)
    }
    lastPaymentStatusRef.current = pay
  }, [redirectToHomeOnCancellation, user])

  const liveStatus = String(booking?.status || '').toUpperCase()
  const liveSyncEnabled =
    !loading &&
    liveStatus !== 'CANCELLED' &&
    !(liveStatus === 'COMPLETED' && String(booking?.paymentStatus || '').toUpperCase() === 'PAID')
  useBookingLiveSync({ bookingId, enabled: liveSyncEnabled, intervalMs: 4000, onBooking: syncBooking })

  // Reactive redirect if local booking is marked CANCELLED
  useEffect(() => {
    if (booking && (isSelfCancelledBooking(booking, user) || isProviderReleasedFromBooking(booking, user))) {
      selfCancelledRef.current = true
      if (!cancelModalOpenRef.current) {
        navigate('/serviceprovider/jobs', { replace: true })
      }
      return
    }
    if (booking && isBookingCancelledForLabour(booking, user)) {
      redirectToHomeOnCancellation(booking.cancellationReason, booking.cancelledBy || 'CUSTOMER')
    }
  }, [booking, redirectToHomeOnCancellation, user, navigate])

  const handleRequestMaterials = async () => {
    setRequestingMaterials(true)
    setUpdateError('')
    try {
      const res = await createVendorMaterialRequest({ bookingId })
      if (res?.request) {
        setMaterialRequest(res.request)
      } else {
        await loadMaterialsData(booking)
      }
      setMaterialActionMsg('Material request submitted to Admin for inventory verification!')
      setTimeout(() => setMaterialActionMsg(''), 6000)
    } catch (err) {
      setUpdateError(err instanceof ApiError ? err.message : 'Failed to request materials')
    } finally {
      setRequestingMaterials(false)
    }
  }

  const handleStatusUpdate = useCallback(async (nextStatus, requireOtp = false, bypassCashCheck = false) => {
    if (requireOtp && !otp) {
      setUpdateError('OTP is required.')
      return
    }

    setUpdating(true)
    setUpdateError('')
    try {
      let payload = nextStatus
      if (requireOtp) {
        payload = { status: nextStatus, otp }
        if (nextStatus === 'STARTED' && jobImage) payload.beforeImage = jobImage
        if (nextStatus === 'COMPLETED' && jobImage) payload.afterImage = jobImage
      }

      const res = await bookingsApi.updateBookingStatus(bookingId, payload)
      setOtp('')
      setJobImage(null)
      setBooking((prev) => {
        if (!prev) return prev
        const newBooking = { ...prev, status: nextStatus }
        if (nextStatus === 'STARTED' && !newBooking.startedAt) {
          newBooking.startedAt = res.data?.booking?.startedAt || new Date().toISOString()
        }
        if (newBooking.assignments && newBooking.assignments.length > 0 && user) {
          const myIdx = newBooking.assignments.findIndex(a => {
            const aId = typeof a.labourId === 'object' ? a.labourId._id : a.labourId
            return String(aId) === String(user._id)
          })
          if (myIdx !== -1) {
            newBooking.assignments[myIdx].status = nextStatus
            if (nextStatus === 'STARTED' && !newBooking.assignments[myIdx].startedAt) {
              newBooking.assignments[myIdx].startedAt = res.data?.booking?.assignments?.[myIdx]?.startedAt || new Date().toISOString()
            }
          }
        }
        return newBooking
      })
    } catch (err) {
      setUpdateError(err instanceof ApiError ? err.message : 'Failed to update status')
    } finally {
      setUpdating(false)
    }
  }, [bookingId, navigate, otp, jobImage])

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingImage(true)
    setUpdateError('')
    try {
      const uploaded = await uploadMedia(file, UPLOAD_FOLDERS.GENERAL_MEDIA)
      setJobImage(assetUrlFromUpload(uploaded))
    } catch (err) {
      setUpdateError('Failed to upload image')
    } finally {
      setUploadingImage(false)
    }
  }

  // Track location if EN_ROUTE
  useEffect(() => {
    if (!socket || !booking || booking.status !== 'EN_ROUTE') return

    let watchId
    if ('geolocation' in navigator) {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          socket.emit('LABOUR_LOCATION_UPDATE', {
            bookingId: booking._id,
            customerId: booking.userId?._id || booking.userId,
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          })
        },
        (error) => {
          console.error('Error tracking location:', error)
        },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 5000 }
      )
    }

    return () => {
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId)
    }
  }, [socket, booking])

  const handleCancel = useCallback(
    async (isMaterialOutStock = false) => {
      if (isMaterialOutStock) {
        const confirmed = window.confirm(
          'Cancel this booking because required materials are out of stock in warehouse?'
        )
        if (!confirmed) return

        setUpdating(true)
        setUpdateError('')
        selfCancelledRef.current = true
        try {
          await bookingsApi.updateBookingStatus(bookingId, {
            status: 'CANCELLED',
            reason: 'Required materials out of stock in warehouse',
          })
          navigate('/serviceprovider/jobs', { replace: true })
        } catch (err) {
          selfCancelledRef.current = false
          setUpdateError(err instanceof ApiError ? err.message : 'Failed to cancel')
          setUpdating(false)
        }
        return
      }

      setCancelModalOpen(true)
    },
    [bookingId, navigate]
  )

  const handleCancelledCallback = useCallback(
    ({ status, penaltyDeducted, requiresApproval }) => {
      selfCancelledRef.current = true
      if (requiresApproval) {
        alert(
          'Cancellation request submitted. Flagged as CANCELLATION_REQUESTED for admin approval.'
        )
      } else if (penaltyDeducted > 0) {
        alert(
          `Booking cancelled. Late cancellation penalty of ₹${penaltyDeducted} was deducted from your wallet.`
        )
      } else {
        alert(
          'Booking cancelled successfully with ₹0 penalty (Standard >2h notice). The booking will be re-broadcast to nearby service providers.'
        )
      }
      navigate('/serviceprovider/jobs', { replace: true })
    },
    [navigate]
  )

  // Trigger payment waiting popup ONLY if this specific labourer's status is COMPLETED
  useEffect(() => {
    if (!booking) return
    let rawStatus = booking.status || 'ACCEPTED'
    if (booking.assignments && booking.assignments.length > 0 && user) {
      const myAssignment = booking.assignments.find(a => {
        const aId = typeof a.labourId === 'object' ? a.labourId._id : a.labourId
        return String(aId) === String(user._id)
      })
      if (myAssignment) {
        rawStatus = myAssignment.status || rawStatus
      }
    }
    if (rawStatus === 'ASSIGNED') rawStatus = 'ACCEPTED'
    const status = rawStatus.toUpperCase()

    if (status === 'COMPLETED') {
      setShowPaymentWaiting(true)
    }
  }, [booking, user])

  if (loading) {
    return (
      <div className="space-y-4">
        <AppStackScreenHeader title="Active Job" backTo="/serviceprovider" />
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-brand" />
        </div>
      </div>
    )
  }

  if (error || !booking) {
    return (
      <div className="space-y-4">
        <AppStackScreenHeader title="Active Job" backTo="/serviceprovider" />
        <GlassPanel className="p-6 text-center">
          <p className="text-sm font-semibold text-rose-700">{error || 'Job not found'}</p>
        </GlassPanel>
      </div>
    )
  }

  if (isBookingCancelledForLabour(booking, user)) {
    const cancelledBySelf = isSelfCancelledBooking(booking, user)
    const cancelMsg = cancelledBySelf
      ? 'You have cancelled this booking assignment.'
      : (booking.cancellationReason ||
          (booking.cancelledBy && booking.cancelledBy !== 'CUSTOMER'
            ? 'This booking has been cancelled.'
            : 'This booking was cancelled by the customer.'))
    return (
      <div className="space-y-4">
        <AppStackScreenHeader title="Booking Cancelled" backTo="/serviceprovider" />
        <GlassPanel className="p-8 text-center space-y-4 bg-rose-50/70 border-rose-200">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-rose-100 text-rose-600">
            <X className="h-8 w-8" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-900">Booking Cancelled</h3>
            <p className="mt-1 text-sm text-slate-600">{cancelMsg}</p>
          </div>
          <p className="text-xs text-slate-500">Redirecting...</p>
        </GlassPanel>
      </div>
    )
  }

  let rawStatus = booking.status || 'ACCEPTED'

  if (booking.assignments && booking.assignments.length > 0 && user) {
    const myAssignment = booking.assignments.find(a => {
      const aId = typeof a.labourId === 'object' ? a.labourId._id : a.labourId
      return String(aId) === String(user._id)
    })
    if (myAssignment) {
      rawStatus = myAssignment.status || rawStatus
    }
  }

  if (rawStatus === 'ASSIGNED') {
    rawStatus = 'ACCEPTED'
  }

  const status = rawStatus.toUpperCase()
  const config = STATUS_CONFIG[status]
  const stepIndex = STEP_ORDER.indexOf(status)
  const isCompleted = status === 'COMPLETED'
  const isCancelled = status === 'CANCELLED'
  const customer = booking.userId && typeof booking.userId === 'object' ? booking.userId : null


  // Check if it's too early to start a scheduled job (more than 30 mins away)
  const isTooEarly = booking.type === 'SCHEDULED' && status === 'ACCEPTED' &&
    (new Date(booking.scheduledAt).getTime() - Date.now() > 30 * 60 * 1000)

  const materialItems = (materialRequest?.items && materialRequest.items.length > 0)
    ? materialRequest.items
    : serviceProducts.map(sp => ({
      productId: sp.productId,
      quantityRequired: sp.quantityRequired || 1,
      unit: sp.unit || sp.productId?.unit || 'Piece',
      itemType: sp.itemType || 'CONSUMABLE',
      itemStatus: 'PENDING_CHECK',
    }))

  const hasRequiredMaterials = materialItems.length > 0
  const materialStatus = materialRequest?.status || (hasRequiredMaterials ? 'UNREQUESTED' : 'NONE')
  const isMaterialRejected = materialStatus === 'REJECTED'
  const isMaterialWaiting = ['REQUESTED', 'PENDING_APPROVAL', 'WAITING_FOR_STOCK', 'UNREQUESTED'].includes(materialStatus)

  return (
    <div className="space-y-4 pb-8">
      <AppStackScreenHeader title="Active Job" backTo="/serviceprovider" />

      {/* Status Header */}
      <GlassPanel className={`border-brand/20 px-4 py-4 text-center ${isCompleted ? 'bg-blue-50' : isCancelled ? 'bg-rose-50' : 'bg-brand/5'}`}>
        {isCompleted ? (
          <CheckCircle2 className="mx-auto h-12 w-12 text-blue-600" />
        ) : isCancelled ? (
          <X className="mx-auto h-12 w-12 text-rose-500" />
        ) : null}
        <p className="mt-2 text-xs font-bold uppercase tracking-wider text-slate-500">Status</p>
        <p className="text-xl font-extrabold text-slate-900">{status.replace('_', ' ')}</p>
        {(booking?._id || bookingId) && (
          <p className="mt-1 text-xs font-bold text-slate-500">
            Booking ID: <span className="font-extrabold text-brand">#{String(booking?._id || bookingId).slice(-6).toUpperCase()}</span>
          </p>
        )}
      </GlassPanel>

      {/* Pre-job Reconfirmation Check-in (Stage 2 assurance for SCHEDULED bookings) */}
      {booking?.reconfirmation?.status === 'PENDING' && !reconfirmDone && (
        <GlassPanel className="p-4 border-amber-300 bg-amber-50/90 text-center space-y-2.5 shadow-sm">
          <div className="flex items-center justify-center gap-2 text-amber-900 font-extrabold text-sm">
            <Calendar className="h-5 w-5 text-amber-700" />
            <span>Please Confirm Your Availability</span>
          </div>
          <p className="text-xs text-amber-800">
            Your job is coming up on {formatDateTime(booking.scheduledAt)}. Please confirm you're still
            available, or let us know now so we can find a replacement in time.
          </p>
          {reconfirmError && <p className="text-xs font-semibold text-rose-700">{reconfirmError}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleDeclineReconfirm}
              disabled={reconfirming}
              className="flex-1 rounded-xl border border-amber-300 bg-white py-2.5 text-xs font-bold text-amber-800 disabled:opacity-50"
            >
              Can't Make It
            </button>
            <button
              type="button"
              onClick={handleReconfirm}
              disabled={reconfirming}
              className="flex-1 rounded-xl bg-amber-600 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-md disabled:opacity-50"
            >
              {reconfirming ? 'Confirming...' : "Yes, I'm Available"}
            </button>
          </div>
        </GlassPanel>
      )}
      {(booking?.reconfirmation?.status === 'CONFIRMED' || reconfirmDone) && (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-center text-xs font-semibold text-emerald-700">
          Thanks for confirming — this job stays on your schedule.
        </p>
      )}

      {/* Pending Cash Collection Banner */}
      {(() => {
        if (!isCompleted || booking?.paymentMethod !== 'CASH') return null
        const uid = String(user?._id || '')
        const myAssignments = Array.isArray(booking?.assignments)
          ? booking.assignments.filter((a) => String(typeof a.labourId === 'object' ? a.labourId?._id : a.labourId) === uid && a.status !== 'CANCELLED')
          : []
        const isMyCashPaid = booking?.paymentStatus === 'PAID' || (myAssignments.length > 0 && myAssignments.every((a) => a.paymentStatus === 'PAID'))
        if (isMyCashPaid) return null
        const cashToCollect = getLabourCashCollectAmount(booking, user?._id) || Math.round(booking?.totalAmount || booking?.basePrice || 0)
        return (
          <GlassPanel className="p-4 border-emerald-300 bg-emerald-50/90 text-center space-y-2.5 shadow-sm">
            <div className="flex items-center justify-center gap-2 text-emerald-800 font-extrabold text-sm">
              <Banknote className="h-5 w-5 text-emerald-600" />
              <span>Pending COD Handover: ₹{cashToCollect.toLocaleString('en-IN')}</span>
            </div>
            <p className="text-xs text-emerald-700">
              Job is completed! Please collect cash from the customer and confirm handover.
            </p>
            <button
              type="button"
              onClick={() => setShowPaymentWaiting(true)}
              className="w-full rounded-xl bg-emerald-600 py-3 text-xs font-black uppercase tracking-wider text-white shadow-md hover:bg-emerald-700 active:scale-95 transition"
            >
              Collect &amp; Confirm Cash Received
            </button>
          </GlassPanel>
        )
      })()}

      {/* Progress Steps */}
      <GlassPanel className="p-4">
        <div className="flex items-center justify-between">
          {STEP_ORDER.map((step, i) => {
            const done = i <= stepIndex
            return (
              <div key={step} className="flex items-center">
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold ${done ? 'bg-brand text-white' : 'bg-slate-100 text-slate-400'
                    }`}
                >
                  {done ? <Check className="h-4 w-4" /> : i + 1}
                </span>
                {i < STEP_ORDER.length - 1 && (
                  <div className={`mx-1 h-0.5 w-6 sm:w-10 ${i < stepIndex ? 'bg-brand' : 'bg-slate-200'}`} />
                )}
              </div>
            )
          })}
        </div>
        <div className="mt-2 flex justify-between text-[10px] font-bold text-slate-500">
          <span>Accepted</span>
          <span>On Way</span>
          <span>Working</span>
          <span>Done</span>
        </div>
      </GlassPanel>

      {/* Customer Info */}
      {customer && (
        <GlassPanel className="p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Customer</p>
          <div className="mt-2 flex items-center justify-between">
            <p className="text-sm font-extrabold text-slate-900">{customer.name || 'Customer'}</p>
            {customer.phone && (
              <a href={`tel:${customer.phone}`} className="rounded-lg bg-brand/10 px-3 py-1.5 text-xs font-bold text-brand">
                Call
              </a>
            )}
          </div>
        </GlassPanel>
      )}

      {/* Service Location */}
      {booking.address?.locationText && (
        <GlassPanel className="p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Service Location</p>
          <div className="mt-2 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2 text-sm text-slate-800 font-semibold leading-snug min-w-0 flex-1">
              <MapPin className="h-4 w-4 text-brand shrink-0 mt-0.5" />
              <span className="break-words">{booking.address.locationText}</span>
            </div>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(booking.address.locationText)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 rounded-lg bg-brand/10 px-3 py-1.5 text-xs font-bold text-brand hover:bg-brand/20 transition flex items-center gap-1"
            >
              <Navigation className="h-3.5 w-3.5" /> Directions
            </a>
          </div>
        </GlassPanel>
      )}

      {/* Booking Details */}
      <GlassPanel className="p-4 text-sm">
        {booking && (() => {
          // Same single rule as the Jobs list, Home and Admin screens
          const share = getLabourBookingShare(booking, user?._id);

          let resolvedStartedAt = booking.startedAt;
          if (booking.assignments && booking.assignments.length > 0 && user) {
            const myAssignment = booking.assignments.find(a => {
              const aId = typeof a.labourId === 'object' ? a.labourId?._id : a.labourId;
              return String(aId) === String(user._id);
            });
            if (myAssignment?.startedAt) resolvedStartedAt = myAssignment.startedAt;
          }
          if (booking.multiServiceBooking?.isMultiService && user) {
            const myMulti = (booking.multiServiceBooking.items || []).find(it => {
              const lId = typeof it.assignedLabourId === 'object' ? it.assignedLabourId?._id : it.assignedLabourId;
              return String(lId) === String(user._id);
            });
            if (myMulti?.startedAt) resolvedStartedAt = myMulti.startedAt;
          }

          const isStarted = status === 'STARTED' || status === 'COMPLETED' || Boolean(resolvedStartedAt);

          let serviceStartInfo = null;
          if (isStarted && resolvedStartedAt) {
            serviceStartInfo = {
              label: 'Service Started At',
              value: formatDateTime(resolvedStartedAt),
              badgeClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
              isStarted: true,
            };
          } else if (booking.type === 'SCHEDULED') {
            const dateStr = formatDate(booking.scheduledAt || booking.date);
            const slotStr = booking.timeSlot ? booking.timeSlot.trim() : '';
            const combined = dateStr && slotStr ? `${dateStr} (${slotStr})` : (slotStr || dateStr || 'Scheduled Slot');
            serviceStartInfo = {
              label: 'Service Start Time',
              value: combined,
              badgeClass: 'text-indigo-800 bg-indigo-50 border-indigo-200',
              isStarted: false,
            };
          } else {
            let instantVal = 'Immediate (ASAP)';
            if (booking.timeSlot && booking.timeSlot !== 'Earliest available') {
              instantVal = booking.timeSlot;
            } else if (booking.createdAt) {
              instantVal = `${formatTime(booking.createdAt)} (Immediate)`;
            }
            serviceStartInfo = {
              label: 'Service Start Time',
              value: instantVal,
              badgeClass: 'text-teal-800 bg-teal-50 border-teal-200',
              isStarted: false,
            };
          }

          return (
            <>
              {share > 0 && (() => {
                const deductions = getLabourDeductionBreakdown(booking, user?._id);
                return (
                  <div className="py-0.5 space-y-1">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Your Earning</span>
                      <span className="font-bold text-slate-900">₹{Math.round(share).toLocaleString('en-IN')}</span>
                    </div>
                    {deductions.total > 0 && (
                      <div className="flex flex-wrap justify-end gap-1.5 text-[10px] text-slate-500">
                        {deductions.commission > 0 && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium">Comm: -₹{deductions.commission}</span>
                        )}
                        {deductions.platformFee > 0 && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium">Fee: -₹{deductions.platformFee}</span>
                        )}
                        {deductions.gst > 0 && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium">GST: -₹{deductions.gst}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Booking Time */}
              <div className="flex justify-between items-center py-1 border-t border-slate-100 mt-2">
                <span className="text-slate-500 flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  Booking Time
                </span>
                <span className="font-semibold text-slate-800 text-xs text-right">
                  {formatDateTime(booking.createdAt || booking.date || booking.scheduledAt)}
                </span>
              </div>

              {/* Scheduled Slot (if scheduled & already started, so partner still sees planned slot) */}
              {booking.type === 'SCHEDULED' && serviceStartInfo.isStarted && (
                <div className="flex justify-between items-center py-1 border-t border-slate-100">
                  <span className="text-slate-500 flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    Scheduled Slot
                  </span>
                  <span className="font-semibold text-slate-700 text-xs text-right">
                    {formatDate(booking.scheduledAt || booking.date)} ({booking.timeSlot || 'Scheduled'})
                  </span>
                </div>
              )}

              {/* Service Start Time */}
              <div className="flex justify-between items-center py-1 border-t border-slate-100">
                <span className="text-slate-500 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  {serviceStartInfo.label}
                </span>
                <span className={`font-bold text-right text-xs px-2 py-0.5 rounded border ${serviceStartInfo.badgeClass}`}>
                  {serviceStartInfo.value}
                </span>
              </div>
            </>
          );
        })()}
        {booking && (
          <>
            <div className="flex justify-between items-center py-1 border-t border-slate-100">
              <span className="text-slate-500">Service Timing</span>
              <span className="font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded text-xs border border-teal-200">
                ~{booking.formattedDuration || (booking.totalDurationMins ? `${booking.totalDurationMins} mins` : `${booking.hours || 1} hr`)}
              </span>
            </div>
            {(booking.quantity > 1 || (booking.multiServiceBooking?.items?.length > 0)) && (
              <div className="flex justify-between items-center py-1 border-t border-slate-100">
                <span className="text-slate-500">Service Quantity</span>
                <span className="font-bold text-slate-900">
                  {booking.quantity || booking.multiServiceBooking?.items?.reduce((acc, it) => acc + (it.quantity || 1), 0)} Items
                </span>
              </div>
            )}
          </>
        )}
        {booking.multiServiceBooking?.isMultiService && (() => {
          const myItems = (booking.multiServiceBooking.items || []).filter(it => {
            const lId = typeof it.assignedLabourId === 'object' ? it.assignedLabourId?._id : it.assignedLabourId
            return String(lId) === String(user?._id)
          })
          if (myItems.length === 0) return null
          return (
            <div className="mb-2 pb-2 border-b border-slate-100 space-y-2">
              <span className="text-xs font-bold uppercase tracking-wider text-brand">
                Your Assigned Services ({myItems.length})
              </span>
              {myItems.map((myItem, mIdx) => (
                <div key={myItem._id || mIdx} className="rounded-xl bg-slate-50 p-2.5 border border-slate-200/80">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-black text-slate-900">{myItem.serviceName}</p>
                      {myItem.subServiceName && (
                        <p className="text-xs text-brand font-semibold">{myItem.subServiceName}</p>
                      )}
                    </div>
                    <span className="text-xs font-bold text-slate-800 bg-white px-2 py-0.5 rounded border border-slate-200">
                      Qty: {myItem.quantity || 1}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1.5 text-xs text-slate-600 flex-wrap">
                    <span className="text-teal-800 font-bold bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200">
                      Est. Timing: ~{myItem.formattedDuration || (myItem.totalDurationMins ? `${myItem.totalDurationMins} mins` : `${(myItem.estimatedDurationMins || 45) * (myItem.quantity || 1)} mins`)}
                    </span>
                    <span>•</span>
                    <span className="font-bold text-emerald-700">
                      Earnings: ₹{Math.round((myItem.itemTotal || 0) * getBookingLabourRate(booking))}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )
        })()}
        {booking.packageBooking?.isPackage && (
          <div className="mb-3 rounded-2xl border-2 border-indigo-200/90 bg-gradient-to-br from-indigo-50/70 via-white to-indigo-50/30 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between pb-2 border-b border-indigo-100">
              <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-indigo-950">
                <Package className="h-4 w-4 text-brand" />
                {booking.packageBooking.packageName || 'Service Package'}
              </span>
              {booking.packageBooking.snapshot?.badge && (
                <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-slate-900 shadow-2xs">
                  {booking.packageBooking.snapshot.badge}
                </span>
              )}
            </div>

            {/* Package Details & Description */}
            {(booking.packageBooking.snapshot?.description || booking.packageBooking.snapshot?.shortDescription) && (
              <div className="rounded-xl bg-white p-2.5 text-xs text-slate-700 border border-indigo-100 shadow-2xs space-y-0.5">
                <span className="font-extrabold text-indigo-950 block text-[11px] uppercase tracking-wide">
                  Package Details & Description:
                </span>
                <p className="leading-relaxed text-slate-600 font-medium">
                  {booking.packageBooking.snapshot?.description || booking.packageBooking.snapshot?.shortDescription}
                </p>
              </div>
            )}

            {/* Package Amount & Est Duration */}
            <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100">
              <div>
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Package Amount:</span>
                <p className="font-black text-slate-900 text-sm">
                  ₹{Number(booking.packageBooking.packagePrice || booking.totalAmount).toLocaleString('en-IN')}
                </p>
              </div>
              {booking.packageBooking.snapshot?.estimatedDurationMins && (
                <div className="text-right">
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Est. Duration:</span>
                  <p className="font-extrabold text-indigo-800 text-xs">
                    ~{booking.packageBooking.snapshot.estimatedDurationMins} Mins
                  </p>
                </div>
              )}
            </div>

            {/* Included Services */}
            {booking.packageBooking.inclusions && booking.packageBooking.inclusions.length > 0 && (
              <div className="space-y-1.5 pt-1.5 border-t border-indigo-100">
                <span className="flex items-center gap-1 text-[11px] font-extrabold text-indigo-950 uppercase tracking-wide">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  Included Services ({booking.packageBooking.inclusions.length}):
                </span>
                <div className="space-y-1">
                  {booking.packageBooking.inclusions.map((inc, i) => (
                    <div
                      key={i}
                      className="flex items-start justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-xs border border-indigo-100 shadow-2xs"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-bold text-slate-800 flex items-center gap-1">
                          <Check className="h-3 w-3 text-emerald-600 stroke-[3] shrink-0" />
                          <span className="truncate">{inc.name}</span>
                        </span>
                        {(inc.brand || inc.duration) && (
                          <div className="flex flex-wrap items-center gap-1.5 pl-4 mt-0.5">
                            {inc.brand && (
                              <span className="rounded bg-teal-50 px-1.5 py-0.2 text-[9px] font-bold text-[#015F6C] border border-teal-200">
                                {inc.brand}
                              </span>
                            )}
                            {inc.duration && (
                              <span className="text-[9px] text-slate-400 font-medium">
                                ⏱ {inc.duration}
                              </span>
                            )}
                          </div>
                        )}
                        {inc.description && (
                          <p className="text-[10px] text-slate-500 pl-4 leading-tight mt-0.5 font-medium">
                            {inc.description}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                        Qty: {inc.quantity || 1}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {(booking.notes || booking.userInstructions) && (
          <div className="my-2 rounded-2xl border-2 border-amber-200/90 bg-amber-50/80 p-3.5 space-y-1">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-amber-700 shrink-0" />
              <span className="text-xs font-black uppercase tracking-wider text-amber-900">
                Customer Instructions
              </span>
            </div>
            <p className="text-xs font-semibold text-amber-950 leading-relaxed whitespace-pre-line break-words pl-6">
              {booking.notes || booking.userInstructions}
            </p>
          </div>
        )}
        {booking.paymentMethod && (
          <div className="mt-2 flex justify-between">
            <span className="text-slate-500">Payment</span>
            <span className="font-bold text-slate-900">{booking.paymentMethod}</span>
          </div>
        )}
      </GlassPanel>

      {/* Team Members */}
      {(booking.quantity > 1 || (booking.contractorInfo?.services && booking.contractorInfo.services.length > 0)) && (
        <GlassPanel className="p-4">
          <p className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">Team Members</p>
          <div className="space-y-3">
            {Array.from({ length: booking.quantity || 1 }).map((_, idx) => {
              const assignment = booking.assignments?.[idx];
              const isMe = assignment && String(assignment.labourId?._id || assignment.labourId) === String(user?._id);
              return (
                <div key={idx} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 last:border-0 last:pb-0">
                  <div className="flex items-center gap-3 text-sm text-slate-700">
                    <div className={`flex items-center justify-center w-7 h-7 rounded-full shadow-sm border shrink-0 ${isMe ? 'bg-brand/10 border-brand/20' : 'bg-slate-100 border-slate-200'}`}>
                      <User className={`h-4 w-4 ${isMe ? 'text-brand' : 'text-slate-400'}`} />
                    </div>
                    <div className="flex flex-col">
                      <span className="text-[10px] uppercase font-bold text-slate-400">Professional {idx + 1} {isMe && '(You)'}</span>
                      <span className={`font-bold leading-tight ${assignment ? 'text-slate-800' : 'text-slate-400'}`}>
                        {assignment
                          ? `${assignment.labourId?.fullName || assignment.labourId?.name || 'Assigned'}`
                          : 'Pending Acceptance'}
                      </span>
                    </div>
                  </div>
                  {assignment && assignment.status && (
                    <div className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-md text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                      {assignment.status}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </GlassPanel>
      )}

      {/* Error */}
      {updateError && (
        <motion.p
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          className="flex items-center gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
          {updateError}
        </motion.p>
      )}

      {/* Material Requirements & Stock Verification Section */}
      {(status === 'ACCEPTED' || (['EN_ROUTE', 'STARTED'].includes(status) && (materialRequest || hasRequiredMaterials))) && !isCompleted && !isCancelled && (
        <div className="space-y-3">
          {/* Real-time Flash Notification if Admin took action */}
          {materialActionMsg && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex items-center gap-2 rounded-2xl bg-brand/10 border border-brand/30 p-3.5 text-xs font-bold text-brand shadow-xs"
            >
              <Sparkles className="h-4 w-4 shrink-0 text-brand animate-pulse" />
              <span>{materialActionMsg}</span>
            </motion.div>
          )}

          {/* Required Materials Card */}
          <GlassPanel className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                  <Boxes className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">Required Job Materials</h3>
                  <p className="text-sm font-bold text-slate-900">Inventory Verification</p>
                </div>
              </div>

              {/* Status Badge */}
              {(() => {
                const badgeConfig = {
                  ISSUED: { bg: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'In Stock & Issued', icon: ShieldCheck },
                  APPROVED: { bg: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Approved In Stock', icon: CheckCircle2 },
                  READY_FOR_ISSUE: { bg: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Ready for Issue', icon: CheckCircle2 },
                  WAITING_FOR_STOCK: { bg: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Waiting for Stock', icon: Clock },
                  REQUESTED: { bg: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Pending Admin Check', icon: Clock },
                  PENDING_APPROVAL: { bg: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Pending Admin Check', icon: Clock },
                  REJECTED: { bg: 'bg-rose-50 text-rose-700 border-rose-200', label: 'Out of Stock (Rejected)', icon: ShieldAlert },
                  UNREQUESTED: { bg: 'bg-sky-50 text-sky-700 border-sky-200', label: 'Check Required', icon: Info },
                  NONE: { bg: 'bg-slate-50 text-slate-500 border-slate-200', label: 'No Materials Required', icon: Check },
                }[materialStatus] || { bg: 'bg-slate-50 text-slate-700 border-slate-200', label: materialStatus, icon: Package }

                const IconComponent = badgeConfig.icon

                return (
                  <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${badgeConfig.bg}`}>
                    <IconComponent className="h-3 w-3" />
                    {badgeConfig.label}
                  </span>
                )
              })()}
            </div>

            {/* List of items */}
            {loadingMaterials ? (
              <div className="flex items-center justify-center py-4 text-xs font-semibold text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                Checking required materials...
              </div>
            ) : materialItems.length > 0 ? (
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  Products required for this service ({materialItems.length}):
                </p>
                <div className="space-y-1.5">
                  {materialItems.map((item, idx) => {
                    const prodName = item.productId?.name || item.name || 'Service Product'
                    const qty = item.quantityRequired || item.quantityRequested || 1
                    const unit = item.unit || item.productId?.unit || 'Unit'
                    const isConsumable = item.itemType === 'CONSUMABLE' || item.productId?.itemType === 'CONSUMABLE'

                    const itemStat = item.itemStatus || 'PENDING'
                    const isItemOk = ['ISSUED', 'ALTERNATIVE_ISSUED', 'READY_FOR_ISSUE'].includes(itemStat) || ['APPROVED', 'ISSUED'].includes(materialStatus)
                    const isItemBad = itemStat === 'OUT_OF_STOCK' || materialStatus === 'REJECTED'

                    return (
                      <div
                        key={idx}
                        className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50/80 border border-slate-100 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <div className={`h-6 w-6 rounded-lg flex items-center justify-center shrink-0 ${isItemOk ? 'bg-emerald-100 text-emerald-700' : isItemBad ? 'bg-rose-100 text-rose-700' : 'bg-slate-200 text-slate-600'
                            }`}>
                            {isItemOk ? <Check className="h-3.5 w-3.5" /> : isItemBad ? <X className="h-3.5 w-3.5" /> : <Package className="h-3.5 w-3.5" />}
                          </div>
                          <div>
                            <span className="font-bold text-slate-900 leading-tight block">{prodName}</span>
                            <span className="text-[10px] text-slate-500">
                              {qty} {unit} • <span className={isConsumable ? 'text-amber-600' : 'text-blue-600'}>{isConsumable ? 'Consumable' : 'Equipment'}</span>
                            </span>
                          </div>
                        </div>

                        {item.alternativeIssuedProductId && (
                          <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                            Substituted
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-500">
                  No physical inventory products are mapped to this service. You can start directly, or request materials if you need any for this job.
                </div>
                {['ACCEPTED', 'EN_ROUTE', 'STARTED'].includes(status) && (
                  <button
                    type="button"
                    onClick={() => navigate(`/serviceprovider/materials?newRequest=${bookingId}`)}
                    className="w-full flex items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 py-2.5 px-4 text-xs font-extrabold text-sky-800 hover:bg-sky-100 active:scale-95 transition"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Request Materials for this Job
                  </button>
                )}
              </div>
            )}

            {/* Status Information Box */}
            {hasRequiredMaterials && (
              <div className="pt-1">
                {isMaterialRejected ? (
                  <div className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-800 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold">
                      <ShieldAlert className="h-4 w-4 text-rose-600" />
                      <span>Material Request Rejected by Admin</span>
                    </div>
                    <p className="text-[11px] text-rose-700">
                      Admin declined supplying fresh materials for this booking. Review the note below or continue using your assigned stock.
                    </p>
                    {materialRequest?.adminRemarks && (
                      <p className="text-[11px] font-semibold text-rose-900 bg-white/70 p-1.5 rounded-lg border border-rose-200">
                        Admin Reason: &quot;{materialRequest.adminRemarks}&quot;
                      </p>
                    )}
                  </div>
                ) : materialStatus === 'UNREQUESTED' ? (
                  <div className="rounded-xl bg-sky-50 border border-sky-200 p-3 text-xs text-sky-900 space-y-2">
                    <div className="flex items-center gap-1.5 font-bold">
                      <Info className="h-4 w-4 text-sky-700" />
                      <span>Optional: Request Materials from Admin</span>
                    </div>
                    <p className="text-[11px] text-sky-700">
                      Need materials for this job? Send a stock request to Admin. This is optional — you can start your journey without it.
                    </p>
                    <button
                      type="button"
                      disabled={requestingMaterials}
                      onClick={handleRequestMaterials}
                      className="w-full flex items-center justify-center gap-2 rounded-xl bg-sky-600 py-2.5 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-sky-700 active:scale-95 transition"
                    >
                      {requestingMaterials ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <>
                          <Send className="h-3.5 w-3.5" />
                          Check Stock & Send Request to Admin
                        </>
                      )}
                    </button>
                  </div>
                ) : isMaterialWaiting ? (
                  <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold">
                      <Clock className="h-4 w-4 text-amber-600 animate-pulse" />
                      <span>Material Request Pending with Admin</span>
                    </div>
                    <p className="text-[11px] text-amber-800">
                      Your material request is being reviewed by the Admin. You will be notified here once it is confirmed. You do not have to wait — you can start your journey now.
                    </p>
                    {materialRequest?.adminRemarks && (
                      <p className="text-[11px] font-semibold text-amber-950 bg-white/70 p-1.5 rounded-lg border border-amber-200">
                        Admin Note: &quot;{materialRequest.adminRemarks}&quot;
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold">
                      <ShieldCheck className="h-4 w-4 text-emerald-600" />
                      <span>Materials Approved & Confirmed in Stock</span>
                    </div>
                    <p className="text-[11px] text-emerald-700">
                      Admin has verified warehouse inventory. All materials are ready. You can start your journey.
                    </p>
                  </div>
                )}
              </div>
            )}
          </GlassPanel>
        </div>
      )}

      {/* Global Countdown for Scheduled Jobs */}
      {booking.type === 'SCHEDULED' && booking.scheduledAt && new Date(booking.scheduledAt).getTime() > now && status !== 'STARTED' && !isCompleted && !isCancelled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-center mb-2 mt-4">
          <Clock className="mx-auto mb-1 h-5 w-5 text-amber-500" />
          <p className="text-xs font-bold uppercase text-amber-800">Job Starts In</p>
          <p className="text-xl font-black tabular-nums text-amber-900 tracking-wider">
            {formatCountdown(new Date(booking.scheduledAt).getTime() - now)}
          </p>
        </div>
      )}

      {/* Action Button */}
      {config && !isCompleted && !isCancelled && (
        <div className="space-y-3">
          {isTooEarly ? (
            <GlassPanel className="p-4 text-center">
              <p className="text-sm font-bold text-slate-800">Scheduled for later</p>
              <p className="text-xs text-slate-500 mt-1">
                You can start your journey 30 minutes before the scheduled time.
              </p>
            </GlassPanel>
          ) : (
            <>
              {status === 'EN_ROUTE' ? (
                <GlassPanel className="space-y-4 border-brand/20 bg-brand/5 p-4 text-left">
                  <div>
                    <p className="text-sm font-bold text-slate-800 mb-2">1. Upload Before Work Image <span className="text-xs font-normal text-slate-500">(Optional)</span></p>
                    {jobImage ? (
                      <div className="relative h-40 w-full overflow-hidden rounded-xl border border-slate-200">
                        <img src={jobImage} alt="Before work" className="h-full w-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setJobImage(null)}
                          className="absolute right-2 top-2 rounded-full bg-slate-900/50 p-1.5 text-white backdrop-blur-sm"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ) : (
                      <label className="flex h-40 w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-white/50 text-slate-500 transition hover:border-brand hover:bg-brand/5 hover:text-brand">
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={handleImageUpload}
                          disabled={uploadingImage}
                        />
                        {uploadingImage ? (
                          <Loader2 className="h-6 w-6 animate-spin text-brand" />
                        ) : (
                          <>
                            <Camera className="h-6 w-6" />
                            <span className="text-sm font-semibold">Tap to capture</span>
                          </>
                        )}
                      </label>
                    )}
                  </div>

                  <div>
                    <p className="text-sm font-bold text-slate-800 mb-2">2. Ask customer for Start OTP</p>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="one-time-code"
                      placeholder="Enter 4-digit OTP"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      className="w-full rounded-xl border border-slate-200 p-3 text-lg font-bold tracking-widest text-center outline-hidden focus:border-brand focus:ring-1 focus:ring-brand"
                      maxLength={4}
                    />
                  </div>

                  {updateError && (
                    <p className="flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                      {updateError}
                    </p>
                  )}

                  <button
                    type="button"
                    disabled={updating || otp.length < 4 || uploadingImage}
                    onClick={() => handleStatusUpdate(config.next, true)}
                    className={`flex w-full items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-extrabold text-white shadow-lg transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50 ${config.color}`}
                  >
                    {updating ? <Loader2 className="h-5 w-5 animate-spin" /> : uploadingImage ? 'Uploading photo…' : 'Start Job'}
                  </button>

                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleCancel(false)}
                    className="w-full rounded-xl border border-rose-200 bg-rose-50/70 py-2.5 text-xs font-bold text-rose-700 transition hover:bg-rose-100/80 active:scale-[0.98] disabled:opacity-50"
                  >
                    Emergency / Cancel Journey
                  </button>
                </GlassPanel>
              ) : status === 'STARTED' ? (
                <GlassPanel className="space-y-4 border-blue-600/20 bg-blue-50 p-4 text-left">
                  {booking.hours && (
                    <div className="rounded-xl border border-blue-200 bg-white p-3 text-center mb-2">
                      <Clock className="mx-auto mb-1 h-5 w-5 text-blue-500" />
                      <p className="text-xs font-bold uppercase text-blue-800">Job Time Remaining</p>
                      <p className="text-xl font-black tabular-nums text-blue-900 tracking-wider">
                        {(() => {
                          let startedAt;
                          let myExtraHours = booking.extraHours || 0;
                          if (booking.assignments && booking.assignments.length > 0 && user) {
                            const myAssignment = booking.assignments.find(a => {
                              const aId = typeof a.labourId === 'object' ? a.labourId._id : a.labourId;
                              return String(aId) === String(user._id);
                            });
                            startedAt = myAssignment?.startedAt;
                            if (myAssignment?.extraHours) {
                              myExtraHours += myAssignment.extraHours;
                            }
                          }
                          startedAt = startedAt || booking.startedAt || new Date();

                          const totalHours = (booking.hours || 1) + myExtraHours;
                          const durationMs = totalHours * 60 * 60 * 1000;
                          const elapsed = now - new Date(startedAt).getTime();
                          const remaining = Math.max(0, durationMs - elapsed);
                          return formatCountdown(remaining);
                        })()}
                      </p>
                    </div>
                  )}
                  <div>
                    <p className="text-sm font-bold text-slate-800 mb-2">1. Upload After Work Image <span className="text-xs font-normal text-slate-500">(Optional)</span></p>
                    {jobImage ? (
                      <div className="relative h-40 w-full overflow-hidden rounded-xl border border-slate-200">
                        <img src={jobImage} alt="After work" className="h-full w-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setJobImage(null)}
                          className="absolute right-2 top-2 rounded-full bg-slate-900/50 p-1.5 text-white backdrop-blur-sm"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ) : (
                      <label className="flex h-40 w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-white/50 text-slate-500 transition hover:border-blue-600 hover:bg-blue-600/5 hover:text-blue-600">
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={handleImageUpload}
                          disabled={uploadingImage}
                        />
                        {uploadingImage ? (
                          <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
                        ) : (
                          <>
                            <Camera className="h-6 w-6" />
                            <span className="text-sm font-semibold">Tap to capture</span>
                          </>
                        )}
                      </label>
                    )}
                  </div>

                  <div>
                    <p className="text-sm font-bold text-slate-800 mb-2">2. Ask customer for Completion OTP</p>
                    <input
                      type="text"
                      placeholder="Enter 4-digit OTP"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 p-3 text-lg font-bold tracking-widest text-center outline-hidden focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                      maxLength={4}
                    />
                  </div>

                  <button
                    type="button"
                    disabled={updating || otp.length < 4 || uploadingImage}
                    onClick={() => handleStatusUpdate(config.next, true)}
                    className={`flex w-full items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-extrabold text-white shadow-lg transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50 ${config.color}`}
                  >
                    {updating ? <Loader2 className="h-5 w-5 animate-spin" /> : 'Complete Job'}
                  </button>
                </GlassPanel>
              ) : status === 'ACCEPTED' ? (
                <>
                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleStatusUpdate(config.next, false)}
                    className={`flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-4 text-base font-extrabold text-white shadow-lg transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50 ${config.color}`}
                  >
                    {updating ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <>
                        <config.icon className="h-5 w-5" />
                        {config.label}
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={updating}
                    onClick={() => handleCancel(false)}
                    className="w-full rounded-2xl border-2 border-slate-200 bg-white px-6 py-3 text-sm font-extrabold text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 active:scale-[0.98] disabled:opacity-50"
                  >
                    Cancel Booking
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => handleStatusUpdate(config.next, false)}
                  className={`flex w-full items-center justify-center gap-2 rounded-2xl px-6 py-4 text-base font-extrabold text-white shadow-lg transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50 ${config.color}`}
                >
                  {updating ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      <config.icon className="h-5 w-5" />
                      {config.label}
                    </>
                  )}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Partner Cancellation Modal */}
      <LabourBounceCancelModal
        open={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        booking={booking}
        onCancelled={handleCancelledCallback}
      />

      {/* Payment Waiting Modal */}
      {showPaymentWaiting && (() => {
        const uid = String(user?._id || '')
        const myAssignments = Array.isArray(booking?.assignments)
          ? booking.assignments.filter((a) => String(typeof a.labourId === 'object' ? a.labourId?._id : a.labourId) === uid && a.status !== 'CANCELLED')
          : []
        const isMyPaymentDone = booking?.paymentStatus === 'PAID' || (myAssignments.length > 0 && myAssignments.every((a) => a.paymentStatus === 'PAID'))
        const cashToCollect = getLabourCashCollectAmount(booking, user?._id) || Math.round(booking?.totalAmount || booking?.basePrice || 0)
        return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-xl text-center"
          >
            {isMyPaymentDone ? (
              <>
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
                <h3 className="text-xl font-bold text-slate-900 mb-2">
                  Payment Successfully Received
                </h3>
                <p className="text-sm text-slate-500 mb-6 leading-relaxed">
                  The transaction has been completed successfully and the amount has been credited to your earnings.
                </p>

                {/* Team Members List Inside Popup */}
                {(booking?.quantity > 1 || (booking?.contractorInfo?.services && booking.contractorInfo.services.length > 0)) && (
                  <div className="mb-6 text-left border border-slate-100 rounded-xl p-3 bg-slate-50 overflow-y-auto max-h-40">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Team Members</p>
                    <div className="space-y-2">
                      {Array.from({ length: booking.quantity || 1 }).map((_, idx) => {
                        const a = booking.assignments?.[idx];
                        const isMe = a && String(a.labourId?._id || a.labourId) === String(user?._id);
                        return (
                          <div key={idx} className="flex items-center gap-2 text-sm">
                            <div className={`flex items-center justify-center w-6 h-6 rounded-full shrink-0 ${isMe ? 'bg-brand/10 text-brand' : 'bg-slate-200 text-slate-500'}`}>
                              <User className="h-3.5 w-3.5" />
                            </div>
                            <span className={`font-semibold ${a ? 'text-slate-800' : 'text-slate-400'} truncate`}>
                              {a ? `${a.labourId?.fullName || a.labourId?.name || 'Assigned'}` : 'Pending'} {isMe && '(You)'}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setShowPaymentWaiting(false)
                    navigate('/serviceprovider/earnings', { replace: true })
                  }}
                  className="w-full rounded-xl bg-brand py-3 text-sm font-bold text-white transition hover:bg-brand/90 active:scale-95"
                >
                  Collect Money
                </button>
              </>
            ) : booking?.paymentMethod === 'CASH' ? (
              <>
                <div className="relative mx-auto mb-6 mt-3 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 shadow-xl shadow-emerald-500/20">
                  <Banknote className="h-10 w-10 text-emerald-600" />
                </div>
                <h3 className="text-xl font-black text-slate-900 mb-1">
                  Cash on Delivery (COD) Handover
                </h3>
                <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                  Please collect the cash payment directly from the customer. Click the button below once you have received the cash.
                </p>

                <div className="mb-5 rounded-2xl bg-emerald-50 border border-emerald-200 p-4">
                  <p className="text-xs font-bold text-emerald-800 uppercase tracking-wider">Total Cash to Collect</p>
                  <p className="text-3xl font-black text-emerald-950 mt-1">
                    ₹{cashToCollect.toLocaleString('en-IN')}
                  </p>
                </div>

                {cashConfirmError && (
                  <p className="mb-3 text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl p-2.5">
                    {cashConfirmError}
                  </p>
                )}

                <button
                  type="button"
                  disabled={confirmingCash}
                  onClick={handleConfirmCashPayment}
                  className="w-full rounded-xl bg-emerald-600 py-3.5 text-sm font-extrabold text-white shadow-lg shadow-emerald-600/30 transition hover:bg-emerald-700 active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {confirmingCash ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <>
                      <CheckCircle2 className="h-5 w-5" />
                      Cash Received (Confirm COD Paid)
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setShowPaymentWaiting(false)}
                  className="mt-3 w-full rounded-xl bg-slate-100 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-200 active:scale-95"
                >
                  Close &amp; Collect Later
                </button>
              </>
            ) : (
              <>
                <div className="relative mx-auto mb-8 mt-4 flex h-24 w-24 items-center justify-center">
                  {/* CSS Ripples */}
                  <div className="absolute inset-0 rounded-full bg-blue-400 opacity-75 animate-ping" style={{ animationDuration: '2s' }} />
                  <div className="absolute inset-0 rounded-full bg-indigo-400 opacity-50 animate-ping" style={{ animationDuration: '2s', animationDelay: '1s' }} />

                  {/* Center Glowing Icon */}
                  <motion.div
                    animate={{ scale: [1, 1.1, 1] }}
                    transition={{ repeat: Infinity, duration: 1.5, ease: "easeInOut" }}
                    className="relative z-10 flex h-full w-full items-center justify-center rounded-full bg-gradient-to-tr from-blue-600 to-indigo-500 shadow-xl shadow-blue-500/40"
                  >
                    <Wallet className="h-10 w-10 text-white" strokeWidth={2} />
                  </motion.div>
                </div>
                <h3 className="text-xl font-bold text-slate-900 mb-2">
                  Waiting for Customer Payment
                </h3>
                <p className="text-sm text-slate-500 mb-6 leading-relaxed">
                  Please hold on while the customer completes the transaction...
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowPaymentWaiting(false)
                    navigate('/serviceprovider/jobs', { replace: true })
                  }}
                  className="w-full rounded-xl bg-slate-100 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-200 active:scale-95"
                >
                  Return to Bookings
                </button>
              </>
            )}
          </motion.div>
        </div>
        )
      })()}
    </div>
  )
}
