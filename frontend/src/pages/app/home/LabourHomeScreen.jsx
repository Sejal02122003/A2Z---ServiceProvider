import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  AlertCircle,
  AlertTriangle,
  Award,
  Bell,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Crown,
  Droplets,
  FileText,
  Flame,
  GraduationCap,
  HardHat,
  Headphones,
  IdCard,
  IndianRupee,
  LifeBuoy,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  Menu,
  MessageCircle,
  Navigation,
  Package,
  Phone,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Timer,
  Wallet,
  Wrench,
  X,
} from 'lucide-react'
import { KYC_STATUS } from '../../../constants/userRoles.js'
import { AppPrimaryButton } from '../../../components/app/AppPrimaryButton.jsx'
import { AppSecondaryButton } from '../../../components/app/AppSecondaryButton.jsx'
import { AppSectionHeader } from '../../../components/app-ui/layout/AppSectionHeader.jsx'
import { GlassPanel } from '../../../components/ui/GlassPanel.jsx'
import { useNow } from '../../../hooks/useNow.js'
import { formatSecondsAsClock } from '../../../lib/formatDurationClock.js'
import {
  formatAppUserLocationLabel,
  hasAppUserLocation,
  readAppUserLocation,
} from '../../../lib/appUserLocationStorage.js'
import { AppUserLocationModal } from '../../../components/app/AppUserLocationModal.jsx'
import { LabourAssignmentDetailModal } from '../../../components/labour/LabourAssignmentDetailModal.jsx'
import { VendorJoiningConfirmedModal } from '../../../components/labour/VendorJoiningConfirmedModal.jsx'
import { ServiceProviderIdCardModal } from '../../../components/labour/ServiceProviderIdCardModal.jsx'
import { useLabourPresence } from '../../../hooks/useLabourPresence.js'

import { useLabourSocket } from '../../../hooks/useLabourSocket.js'
import { bookingsApi } from '../../../api/bookingsApi.js'
import { broadcastsApi } from '../../../api/broadcastsApi.js'
import { withdrawalsApi } from '../../../api/withdrawalsApi.js'
import { getPublicSettings } from '../../../api/adminSettingsApi.js'
import { updateLabourSchedule } from '../../../api/userLabourApi.js'
import { vendorTrialApi } from '../../../api/vendorTrialApi.js'
import { readWalletState, subscribeWallet } from '../../../lib/labourWalletStorage.js'
import {
  buildEarningsGlance,
  buildUpcomingSchedule,
  formatInrFromPaise,
  offerDistanceKm,
  pickTodayAssignment,
  SAFETY_BANNERS,
} from '../../../lib/labourHomeHelpers.js'
import { whatsAppSupportUrl } from '../../../lib/supportContact.js'
import { useBranding } from '../../../context/BrandingContext.jsx'
import {
  buildLabourNotifications,
  markNotificationRead,
  subscribeLabourNotifications,
} from '../../../lib/labourNotifications.js'
import { getLabourBookingShare } from '../../../lib/bookingLabourShare.js'
import { walletEligibilityApi } from '../../../api/walletEligibilityApi.js'
import { ProviderNotificationBanner } from '../../../components/app/ProviderNotificationBanner.jsx'
import { ProviderQRPaymentModal } from '../../../components/app/ProviderQRPaymentModal.jsx'
import { ProviderAppGuide } from '../../../components/labour/ProviderAppGuide.jsx'
import { markAppGuideSeen } from '../../../api/userProfileApi.js'

function getTimeGreeting() {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

function initialsFromName(name) {
  if (!name?.trim()) return '?'
  const parts = name.trim().split(/\s+/)
  const a = parts[0]?.[0]
  const b = parts.length > 1 ? parts[parts.length - 1]?.[0] : ''
  return `${a || ''}${b || ''}`.toUpperCase() || '?'
}

function formatPunchTime(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

const QUICK_ACTIONS = [
  { to: '/serviceprovider/wallet', label: 'My Wallet', icon: Wallet, bg: 'from-emerald-500/15 to-emerald-50', iconTone: 'text-emerald-800' },
  { to: '/serviceprovider/rewards', label: 'Rewards', icon: Award, bg: 'from-amber-500/15 to-amber-50', iconTone: 'text-amber-700' },
  { to: '/serviceprovider/subscription', label: 'Subscription', icon: Crown, bg: 'from-amber-500/15 to-amber-50', iconTone: 'text-amber-700' },
  { to: '/serviceprovider/earnings', label: 'Earnings', icon: IndianRupee, bg: 'from-blue-600/15 to-blue-50', iconTone: 'text-blue-700' },
  { to: '/serviceprovider/jobs', label: 'My jobs', icon: HardHat, bg: 'from-emerald-500/15 to-emerald-50', iconTone: 'text-emerald-800' },
  { to: '/serviceprovider/materials', label: 'Materials', icon: Package, bg: 'from-teal-500/15 to-teal-50', iconTone: 'text-teal-700' },
  { to: '/serviceprovider/work-categories', label: 'Skills', icon: Wrench, bg: 'from-orange-500/15 to-orange-50', iconTone: 'text-orange-800' },
  { to: '/serviceprovider/support', label: 'Support', icon: LifeBuoy, bg: 'from-rose-500/15 to-rose-50', iconTone: 'text-rose-700' },
]

const STATUS_TONE = {
  emerald: 'bg-blue-600',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  sky: 'bg-sky-500',
  brand: 'bg-brand',
}

function SafetyBannerIcon({ icon }) {
  if (icon === 'helmet') return <HardHat className="h-6 w-6" aria-hidden />
  if (icon === 'shield') return <Shield className="h-6 w-6" aria-hidden />
  if (icon === 'droplet') return <Droplets className="h-6 w-6" aria-hidden />
  return <GraduationCap className="h-6 w-6" aria-hidden />
}

/**
 * Worker home — attendance-first dashboard with jobs, earnings, site info, and safety.
 */
// Same rule as dispatch (broadcastService.shouldEnforceSchedule): the schedule given at signup
// (Mon-Sat 09:00-17:00) is not real working hours until the provider saves or changes it.
function isUntouchedDefaultSchedule(schedule) {
  return schedule.length === 7 && schedule.every((s) =>
    s.startTime === '09:00' && s.endTime === '17:00' && (s.isAvailable !== false) === (s.day !== 'Sunday'))
}

export function LabourHomeScreen({ user }) {
  const reduce = useReducedMotion()
  const navigate = useNavigate()
  const location = useLocation()
  const { supportContact } = useBranding()
  const [cancellationNotice, setCancellationNotice] = useState(
    location.state?.cancellationNotice || ''
  )

  useEffect(() => {
    if (location.state?.cancellationNotice) {
      setCancellationNotice(location.state.cancellationNotice)
      window.history.replaceState({}, document.title)
    }
  }, [location.state])

  const now = useNow(1000)
  const [wallet, setWallet] = useState(readWalletState)
  const [jobs, setJobs] = useState({ offers: [], active: [], history: [] }) // legacy fallback if needed
  const { liveOffers, removeOfferLocal } = useLabourSocket()
  const [activeBookings, setActiveBookings] = useState([])
  const [earnings, setEarnings] = useState({
    earnedPaise: 0,
    todayPaise: 0,
    weekPaise: 0,
    monthPaise: 0,
    availablePaise: 0,
    pendingPaise: 0
  })
  const [freeTrialMessage, setFreeTrialMessage] = useState('')

  const loadBookings = useCallback(() => {
    if (!user || user.id === 'guest' || user._id === 'guest') return
    bookingsApi.getMyBookings().then(res => {
      setActiveBookings(res.data?.bookings || [])
    }).catch(err => {
      if (err?.message !== 'Authentication required' && err?.status !== 401) {
        console.error('Failed to load bookings:', err)
      }
    })

    withdrawalsApi.getEarningsSummary().then(res => {
      if (res.data?.earnings) {
        setEarnings(res.data.earnings)
      }
    }).catch(console.error)
  }, [user])

  const [walletEligibility, setWalletEligibility] = useState(null)
  const [loadingEligibility, setLoadingEligibility] = useState(false)
  const [lowWalletModalData, setLowWalletModalData] = useState(null)
  const [qrModalOpen, setQrModalOpen] = useState(false)
  const [qrRechargeAmount, setQrRechargeAmount] = useState(300)

  const loadEligibility = useCallback(() => {
    if (!user || user.id === 'guest' || user._id === 'guest') return
    setLoadingEligibility(true)
    walletEligibilityApi.getProviderEligibility()
      .then(res => {
        if (res?.data) {
          setWalletEligibility(res.data)
        }
      })
      .catch(() => { })
      .finally(() => setLoadingEligibility(false))
  }, [user])

  useEffect(() => {
    loadBookings()
    loadEligibility()
  }, [loadBookings, loadEligibility])

  // Real-time / focus refresh for wallet eligibility
  useEffect(() => {
    const handleRefresh = () => {
      if (document.visibilityState === 'visible') {
        loadEligibility()
      }
    }
    window.addEventListener('focus', handleRefresh)
    document.addEventListener('visibilitychange', handleRefresh)
    return () => {
      window.removeEventListener('focus', handleRefresh)
      document.removeEventListener('visibilitychange', handleRefresh)
    }
  }, [loadEligibility])

  useEffect(() => {
    let cancelled = false
    getPublicSettings().then(res => {
      if (!cancelled && res.data?.freeTrialMessage) {
        setFreeTrialMessage(res.data.freeTrialMessage)
      }
    }).catch(console.error)
    return () => { cancelled = true }
  }, [])

  const [trialData, setTrialData] = useState(null)
  const [showConfirmedModal, setShowConfirmedModal] = useState(false)
  const [showIdCardModal, setShowIdCardModal] = useState(false)
  const [trialChecked, setTrialChecked] = useState(false)

  useEffect(() => {
    if (!user || user.id === 'guest' || user._id === 'guest') return
    let cancelled = false
    vendorTrialApi.getMyTrial().then((res) => {
      if (cancelled) return
      if (res?.data) {
        setTrialData(res.data)
        const t = res.data.trial
        const vendorId = user?._id || user?.id || t?.vendorId
        if ((t?.status === 'CONFIRMED' || user?.vendorStatus === 'CONFIRMED') && vendorId) {
          const key = `a2z_vendor_confirmed_seen_${vendorId}`
          // "Seen" is remembered on the server (works across devices / re-login / cleared storage)
          const seenOnServer = Boolean(res.data.vendor?.joiningModalSeenAt)
          const seenOnDevice = Boolean(localStorage.getItem(key))
          if (!seenOnServer && !seenOnDevice) {
            setShowConfirmedModal(true)
          } else if (!seenOnServer && seenOnDevice) {
            // Already dismissed on this device before the server flag existed: sync it once
            vendorTrialApi.markJoiningSeen().catch(() => { })
          }
        }
      }
    }).catch(() => { }).finally(() => {
      if (!cancelled) setTrialChecked(true)
    })
    return () => { cancelled = true }
  }, [user])

  // ---- First-time "How to use the app" guide ----
  // Waits for the trial check so it never opens on top of the "Joining Confirmed" popup;
  // once that popup is closed, the guide follows.
  const [guideOpen, setGuideOpen] = useState(false)
  const guideUserId = user?._id || user?.id
  const guideSeenKey = guideUserId ? `a2z_app_guide_seen_${guideUserId}` : null

  useEffect(() => {
    if (!guideUserId || guideUserId === 'guest' || !trialChecked || showConfirmedModal) return
    const seen = Boolean(user?.appGuideSeenAt) || Boolean(guideSeenKey && localStorage.getItem(guideSeenKey))
    if (seen) return
    const t = window.setTimeout(() => setGuideOpen(true), 600)
    return () => window.clearTimeout(t)
  }, [guideUserId, guideSeenKey, trialChecked, showConfirmedModal, user?.appGuideSeenAt])

  // Replay from the menu / profile: /serviceprovider?guide=1
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('guide') !== '1') return
    setGuideOpen(true)
    params.delete('guide')
    const rest = params.toString()
    navigate({ pathname: location.pathname, search: rest ? `?${rest}` : '' }, { replace: true })
  }, [location.search, location.pathname, navigate])

  const closeGuide = useCallback(() => {
    setGuideOpen(false)
    if (guideSeenKey) localStorage.setItem(guideSeenKey, 'true')
    if (!user?.appGuideSeenAt) markAppGuideSeen().catch(() => { })
  }, [guideSeenKey, user?.appGuideSeenAt])

  const isConfirmedPartner = useMemo(() => {
    return user?.vendorStatus === 'CONFIRMED' || trialData?.trial?.status === 'CONFIRMED'
  }, [user, trialData])

  const [toast, setToast] = useState('')
  const [safetyIdx, setSafetyIdx] = useState(0)
  const [appLocation, setAppLocation] = useState(() => readAppUserLocation())
  const [workAreaModalOpen, setWorkAreaModalOpen] = useState(false)
  const [timeManagementOpen, setTimeManagementOpen] = useState(false)
  const [notifTick, setNotifTick] = useState(0)
  const [assignmentDetailOpen, setAssignmentDetailOpen] = useState(false)
  const { online, setOnline } = useLabourPresence()
  const [schedule, setSchedule] = useState(() => {
    return user?.labourProfile?.schedule && user.labourProfile.schedule.length === 7
      ? user.labourProfile.schedule
      : [
        { day: 'Monday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Tuesday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Wednesday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Thursday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Friday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Saturday', startTime: '09:00', endTime: '17:00', isAvailable: true },
        { day: 'Sunday', startTime: '09:00', endTime: '17:00', isAvailable: false },
      ]
  })

  const [scheduleSaved, setScheduleSaved] = useState(false)
  const enforceSchedule = scheduleSaved
    || user?.labourProfile?.scheduleCustomized === true
    || !isUntouchedDefaultSchedule(schedule)

  const isScheduleOffline = useMemo(() => {
    if (!online || !enforceSchedule) return false
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const currentDay = days[new Date().getDay()]
    const todaySchedule = schedule.find(s => s.day === currentDay)

    if (!todaySchedule || !todaySchedule.isAvailable) return true

    const now = new Date()
    const hh = String(now.getHours()).padStart(2, '0')
    const mm = String(now.getMinutes()).padStart(2, '0')
    const currentIstStr = `${hh}:${mm}`

    if (currentIstStr < todaySchedule.startTime || currentIstStr > todaySchedule.endTime) {
      return true
    }
    return false
  }, [online, schedule, enforceSchedule])

  // Automatically sync provider coordinates and online/offline status on mount & presence change
  useEffect(() => {
    if (!user || user.id === 'guest' || user._id === 'guest') return
    const targetStatus = (!online || isScheduleOffline) ? 'offline' : 'available'
    // Dispatch uses the device GPS only, never a manually chosen work area
    const syncStatus = (coords) => {
      import('../../../api/locationApi.js').then(({ updateLabourLocation, updateLabourStatus }) => {
        if (coords) updateLabourLocation(coords.latitude, coords.longitude).catch(() => { })
        updateLabourStatus(targetStatus).catch(() => { })
      })
    }
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => syncStatus(pos.coords),
        () => syncStatus(null),
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
      )
    } else {
      syncStatus(null)
    }
    // appLocation: re-send GPS once the provider grants location after this screen has already loaded
  }, [user, online, isScheduleOffline, appLocation])

  const firstName = user?.fullName?.split(/\s/)?.[0]
  const greeting = getTimeGreeting()
  const initials = initialsFromName(user?.fullName)
  const profileImageUrl = user?.profileImageUrl?.trim()
  const kyc = user?.labourProfile?.kycStatus
  const kycOk = kyc === KYC_STATUS.VERIFIED
  const categories = user?.labourProfile?.categoryIds
  const primaryTrade =
    Array.isArray(categories) && categories.length > 0
      ? typeof categories[0] === 'object' && categories[0]?.name
        ? categories[0].name
        : 'Skilled worker'
      : 'Worker'

  const isOnFreeTrial = useMemo(() => {
    if (!user?.labourProfile?.trialEndsAt) return false
    return new Date(user.labourProfile.trialEndsAt).getTime() > Date.now()
  }, [user])


  useEffect(() => subscribeWallet(setWallet), [])
  // Removed dummy subscribeJobDemo
  useEffect(() => subscribeLabourNotifications(() => setNotifTick((t) => t + 1)), [])

  useEffect(() => {
    const onLoc = () => setAppLocation(readAppUserLocation())
    window.addEventListener('lc-app-user-location-changed', onLoc)
    return () => window.removeEventListener('lc-app-user-location-changed', onLoc)
  }, [])

  useEffect(() => {
    if (reduce) return undefined
    const id = window.setInterval(() => {
      setSafetyIdx((i) => (i + 1) % SAFETY_BANNERS.length)
    }, 5200)
    return () => window.clearInterval(id)
  }, [reduce])



  const todayBooking = useMemo(() => {
    return activeBookings.find(b => ['ACCEPTED', 'EN_ROUTE', 'STARTED'].includes(b.status))
  }, [activeBookings])

  const todayAssignment = useMemo(() => {
    if (!todayBooking) return { job: null, kind: null, raw: null }
    return {
      kind: 'active',
      raw: todayBooking,
      job: {
        _id: todayBooking._id,
        siteName: todayBooking.address?.locationText || 'Assigned Site',
        title: todayBooking.address?.locationText || 'Assigned Site',
        role: todayBooking.subcategoryId?.name || 'Worker',
        location: todayBooking.address?.locationText || '',
        shiftLabel: todayBooking.durationKind === 'full_day' ? 'Full day shift' : 'Job',
        rateLabel: `${formatInrFromPaise(Math.round(getLabourBookingShare(todayBooking, user?._id) * 100))} payout`,
        contractor: todayBooking.userId?.name || 'Customer',
        mapQuery: `${todayBooking.address?.coordinates?.coordinates[1]},${todayBooking.address?.coordinates?.coordinates[0]}`,
        facilities: ['Water', 'Rest area'],
        supervisor: todayBooking.userId?.name || 'Customer',
        supervisorPhone: todayBooking.userId?.phone || '',
      }
    }
  }, [todayBooking])

  const todayJob = todayAssignment.job

  const upcomingSchedule = useMemo(() => {
    const scheduled = activeBookings.filter(b => b.type === 'SCHEDULED' && ['ACCEPTED'].includes(b.status) && b._id !== todayBooking?._id)
    return scheduled.map(b => ({
      id: b._id,
      when: new Date(b.scheduledAt).toLocaleDateString(),
      siteName: b.address?.locationText,
      role: b.subcategoryId?.name || 'Worker',
      shiftLabel: b.timeSlot,
      tone: 'brand'
    }))
  }, [activeBookings, todayBooking])



  const earningsObj = earnings

  const notifications = useMemo(
    () => buildLabourNotifications(user, jobs, earnings),
    [user, jobs, earnings, notifTick],
  )

  const hasWorkLocation = useMemo(() => hasAppUserLocation(appLocation), [appLocation])
  const locationLabel = formatAppUserLocationLabel(appLocation) || 'Set your work area'
  const siteLabel = hasWorkLocation ? locationLabel : (todayJob?.siteName || todayJob?.title || 'No site assigned')

  const showToast = useCallback((msg) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2600)
  }, [])

  const handleWorkAreaSaved = useCallback(() => {
    setAppLocation(readAppUserLocation())
  }, [])

  const handleAcceptOffer = async (offerId) => {
    if (!kycOk) {
      showToast('Complete Aadhaar KYC before accepting jobs.')
      navigate('/serviceprovider/kyc')
      return
    }

    // Check if wallet balance is insufficient before attempting acceptance
    if (walletEligibility && walletEligibility.eligible === false) {
      const shortage = Math.max(
        0,
        (walletEligibility.minimumWalletBalance || 300) - (walletEligibility.availableBalance || 0)
      )
      setLowWalletModalData({
        isOpen: true,
        shortageAmount: shortage || 300,
        availableBalance: walletEligibility.availableBalance || 0,
        walletBalance: walletEligibility.walletBalance || 0,
        requiredBalance: walletEligibility.minimumWalletBalance || 300,
        bookingId: offerId,
      })
      return
    }

    try {
      await broadcastsApi.acceptBroadcast(offerId)
      removeOfferLocal(offerId)
      loadBookings() // Refresh active jobs
      showToast('Job accepted — see Active in My Jobs.')
      navigate(`/serviceprovider/active-job/${offerId}`)
    } catch (err) {
      if (err?.code === 'LOW_WALLET_BALANCE' || err?.message?.toLowerCase().includes('wallet balance')) {
        const shortage = err?.data?.shortageAmount || Math.max(
          0,
          (walletEligibility?.minimumWalletBalance || 300) - (walletEligibility?.availableBalance || 0)
        )
        setLowWalletModalData({
          isOpen: true,
          shortageAmount: shortage || 300,
          availableBalance: err?.data?.availableBalance ?? walletEligibility?.availableBalance ?? 0,
          walletBalance: err?.data?.walletBalance ?? walletEligibility?.walletBalance ?? 0,
          requiredBalance: err?.data?.requiredBalance ?? walletEligibility?.minimumWalletBalance ?? 300,
          bookingId: offerId,
        })
        return
      }
      removeOfferLocal(offerId)
      showToast(err.message || 'Failed to accept job. It might have expired.')
    }
  }

  const openDrawer = () => window.dispatchEvent(new CustomEvent('lc-open-app-drawer'))

  // Legacy alertOffers removed, we use liveOffers from socket

  const safetyBanner = SAFETY_BANNERS[safetyIdx]

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      className="-mx-4 space-y-5 overflow-x-hidden pb-4"
      aria-label={user?.fullName ? `Worker home for ${user.fullName}` : 'Worker home'}
    >
      {toast ? (
        <p
          className="mx-4 rounded-xl border border-brand/25 bg-brand/10 px-4 py-2 text-center text-sm font-semibold text-brand"
          role="status"
        >
          {toast}
        </p>
      ) : null}

      {cancellationNotice ? (
        <motion.div
          initial={reduce ? false : { opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          className="mx-4 rounded-2xl border border-rose-200/90 bg-rose-50/95 p-4 text-rose-900 shadow-sm backdrop-blur-xs"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-rose-100 p-2 text-rose-600 shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-rose-900">Job Cancelled by Customer</p>
                <p className="mt-0.5 text-xs text-rose-700 leading-relaxed">
                  {cancellationNotice}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCancellationNotice('')}
              className="rounded-lg p-1 text-rose-400 hover:bg-rose-100 hover:text-rose-700 transition"
              aria-label="Dismiss notice"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </motion.div>
      ) : null}

      {/* Notification & Sound Alert Status Banner */}
      <ProviderNotificationBanner user={user} />

      {/* 1. Fixed / Sticky Top Header Navigation */}
      <div className="pointer-events-none sticky top-0 z-40 -mx-4 bg-transparent px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1 [&>*]:pointer-events-auto">
        <div className="rounded-2xl border border-white/10 bg-slate-900 px-2.5 py-2 text-white shadow-[0_8px_24px_-12px_rgba(15,23,42,0.6)]">
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={openDrawer}
              data-guide="menu"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.07] text-white/90 transition hover:bg-white/15 active:scale-95"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2">
              <Link
                to="/serviceprovider/wallet"
                data-guide="wallet"
                className="flex h-10 items-center gap-1.5 rounded-xl bg-emerald-500/15 px-3.5 text-emerald-100 ring-1 ring-inset ring-emerald-400/25 transition hover:bg-emerald-500/25 active:scale-95"
                aria-label="Open Wallet"
              >
                <Wallet className="h-4 w-4 text-emerald-300" />
                <span className="text-[13px] font-bold leading-none tracking-tight text-white">Wallet</span>
              </Link>

              <button
                type="button"
                onClick={() => navigate('/serviceprovider/notifications')}
                className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.07] text-white/90 transition hover:bg-white/15 active:scale-95"
                aria-label={
                  notifications.unreadCount > 0
                    ? `Notifications, ${notifications.unreadCount} unread`
                    : 'Notifications'
                }
              >
                <Bell className="h-[18px] w-[18px]" />
                {notifications.unreadCount > 0 ? (
                  <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-slate-900">
                    {notifications.unreadCount > 9 ? '9+' : notifications.unreadCount}
                  </span>
                ) : null}
              </button>

              <Link
                to="/serviceprovider/profile"
                className="relative h-10 w-10 shrink-0 rounded-xl transition active:scale-95"
                aria-label="Open profile"
              >
                {profileImageUrl ? (
                  <img
                    src={profileImageUrl}
                    alt=""
                    className="h-10 w-10 rounded-xl object-cover ring-1 ring-white/25"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-slate-600 to-slate-700 text-[13px] font-bold text-white ring-1 ring-white/25">
                    {initials}
                  </span>
                )}
                {kycOk ? (
                  <span className="absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-slate-900">
                    <Check className="h-2.5 w-2.5" strokeWidth={3.5} aria-hidden />
                  </span>
                ) : null}
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Provider Profile Overview Card */}
      <section className="relative px-4 pb-2 pt-1">
        <motion.div
          initial={reduce ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="relative overflow-hidden rounded-[1.75rem] border border-white/20 bg-linear-to-br from-slate-900 via-slate-800 to-slate-950 text-white shadow-[0_20px_50px_-24px_rgba(0,0,0,0.55)]"
        >
          <motion.div
            className="pointer-events-none absolute inset-0 bg-[url('https://images.unsplash.com/photo-1541888946425-d81bb19240f5?w=800&q=60')] bg-cover bg-center opacity-25"
            aria-hidden
          />
          <div className="pointer-events-none absolute inset-0 bg-linear-to-br from-slate-950/85 via-slate-900/75 to-brand/30" aria-hidden />
          <motion.div
            className="pointer-events-none absolute -right-10 top-0 h-40 w-40 rounded-full bg-brand/30 blur-3xl"
            animate={reduce ? undefined : { scale: [1, 1.12, 1], opacity: [0.35, 0.55, 0.35] }}
            transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}
            aria-hidden
          />

          <motion.div className="relative p-4 sm:p-5">
            <div className="flex items-stretch gap-2.5 sm:gap-3">

              <div className="flex min-w-0 flex-1 flex-col justify-center">
                <p className="text-[11px] font-semibold text-white/75">
                  {greeting}
                  {firstName ? `, ${firstName}` : ''} 👋
                </p>
                <h1 className="truncate text-lg font-extrabold tracking-tight sm:text-xl">
                  {user?.fullName?.trim() || firstName || 'Service Provider'}
                </h1>
                <p className="truncate text-xs font-medium text-white/70">{primaryTrade}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {kycOk ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-blue-400/40 bg-blue-600/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-blue-100">
                      <ShieldCheck className="h-2.5 w-2.5" aria-hidden />
                      Verified
                    </span>
                  ) : (
                    <Link
                      to="/serviceprovider/kyc"
                      className="inline-flex items-center gap-0.5 rounded-full border border-amber-300/50 bg-amber-500/25 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-50"
                    >
                      KYC
                      <ChevronRight className="h-2.5 w-2.5" aria-hidden />
                    </Link>
                  )}
                </div>
              </div>

              <div className="flex w-[7.4rem] shrink-0 flex-col justify-between rounded-2xl border border-blue-400/35 bg-linear-to-br from-blue-600/25 to-white/10 p-2.5 shadow-inner backdrop-blur-md sm:w-[8.25rem] sm:p-3">
                <div>
                  <p className="text-[9px] font-bold uppercase tracking-wider text-blue-100/90">This month</p>
                  <p className="mt-0.5 font-mono text-base font-black leading-tight tabular-nums text-white sm:text-lg">
                    {formatInrFromPaise(earnings.monthPaise)}
                  </p>
                  {(earnings.availablePaise ?? 0) > 0 ? (
                    <p className="mt-0.5 truncate text-[9px] font-semibold text-blue-100/85">
                      {formatInrFromPaise(earnings.availablePaise)} withdraw
                    </p>
                  ) : earnings.pendingPaise > 0 ? (
                    <p className="mt-0.5 truncate text-[9px] font-semibold text-amber-100/85">
                      {formatInrFromPaise(earnings.pendingPaise)} clearing
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[9px] text-white/55">From attendance</p>
                  )}
                </div>
                <Link
                  to="/serviceprovider/earnings"
                  className="mt-2 flex w-full items-center justify-center gap-1 rounded-xl bg-linear-to-r from-brand-bright to-brand py-2 text-[10px] font-black text-white shadow-md shadow-brand/30 transition hover:brightness-110 active:scale-[0.98]"
                >
                  <Wallet className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  Withdraw
                </Link>
              </div>
            </div>

            {/* Quick Online / Offline Duty Status Card */}
            <div data-guide="duty-toggle" className="mt-4 flex items-center justify-between rounded-xl border border-white/20 bg-white/10 px-3.5 py-2.5 backdrop-blur-md">
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-3 w-3">
                  {online && !isScheduleOffline ? (
                    <>
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-500"></span>
                    </>
                  ) : (
                    <span className={`inline-flex h-3 w-3 rounded-full ${isScheduleOffline ? 'bg-amber-400' : 'bg-slate-400'}`}></span>
                  )}
                </span>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-black text-white">
                      {!online ? 'You are Offline' : isScheduleOffline ? 'Offline (Schedule)' : 'You are Online'}
                    </span>
                    <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider ${!online
                      ? 'bg-slate-700/80 text-slate-300'
                      : isScheduleOffline
                        ? 'bg-amber-500/30 text-amber-200 border border-amber-400/40'
                        : 'bg-emerald-500/30 text-emerald-200 border border-emerald-400/40'
                      }`}>
                      {!online ? 'Off Duty' : isScheduleOffline ? 'Schedule Off' : 'On Duty'}
                    </span>
                  </div>
                  <p className="text-[10px] text-white/70">
                    {!online
                      ? 'Offline — will not receive broadcast bookings or sound'
                      : isScheduleOffline
                        ? 'Outside working hours in Time Management'
                        : 'Receiving broadcasts & alert sound (open or closed)'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = !online
                  setOnline(next)
                  import('../../../api/locationApi.js').then(({ updateLabourStatus }) => {
                    updateLabourStatus(next ? 'available' : 'offline').catch(() => { })
                  })
                  showToast(next ? 'Status set to ONLINE: Ready for broadcasts' : 'Status set to OFFLINE: Broadcasts paused')
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${online ? 'bg-emerald-500 ring-2 ring-emerald-400/40' : 'bg-slate-600'
                  }`}
                role="switch"
                aria-checked={online}
                title="Toggle Online / Offline status"
              >
                <span className="sr-only">Toggle duty status</span>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${online ? 'translate-x-2.5' : '-translate-x-2.5'
                    }`}
                />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setWorkAreaModalOpen(true)}
              data-guide="work-area"
              className={`mt-4 flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm backdrop-blur-sm transition hover:bg-white/15 ${hasWorkLocation
                ? 'border-white/20 bg-white/10'
                : 'border-amber-300/50 bg-amber-500/20 ring-1 ring-amber-300/40'
                }`}
            >
              <MapPin className="h-4 w-4 shrink-0 text-brand-bright" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-medium text-white/90">{locationLabel}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-white/50" aria-hidden />
            </button>
          </motion.div>
        </motion.div>
      </section>

      <div className="space-y-5 px-4">
        {/* Dynamic Wallet Balance & Booking Acceptance Eligibility Widget */}
        {walletEligibility && (
          <motion.div
            initial={reduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className={`overflow-hidden rounded-3xl border transition-all shadow-lg ${walletEligibility.eligible
              ? 'border-emerald-200/90 bg-gradient-to-br from-emerald-50/70 via-white to-teal-50/40 shadow-emerald-900/5'
              : 'border-amber-300 bg-gradient-to-br from-amber-50/90 via-white to-orange-50/40 shadow-amber-900/10'
              }`}
          >
            {/* Header / Status Banner */}
            <div data-guide="wallet-status" className={`flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b ${walletEligibility.eligible ? 'border-emerald-100 bg-emerald-50/50' : 'border-amber-200 bg-amber-100/60'
              }`}>
              <div className="flex items-center gap-2">
                <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${walletEligibility.eligible ? 'bg-emerald-600 text-white' : 'bg-amber-600 text-white'
                  }`}>
                  <Wallet className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-xs font-black tracking-tight text-slate-900">
                    Wallet Eligibility Status
                  </h3>
                  <p className="text-[10px] text-slate-500 font-medium">
                    Commission Hold: {walletEligibility.commissionPercentage}% · Booking Acceptance Rules
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {walletEligibility.eligible ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-100/80 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-emerald-800 shadow-xs">
                    <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                    Eligible
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-200/90 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-amber-900 shadow-xs animate-pulse">
                    <AlertTriangle className="h-3 w-3 text-amber-700" />
                    Low Balance
                  </span>
                )}
                <button
                  type="button"
                  title="Refresh wallet eligibility"
                  onClick={loadEligibility}
                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white/80 text-slate-500 hover:text-slate-800 transition active:scale-95"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingEligibility ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* 4-Box Key Metrics Grid */}
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="rounded-2xl border border-slate-200/80 bg-white/80 p-2.5 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Wallet Balance</p>
                  <p className="mt-1 font-mono text-base font-black text-slate-900">
                    ₹{Number(walletEligibility.walletBalance || 0).toLocaleString('en-IN')}
                  </p>
                  <p className="text-[9px] text-slate-400">Total deposited funds</p>
                </div>

                <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-2.5 shadow-xs">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-blue-700">Reserved Amount</p>
                    <Lock className="h-3 w-3 text-blue-500" />
                  </div>
                  <p className="mt-1 font-mono text-base font-black text-blue-800">
                    ₹{Number(walletEligibility.reservedAmount || 0).toLocaleString('en-IN')}
                  </p>
                  <p className="text-[9px] text-blue-600">Pending booking hold</p>
                </div>

                <div className={`rounded-2xl border p-2.5 shadow-xs ${walletEligibility.eligible ? 'border-emerald-200 bg-emerald-50/40' : 'border-amber-200 bg-amber-50/60'
                  }`}>
                  <p className={`text-[10px] font-bold uppercase tracking-wider ${walletEligibility.eligible ? 'text-emerald-800' : 'text-amber-800'
                    }`}>Available Balance</p>
                  <p className={`mt-1 font-mono text-base font-black ${walletEligibility.eligible ? 'text-emerald-900' : 'text-amber-900'
                    }`}>
                    ₹{Number(walletEligibility.availableBalance || 0).toLocaleString('en-IN')}
                  </p>
                  <p className="text-[9px] text-slate-500">Balance - Reserved</p>
                </div>

                <div className="rounded-2xl border border-slate-200/80 bg-white/80 p-2.5 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Minimum Required</p>
                  <p className="mt-1 font-mono text-base font-black text-slate-800">
                    ₹{Number(walletEligibility.minimumWalletBalance || 0).toLocaleString('en-IN')}
                  </p>
                  <p className="text-[9px] text-slate-400">Admin configured threshold</p>
                </div>
              </div>

              {/* Informational Guidance & Action Button */}
              {!walletEligibility.eligible ? (
                <div className="rounded-2xl border border-amber-300 bg-amber-50/80 p-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <p className="text-xs font-black text-amber-950 flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-700 shrink-0" />
                        Shortage: ₹{Math.max(0, (walletEligibility.minimumWalletBalance || 0) - (walletEligibility.availableBalance || 0)).toLocaleString('en-IN')}
                      </p>
                      <p className="text-[11px] text-amber-800 leading-snug">
                        Your wallet balance is insufficient to accept bookings. Please recharge your wallet with at least ₹{Math.max(0, (walletEligibility.minimumWalletBalance || 0) - (walletEligibility.availableBalance || 0)).toLocaleString('en-IN')} to become eligible.
                      </p>
                    </div>
                    <Link
                      to="/serviceprovider/wallet"
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-black text-slate-950 shadow-md shadow-amber-500/25 transition hover:bg-amber-400 active:scale-95"
                    >
                      <Wallet className="h-3.5 w-3.5" />
                      Recharge Wallet
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between rounded-xl border border-emerald-200/70 bg-emerald-50/40 px-3 py-2 text-[11px] text-emerald-800">
                  <span className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    You are fully eligible to accept new job broadcasts! Available balance exceeds minimum requirements.
                  </span>
                  <Link to="/serviceprovider/wallet" className="font-bold underline ml-2 shrink-0 hover:text-emerald-950">
                    View Wallet &rarr;
                  </Link>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {/* Service Partner Registration Flow Banner */}
        {(!user?.welcomeKit?.isReceived && !(user?.welcomeKit?.uniformIssued && user?.welcomeKit?.idCardIssued && user?.welcomeKit?.bagIssued)) && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-brand-900 p-4 text-white shadow-xl relative"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-400 text-slate-900 shadow-md">
                  <Clock className="h-6 w-6 stroke-[2.5]" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-300">
                      Registration In Progress
                    </span>
                  </div>
                  <h3 className="mt-1 text-sm sm:text-base font-black text-white">
                    Steps for Service Partner Registration
                  </h3>
                  <p className="mt-0.5 text-[11px] text-slate-300 leading-snug">
                    Complete your Application, KYC, Admin Review, Trial Slot & Welcome Kit to receive customer bookings.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('/serviceprovider/partner-onboarding')}
                className="shrink-0 flex items-center gap-1 rounded-xl bg-amber-400 px-3 py-2 text-xs font-bold text-slate-950 shadow-md shadow-amber-400/20 transition hover:bg-amber-300 active:scale-95"
              >
                <span>View Steps</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </motion.div>
        )}

        {/* State: CONFIRMED Joining & Kit Collection Banner */}
        {isConfirmedPartner && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="overflow-hidden rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-700 to-slate-900 p-4 text-white shadow-xl shadow-emerald-950/20"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-md">
                  <Award className="h-6 w-6 text-yellow-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-white/20 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-emerald-100 backdrop-blur-md">
                      Verified Partner
                    </span>
                    <span className="text-[10px] text-emerald-200">Trial Completed</span>
                  </div>
                  <p className="mt-0.5 text-sm font-extrabold text-white truncate">Joining Confirmed — Collect Your Kit</p>
                  <p className="text-[11px] text-emerald-100/90 truncate">
                    Your trial is cleared! Collect your uniform, ID card & bag from A2Z Hub.
                  </p>
                </div>
              </div>
              <div className="shrink-0 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowIdCardModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-2 text-xs font-black text-slate-950 shadow-md transition hover:bg-amber-300 active:scale-95 cursor-pointer"
                >
                  <IdCard className="h-3.5 w-3.5 text-slate-950" />
                  <span>ID Card</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowConfirmedModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-emerald-950 shadow-md transition hover:bg-emerald-50 active:scale-95 cursor-pointer"
                >
                  <Package className="h-3.5 w-3.5 text-emerald-700" />
                  <span>Kit</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {kycOk && isOnFreeTrial && !isConfirmedPartner && freeTrialMessage && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-center justify-between gap-3 rounded-xl bg-gradient-to-r from-emerald-500/20 to-emerald-500/10 px-4 py-3 border border-emerald-500/30 shadow-lg shadow-emerald-900/20"
          >
            <div className="flex items-start gap-3 w-full">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400 mt-0.5">
                <Sparkles className="h-4 w-4" aria-hidden />
              </span>
              <div className="flex flex-col gap-0.5 w-full">
                <p className="text-[13px] font-bold text-emerald-50">{freeTrialMessage}</p>
                <p className="text-[11px] font-medium text-emerald-200/90">
                  Valid until {new Date(user.labourProfile.trialEndsAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </p>
              </div>
            </div>
          </motion.div>
        )}

        {isScheduleOffline && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-start gap-3 rounded-2xl bg-white/90 backdrop-blur-md border border-amber-200 p-4 shadow-xl shadow-amber-900/5 relative overflow-hidden"
          >
            <div className="pointer-events-none absolute -right-6 -top-6 text-amber-500/10" aria-hidden>
              <AlertCircle className="h-24 w-24" />
            </div>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600 relative z-10">
              <AlertCircle className="h-5 w-5" aria-hidden />
            </div>
            <div className="relative z-10 flex-1">
              <h3 className="text-sm font-extrabold text-slate-900">Currently Offline (Schedule)</h3>
              <p className="mt-1 text-[13px] font-medium text-slate-600 leading-relaxed">
                Your global toggle is on, but your current schedule shows you are offline or outside working hours. You will not receive any instant or scheduled bookings right now.
              </p>
            </div>
          </motion.div>
        )}

        {/* Time Management Section */}
        <motion.section
          initial={reduce ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.04 }}
          aria-labelledby="time-management-heading"
          data-guide="time-management"
        >
          <GlassPanel className="border-slate-200/90 p-4">
            <button
              type="button"
              onClick={() => setTimeManagementOpen(!timeManagementOpen)}
              className="flex w-full items-center justify-between text-left focus:outline-none"
            >
              <div className="flex flex-col items-start">
                <h2 id="time-management-heading" className="text-base font-extrabold text-slate-900">
                  Time Management
                </h2>
                <span className="text-[11px] font-semibold text-slate-500 mt-0.5 uppercase tracking-wide">
                  {new Date().toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}
                </span>
              </div>
              <ChevronDown
                className={`h-5 w-5 text-slate-400 transition-transform ${timeManagementOpen ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </button>
            <AnimatePresence initial={false}>
              {timeManagementOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0, marginTop: 0 }}
                  animate={{ height: 'auto', opacity: 1, marginTop: 16 }}
                  exit={{ height: 0, opacity: 0, marginTop: 0 }}
                  className="overflow-hidden"
                >
                  <div className="space-y-4">
                    {schedule.map((daySchedule, idx) => (
                      <div key={daySchedule.day} className="flex flex-wrap items-center justify-between gap-y-3 gap-x-2 border-b border-slate-100 pb-3 last:border-0 last:pb-0">
                        <div className="w-24 shrink-0 font-medium text-slate-700 text-sm order-1">
                          {daySchedule.day}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const newSchedule = [...schedule];
                            newSchedule[idx] = { ...newSchedule[idx], isAvailable: !newSchedule[idx].isAvailable };
                            setSchedule(newSchedule);
                          }}
                          className={`relative ml-2 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 order-2 sm:order-3 ${daySchedule.isAvailable ? 'bg-brand' : 'bg-slate-300'
                            }`}
                          role="switch"
                          aria-checked={daySchedule.isAvailable}
                        >
                          <span className="sr-only">Toggle {daySchedule.day} availability</span>
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${daySchedule.isAvailable ? 'translate-x-2.5' : '-translate-x-2.5'
                              }`}
                          />
                        </button>
                        <div className="w-full sm:w-auto sm:flex-1 flex items-center gap-2 order-3 sm:order-2">
                          <input
                            type="time"
                            value={daySchedule.startTime}
                            onChange={(e) => {
                              const newSchedule = [...schedule];
                              newSchedule[idx] = { ...newSchedule[idx], startTime: e.target.value };
                              setSchedule(newSchedule);
                            }}
                            disabled={!daySchedule.isAvailable}
                            className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-900 bg-slate-50 focus:border-brand focus:ring-1 focus:ring-brand disabled:opacity-50"
                          />
                          <span className="text-xs text-slate-500">to</span>
                          <input
                            type="time"
                            value={daySchedule.endTime}
                            onChange={(e) => {
                              const newSchedule = [...schedule];
                              newSchedule[idx] = { ...newSchedule[idx], endTime: e.target.value };
                              setSchedule(newSchedule);
                            }}
                            disabled={!daySchedule.isAvailable}
                            className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-900 bg-slate-50 focus:border-brand focus:ring-1 focus:ring-brand disabled:opacity-50"
                          />
                        </div>
                      </div>
                    ))}
                  </div>


                  <AppPrimaryButton
                    type="button"
                    onClick={async () => {
                      try {
                        await updateLabourSchedule(schedule)
                        setScheduleSaved(true)
                        const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
                        const currentDay = days[new Date().getDay()]
                        const todayEntry = schedule.find(s => s.day === currentDay)
                        const isOff = !todayEntry || !todayEntry.isAvailable
                        import('../../../api/locationApi.js').then(({ updateLabourStatus }) => {
                          updateLabourStatus(isOff || !online ? 'offline' : 'available').catch(() => { })
                        })
                        showToast(isOff ? 'Schedule saved. You are OFFLINE for today.' : 'Time schedule saved successfully')
                        setTimeManagementOpen(false)
                      } catch (err) {
                        showToast(err?.message || 'Failed to save schedule')
                      }
                    }}
                    className="mt-5 w-full py-3.5 text-sm shadow-lg shadow-brand/25"
                  >
                    <CalendarClock className="mr-2 h-4 w-4" aria-hidden />
                    Save Schedule
                  </AppPrimaryButton>
                </motion.div>
              )}
            </AnimatePresence>
          </GlassPanel>
        </motion.section>

        {/* 4. Today's job */}
        <motion.section
          initial={reduce ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.06 }}
        >
          {todayJob ? (
            <motion.div
              role="button"
              tabIndex={0}
              onClick={() => setAssignmentDetailOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setAssignmentDetailOpen(true)
                }
              }}
              className="cursor-pointer overflow-hidden rounded-[1.5rem] border border-slate-200/90 bg-white shadow-[0_16px_40px_-24px_rgba(15,23,42,0.2)] transition hover:border-brand/30 hover:shadow-lg active:scale-[0.99]"
            >
              <div className="relative h-28 bg-linear-to-br from-slate-700 to-slate-900">
                <div
                  className="absolute inset-0 bg-[url('https://images.unsplash.com/photo-1504307651254-35680f356dfd?w=600&q=60')] bg-cover bg-center opacity-40"
                  aria-hidden
                />
                <motion.div className="absolute inset-0 bg-linear-to-t from-slate-950/90 to-transparent" aria-hidden />
                <span className="absolute left-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-800">
                  {todayAssignment.kind === 'active' ? 'On assignment' : 'Scheduled'}
                </span>
              </div>
              <div className="space-y-2 p-4">
                <h2 className="text-base font-extrabold text-slate-900 mb-2">Today's assignment</h2>
                <p className="flex items-start gap-2 text-sm font-extrabold text-slate-900">
                  <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
                  {todayJob.siteName || todayJob.title}
                </p>
                <p className="flex items-center gap-2 text-xs font-medium text-slate-600">
                  <HardHat className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                  {todayJob.role} · {todayJob.contractor}
                </p>
                <p className="flex items-center gap-2 text-xs text-slate-600">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                  {todayJob.location}
                </p>
                <p className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <Clock className="h-3.5 w-3.5 text-brand" aria-hidden />
                  {todayJob.shiftLabel}
                </p>
                {todayJob.rateLabel ? (
                  <p className="text-xs font-bold text-brand">{todayJob.rateLabel}</p>
                ) : null}
                <div className="flex gap-2 pt-1" onClick={(e) => e.stopPropagation()}>
                  <AppSecondaryButton
                    as="a"
                    href={`https://www.google.com/maps/search/?api=1&query=${todayJob.mapQuery}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 py-2.5 text-xs"
                  >
                    <Navigation className="h-3.5 w-3.5" aria-hidden />
                    Map
                  </AppSecondaryButton>
                  <AppSecondaryButton
                    type="button"
                    onClick={() => setAssignmentDetailOpen(true)}
                    className="flex-1 py-2.5 text-xs"
                  >
                    Details
                  </AppSecondaryButton>
                </div>
              </div>
            </motion.div>
          ) : (
            <GlassPanel className="border-dashed border-slate-300/90 p-5 text-center relative">
              <div className="absolute top-4 left-5">
                <h2 className="text-base font-extrabold text-slate-900">Today's assignment</h2>
              </div>
              <HardHat className="mx-auto mt-6 h-8 w-8 text-slate-300" aria-hidden />
              <p className="mt-2 text-sm font-bold text-slate-800">No assignment for today</p>
              <p className="mt-1 text-xs text-slate-500">Check new job alerts below or open My Jobs.</p>
              <AppPrimaryButton as={Link} to="/serviceprovider/jobs" className="mx-auto mt-4 w-full max-w-xs py-3 text-sm">
                Browse jobs
              </AppPrimaryButton>
            </GlassPanel>
          )}
        </motion.section>

        {/* 4. Quick actions */}
        <section aria-label="Quick actions" data-guide="quick-actions">
          <AppSectionHeader title="Quick actions" className="mb-2 px-0.5" />
          <div className="-mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto pb-1 scrollbar-none [&::-webkit-scrollbar]:hidden">
            {QUICK_ACTIONS.map((a) => (
              <Link
                key={a.label}
                to={a.to}
                className={`flex min-w-[5.5rem] shrink-0 snap-start flex-col items-center gap-2 rounded-2xl border border-slate-200/80 bg-linear-to-b ${a.bg} px-3 py-3.5 shadow-sm transition active:scale-[0.98] hover:shadow-md`}
              >
                <span className={`flex h-11 w-11 items-center justify-center rounded-xl bg-white shadow-sm ${a.iconTone}`}>
                  <a.icon className="h-5 w-5" aria-hidden />
                </span>
                <span className="text-center text-[10px] font-bold leading-tight text-slate-800">{a.label}</span>
              </Link>
            ))}
          </div>
        </section>

        {/* Subscription Banner (Below Quick Actions with Home Theme) */}
        <motion.section
          initial={reduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          aria-label="Subscription plans"
        >
          <Link
            to="/serviceprovider/subscription"
            className="group relative flex items-center justify-between overflow-hidden rounded-2xl border border-[#01C7D0]/30 bg-gradient-to-r from-[#012227] via-[#014852] to-[#015F6C] p-3.5 text-white shadow-lg shadow-[#012227]/25 transition hover:brightness-110 active:scale-[0.99]"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 backdrop-blur-md shadow-inner text-white">
                <Crown className="h-5 w-5 text-amber-300" aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-black tracking-tight text-white">Service Provider Subscription</p>
                  <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[8px] font-extrabold uppercase tracking-wide text-blue-100">
                    Plans
                  </span>
                </div>
                <p className="text-[11px] text-blue-100/90 font-medium line-clamp-1">
                  View plans, buy another plan & unlock jobs
                </p>
              </div>
            </div>
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition group-hover:translate-x-0.5 group-hover:bg-white/25">
              <ChevronRight className="h-3.5 w-3.5" />
            </div>
          </Link>
        </motion.section>

        {/* 5. Earnings breakdown */}
        <motion.section
          initial={reduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          aria-label="Earnings breakdown"
        >
          <AppSectionHeader title="Earnings breakdown" className="mb-2 px-0.5" />
          <GlassPanel className="border-slate-200/90 p-3">
            <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">All-time earned</p>
              <p className="font-mono text-sm font-black tabular-nums text-slate-900">
                {formatInrFromPaise(earnings.earnedPaise ?? 0)}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: 'Today', value: earnings.todayPaise },
                { label: 'This week', value: earnings.weekPaise },
                { label: 'Available', value: earnings.availablePaise ?? 0 },
              ].map((cell) => (
                <Link
                  key={cell.label}
                  to="/serviceprovider/earnings"
                  className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2 py-2 text-center transition hover:border-brand/30 hover:bg-brand/5"
                >
                  <p className="text-[9px] font-bold uppercase text-slate-500">{cell.label}</p>
                  <p className="mt-0.5 text-xs font-black tabular-nums text-slate-900">
                    {formatInrFromPaise(cell.value)}
                  </p>
                </Link>
              ))}
            </div>
          </GlassPanel>
        </motion.section>

        {/* 6. Job alerts (Flash Broadcasts) */}
        {liveOffers.length > 0 ? (
          <section aria-label="New job alerts">
            <AppSectionHeader title="New flash assignments" className="mb-2 px-0.5" />
            <ul className="space-y-3">
              {liveOffers.map((offer) => (
                <li key={offer.bookingId}>
                  <GlassPanel
                    className="relative overflow-hidden border-2 p-4 border-amber-300/80 bg-amber-50/50"
                  >
                    <motion.div
                      className="pointer-events-none absolute inset-0 rounded-[inherit] ring-2 ring-amber-400/50"
                      animate={reduce ? undefined : { opacity: [0.4, 0.9, 0.4] }}
                      transition={{ duration: 2, repeat: Infinity }}
                      aria-hidden
                    />
                    <div className="relative flex items-start gap-2.5">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-800 shadow-2xs">
                        <Flame className="h-5 w-5" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <p className="text-[10px] font-black uppercase tracking-wider text-amber-800">
                            {offer.type === 'SCHEDULED' ? 'Scheduled Job' : 'Instant Flash Job'}
                          </p>
                          <span className="text-sm font-black text-slate-900 font-mono">
                            ₹{Math.round(Number(offer.estimatedEarnings || offer.laborShare || 0)).toLocaleString('en-IN')} payout
                          </span>
                        </div>

                        {/* Service Name & Quantity */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-extrabold text-slate-900 leading-snug">
                            {offer.serviceName || (offer.services?.length ? offer.services.map(s => s.name).join(', ') : 'Requested Service')}
                          </p>
                          {(offer.quantity || (offer.services?.length && offer.services.reduce((acc, s) => acc + (s.quantity || 1), 0)) || 1) > 1 && (
                            <span className="rounded-md bg-blue-100 px-1.5 py-0.5 text-[10px] font-black text-blue-800 border border-blue-200">
                              Qty: {offer.quantity || offer.services.reduce((acc, s) => acc + (s.quantity || 1), 0)}
                            </span>
                          )}
                        </div>

                        {/* Service Timing */}
                        {(offer.formattedDuration || offer.totalDurationMins || offer.duration) && (
                          <div className="flex items-center gap-1 text-xs font-bold text-teal-800 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200 w-fit">
                            <Clock className="h-3 w-3 text-brand shrink-0" />
                            <span>
                              Service Timing: {offer.formattedDuration || (offer.totalDurationMins ? `${offer.totalDurationMins} mins` : `${offer.duration || 1} hr`)}
                            </span>
                          </div>
                        )}

                        {/* Schedule & Location */}
                        <div className="space-y-0.5 text-xs text-slate-600 pt-0.5">
                          {(offer.time || offer.date) && (
                            <p className="font-semibold text-slate-700">
                              ⏰ {offer.time ? `At ${offer.time}` : ''} {offer.date ? `(${String(offer.date).slice(0, 10)})` : ''}
                            </p>
                          )}
                          <p className="flex items-start gap-1 text-slate-500 truncate">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
                            <span className="truncate">{offer.customerLocation || offer.address?.locationText || 'Service location'}</span>
                          </p>
                        </div>

                        {/* Customer Instructions */}
                        {(offer.notes || offer.userInstructions) && (
                          <div className="mt-2 rounded-xl bg-amber-100/80 p-2.5 text-xs text-amber-900 border border-amber-200/80">
                            <p className="font-extrabold text-[10px] uppercase tracking-wider text-amber-800 flex items-center gap-1">
                              <FileText className="h-3.5 w-3.5 text-amber-700" /> Customer Instructions
                            </p>
                            <p className="mt-0.5 font-semibold text-amber-950 whitespace-pre-line break-words">
                              {offer.notes || offer.userInstructions}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="relative mt-3 flex gap-2">
                      <AppPrimaryButton
                        type="button"
                        onClick={() => handleAcceptOffer(offer.bookingId)}
                        className="flex-1 py-2.5 text-xs"
                      >
                        Accept job
                      </AppPrimaryButton>
                    </div>
                  </GlassPanel>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* 7. Upcoming schedule */}
        {upcomingSchedule.length > 0 ? (
          <section aria-label="Upcoming schedule">
            <AppSectionHeader title="Upcoming schedule" className="mb-2 px-0.5" />
            <ol className="relative space-y-0 border-l-2 border-slate-200/90 pl-4 ml-1.5">
              {upcomingSchedule.map((row, i) => (
                <li key={`${row.id}-${i}`} className="relative pb-4 last:pb-0">
                  <span
                    className={`absolute -left-[1.3rem] top-1 flex h-3 w-3 rounded-full ring-4 ring-white ${row.tone === 'brand' ? 'bg-brand' : row.tone === 'amber' ? 'bg-amber-500' : 'bg-slate-300'
                      }`}
                    aria-hidden
                  />
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{row.when}</p>
                  <p className="mt-0.5 text-sm font-extrabold text-slate-900">{row.siteName || row.title}</p>
                  <p className="text-xs text-slate-600">
                    {row.role} · {row.shiftLabel}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {/* 8. Site details */}
        {todayJob ? (
          <section aria-label="Site details">
            <AppSectionHeader title="Current site" className="mb-2 px-0.5" />
            <GlassPanel className="border-slate-200/90 p-4">
              <p className="text-sm font-extrabold text-slate-900">{todayJob.siteName || todayJob.title}</p>
              <p className="mt-1 text-xs text-slate-600">{todayJob.location}</p>
              <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3">
                <p className="text-[10px] font-bold uppercase text-slate-400">Supervisor</p>
                <p className="mt-0.5 text-sm font-bold text-slate-900">{todayJob.supervisor || '—'}</p>
                {todayJob.supervisorPhone ? (
                  <a
                    href={`tel:${todayJob.supervisorPhone}`}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-brand"
                  >
                    <Phone className="h-3 w-3" aria-hidden />
                    {todayJob.supervisorPhone}
                  </a>
                ) : null}
              </div>
              <p className="mt-3 text-[10px] font-bold uppercase text-slate-400">Facilities on site</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {(todayJob.facilities || []).map((f) => (
                  <li
                    key={f}
                    className="inline-flex items-center gap-1 rounded-full border border-blue-200/80 bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-blue-900"
                  >
                    <Check className="h-3 w-3" aria-hidden />
                    {f}
                  </li>
                ))}
              </ul>
              <AppSecondaryButton
                as="a"
                href={`https://www.google.com/maps/search/?api=1&query=${todayJob.mapQuery}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 w-full py-3 text-sm"
              >
                <MapPin className="h-4 w-4" aria-hidden />
                Open map
              </AppSecondaryButton>
            </GlassPanel>
          </section>
        ) : null}

        {/* 9. Skills & KYC */}
        <section aria-label="Skills and verification">
          <AppSectionHeader title="Skills & verification" className="mb-2 px-0.5" />
          <GlassPanel className="border-slate-200/90 p-4">
            <ul className="space-y-2">
              <li className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                {kycOk ? (
                  <CheckCircle2 className="h-4 w-4 text-blue-600" aria-hidden />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden />
                )}
                {kycOk ? 'Aadhaar verified' : 'Aadhaar verification pending'}
              </li>
            </ul>
            <div className="mt-3 flex flex-wrap gap-2">
              {Array.isArray(categories) && categories.length > 0 ? (
                categories.map((c) => (
                  <span
                    key={typeof c === 'object' && c?._id ? c._id : String(c)}
                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 shadow-sm"
                  >
                    <Wrench className="h-3 w-3 text-brand" aria-hidden />
                    {typeof c === 'object' && c?.name ? c.name : 'Skill'}
                  </span>
                ))
              ) : (
                <span className="text-xs text-slate-500">Add your work types for better job matching.</span>
              )}
            </div>
            <Link
              to="/serviceprovider/work-categories"
              className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-brand underline-offset-4 hover:underline"
            >
              Update skills
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </GlassPanel>
        </section>




        {/* 11. Support & emergency */}
        <section aria-label="Support and emergency">
          <AppSectionHeader title="Support & emergency" className="mb-2 px-0.5" />
          <div className="grid gap-2 sm:grid-cols-3">
            <a
              href={`tel:${supportContact.supportPhone}`}
              className="flex flex-col items-center gap-2 rounded-2xl border border-sky-200/80 bg-sky-50 px-3 py-4 text-center transition hover:bg-sky-100/80 active:scale-[0.98]"
            >
              <Phone className="h-6 w-6 text-sky-700" aria-hidden />
              <span className="text-xs font-extrabold text-sky-950">Call support</span>
            </a>
            <a
              href={`tel:${supportContact.emergencyPhone}`}
              className="flex flex-col items-center gap-2 rounded-2xl border border-rose-300/80 bg-rose-50 px-3 py-4 text-center transition hover:bg-rose-100/80 active:scale-[0.98]"
            >
              <AlertTriangle className="h-6 w-6 text-rose-700" aria-hidden />
              <span className="text-xs font-extrabold text-rose-950">Emergency</span>
            </a>
            <a
              href={whatsAppSupportUrl(supportContact.whatsappNumber)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-col items-center gap-2 rounded-2xl border border-blue-300/80 bg-blue-50 px-3 py-4 text-center transition hover:bg-blue-100/80 active:scale-[0.98]"
            >
              <MessageCircle className="h-6 w-6 text-blue-700" aria-hidden />
              <span className="text-xs font-extrabold text-slate-950">WhatsApp</span>
            </a>
          </div>
          <AppSecondaryButton as={Link} to="/serviceprovider/support" className="mt-3 w-full py-3">
            <Headphones className="h-4 w-4 text-brand" aria-hidden />
            Open support centre
          </AppSecondaryButton>
        </section>

        {/* 12. Safety / training carousel */}
        <section aria-label="Safety tips">
          <AppSectionHeader title="Safety & training" className="mb-2 px-0.5" />
          <AnimatePresence mode="wait">
            <motion.div
              key={safetyBanner.id}
              initial={reduce ? false : { opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduce ? undefined : { opacity: 0, x: -12 }}
              transition={{ duration: 0.35 }}
              className={`overflow-hidden rounded-[1.35rem] bg-linear-to-br ${safetyBanner.tone} p-4 text-white shadow-lg`}
            >
              <div className="flex gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-sm">
                  <SafetyBannerIcon icon={safetyBanner.icon} />
                </span>
                <div>
                  <p className="text-sm font-extrabold">{safetyBanner.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-white/90">{safetyBanner.subtitle}</p>
                </div>
              </div>
              <motion.div className="mt-3 flex justify-center gap-1.5">
                {SAFETY_BANNERS.map((b, i) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSafetyIdx(i)}
                    className={`h-1.5 rounded-full transition-all ${i === safetyIdx ? 'w-5 bg-white' : 'w-1.5 bg-white/40'
                      }`}
                    aria-label={`Show tip: ${b.title}`}
                  />
                ))}
              </motion.div>
            </motion.div>
          </AnimatePresence>
        </section>


      </div>

      <AppUserLocationModal
        open={workAreaModalOpen}
        onClose={() => {
          setWorkAreaModalOpen(false)
        }}
        onSaved={handleWorkAreaSaved}
        title="Work area"
        subtitle="Enter manually or fetch GPS"
        saveLabel="Save work area"
        requireLocation
      />



      <LabourAssignmentDetailModal
        open={assignmentDetailOpen}
        onClose={() => setAssignmentDetailOpen(false)}
        job={todayJob}
        rawJob={todayAssignment.raw}
        assignmentKind={todayAssignment.kind}
        onRefresh={loadBookings}
      />

      <VendorJoiningConfirmedModal
        isOpen={showConfirmedModal}
        onClose={() => {
          const vendorId = user?._id || user?.id || trialData?.trial?.vendorId
          if (vendorId) {
            localStorage.setItem(`a2z_vendor_confirmed_seen_${vendorId}`, 'true')
          }
          vendorTrialApi.markJoiningSeen().catch(() => { })
          setShowConfirmedModal(false)
        }}
        user={user}
        trialData={trialData}
        onViewTrialDetails={() => navigate('/serviceprovider/trial-status')}
      />

      <ProviderAppGuide
        open={guideOpen}
        onClose={closeGuide}
        userName={user?.fullName}
        minBalance={walletEligibility?.minimumWalletBalance ?? null}
      />

      <ServiceProviderIdCardModal
        isOpen={showIdCardModal}
        onClose={() => setShowIdCardModal(false)}
        user={user}
      />

      {/* "Need to Recharge First" Modal */}
      <AnimatePresence>
        {lowWalletModalData?.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              className="relative w-full max-w-md overflow-hidden rounded-3xl border border-amber-200 bg-white p-6 shadow-2xl"
            >
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 shadow-inner">
                <Wallet className="h-7 w-7 text-amber-600" />
              </div>

              <div className="mt-4 text-center">
                <span className="inline-block rounded-full bg-amber-100 px-3 py-1 text-[11px] font-black uppercase tracking-wider text-amber-800">
                  Action Required
                </span>
                <h3 className="mt-2 text-xl font-black tracking-tight text-slate-900">
                  Need to Recharge First
                </h3>
                <p className="mt-2 text-xs text-slate-600 leading-relaxed">
                  Your wallet balance is insufficient to accept this job. Please recharge your wallet with at least{' '}
                  <strong className="text-amber-950 font-black">₹{lowWalletModalData.shortageAmount}</strong> to accept new job requests.
                </p>
              </div>

              {/* Balance Breakdown Grid */}
              <div className="mt-4 grid grid-cols-2 gap-2 rounded-2xl border border-slate-100 bg-slate-50 p-3 text-xs">
                <div>
                  <span className="text-slate-400">Current Balance:</span>
                  <p className="font-mono font-bold text-slate-800">
                    ₹{Number(lowWalletModalData.walletBalance || 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Minimum Required:</span>
                  <p className="font-mono font-bold text-slate-800">
                    ₹{Number(lowWalletModalData.requiredBalance || 300).toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="col-span-2 pt-2 border-t border-slate-200 flex items-center justify-between">
                  <span className="font-bold text-amber-900">Shortage to Recharge:</span>
                  <span className="font-black text-amber-950 text-base font-mono">
                    ₹{Number(lowWalletModalData.shortageAmount || 300).toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const shortage = lowWalletModalData.shortageAmount
                    setLowWalletModalData(null)
                    setQrRechargeAmount(Math.max(300, shortage || 300))
                    setQrModalOpen(true)
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 py-3 text-sm font-black text-slate-950 shadow-md shadow-amber-500/25 transition hover:bg-amber-400 active:scale-98 cursor-pointer"
                >
                  <Wallet className="h-4 w-4" />
                  Recharge Wallet Now (₹{lowWalletModalData.shortageAmount})
                </button>

                <button
                  type="button"
                  onClick={() => setLowWalletModalData(null)}
                  className="flex w-full items-center justify-center rounded-xl border border-slate-200 bg-slate-100 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-200 transition active:scale-98 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <ProviderQRPaymentModal
        isOpen={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        onSuccess={() => {
          loadEligibility()
          loadBookings()
          showToast('Recharge submitted! Awaiting administrator verification.')
        }}
        purpose="WALLET_TOPUP"
        defaultAmount={qrRechargeAmount}
      />
    </motion.div>
  )
}
