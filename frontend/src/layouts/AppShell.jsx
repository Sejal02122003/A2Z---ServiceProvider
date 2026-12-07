import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Bell, ChevronDown, LogOut, MapPin, Menu, Sparkles, X } from 'lucide-react'
import { useAuth } from '../hooks/useAuth.js'
import {
  getAppNavigation,
  getAppShellTitle,
} from '../config/appNavigation.js'
import { KYC_STATUS, ROLE_LABELS, USER_ROLES } from '../constants/userRoles.js'
import { AppAmbientBackground } from '../components/app/AppAmbientBackground.jsx'
import { AppPageTransition } from '../components/app/AppPageTransition.jsx'
import { appSpring } from '../components/app/appMotion.js'
import { GlassPanel } from '../components/ui/GlassPanel.jsx'
import { AppBottomNav } from '../components/app-ui/navigation/AppBottomNav.jsx'
import { AppBadge } from '../components/app-ui/data-display/AppBadge.jsx'
import { adminInitials } from '../lib/formatAdminLastLogin.js'
import { readAppUserLocation } from '../lib/appUserLocationStorage.js'
import { AppUserLocationModal } from '../components/app/AppUserLocationModal.jsx'
import { LocationLaunchPrompt } from '../components/app/LocationLaunchPrompt.jsx'
import { SelectAddressSheet } from '../components/app/address/SelectAddressSheet.jsx'
import { BOOT_ROUTES } from '../constants/bootFlow.js'
import { APP_HOME_LOCATION, APP_HOME_PATH, hasBookingFlowQuery } from '../lib/bookingFlowNavigation.js'
import { notificationApi } from '../api/notificationApi.js'
import { useSocket } from '../context/SocketContext.jsx'
import { FloatingCartBar } from '../components/app/booking/FloatingCartBar.jsx'
import { useBookingCart } from '../context/BookingCartContext.jsx'
import { showDesktopNotification, registerFCMToken, canAutoSyncPushToken } from '../services/pushNotificationService.js'
import { PushNotificationPrompt } from '../components/app/PushNotificationPrompt.jsx'

export function AppShell() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const { logout, user, isGuest } = useAuth()
  const { cartCount } = useBookingCart()
  const socket = useSocket()
  const [unreadNotifications, setUnreadNotifications] = useState(0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [locationModalOpen, setLocationModalOpen] = useState(false)
  const [appLocation, setAppLocation] = useState(() => readAppUserLocation())
  const [isScrolled, setIsScrolled] = useState(false)
  const headerRef = useRef(null)
  const reduce = useReducedMotion()

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 15)
    }
    handleScroll()
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  useEffect(() => {
    if (!user || isGuest) return
    let cancelled = false
    notificationApi.getUnreadCount()
      .then((res) => {
        if (!cancelled && res?.data?.unreadCount !== undefined) {
          setUnreadNotifications(res.data.unreadCount)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [user, isGuest, pathname])

  useEffect(() => {
    if (!socket) return
    const onNew = (payload) => {
      setUnreadNotifications((c) => c + 1)
      if ('Notification' in window && Notification.permission === 'granted') {
        const title = payload?.title || 'A2Z Service Hub'
        const body = payload?.body || (payload?.partnerName ? `${payload.partnerName} accepted your booking!` : 'You have a new update')
        const link = payload?.metadata?.link || (payload?.bookingId ? `/user/tracking/${payload.bookingId}` : '/')
        showDesktopNotification({ title, body, link, tag: payload?._id || 'a2z-socket-alert' })
      }
    }
    socket.on('NEW_IN_APP_NOTIFICATION', onNew)
    socket.on('BOOKING_ACCEPTED', onNew)
    return () => {
      socket.off('NEW_IN_APP_NOTIFICATION', onNew)
      socket.off('BOOKING_ACCEPTED', onNew)
    }
  }, [socket])

  useEffect(() => {
    if (!user || isGuest) return
    if (canAutoSyncPushToken()) {
      registerFCMToken(false).catch(() => {})
    }
  }, [user?._id, isGuest])

  const isServiceProviderPortal = pathname.startsWith('/serviceprovider')
  const activePortalRole = isServiceProviderPortal ? USER_ROLES.LABOUR : USER_ROLES.CUSTOMER
  const { headerTagline, bottomNav, drawerNav } = useMemo(
    () => getAppNavigation(activePortalRole),
    [activePortalRole]
  )

  const kitReceived = Boolean(
    user?.welcomeKit?.isReceived ||
    user?.welcomeKit?.status === 'DELIVERED' ||
    (user?.welcomeKit?.uniformIssued && user?.welcomeKit?.idCardIssued && user?.welcomeKit?.bagIssued)
  )
  const labourCategories = user?.labourProfile?.categoryIds
  const hasCategories = Array.isArray(labourCategories) && labourCategories.length > 0
  const isLabourOnboardingIncomplete = isServiceProviderPortal && (!kitReceived || !hasCategories)
  const isFromOnboardingSupport = isServiceProviderPortal && pathname.includes('/support') && (search.includes('from=onboarding') || isLabourOnboardingIncomplete)

  const isIndividualAppHome = !isServiceProviderPortal && (pathname === '/user' || pathname === '/app')
  const isLabourAppHome = isServiceProviderPortal && (pathname === '/serviceprovider' || pathname === '/app')
  const isNotifications = pathname.endsWith('/notifications')
  const isLabourNotifications = isServiceProviderPortal && pathname.endsWith('/notifications')
  const isLabourJobs = isServiceProviderPortal && pathname.endsWith('/jobs')
  const isLabourEarnings = isServiceProviderPortal && pathname.endsWith('/earnings')
  const isLabourKyc = isServiceProviderPortal && pathname.endsWith('/kyc')
  const hideShellHeader = (pathname !== '/user' && pathname !== '/serviceprovider' && pathname !== '/app') || isLabourAppHome
  const title = getAppShellTitle(pathname)
  const drawerInitials = adminInitials(user)
  const profileImageUrl = user?.profileImageUrl?.trim()

  useEffect(() => {
    queueMicrotask(() => setDrawerOpen(false))
  }, [pathname])

  useEffect(() => {
    if (pathname === APP_HOME_PATH && hasBookingFlowQuery(search)) {
      navigate(APP_HOME_LOCATION, { replace: true })
    }
  }, [navigate, pathname, search])

  useEffect(() => {
    queueMicrotask(() => setLocationModalOpen(false))
  }, [pathname])

  useEffect(() => {
    const onOpenDrawer = () => {
      queueMicrotask(() => setDrawerOpen(true))
    }
    window.addEventListener('lc-open-app-drawer', onOpenDrawer)
    return () => window.removeEventListener('lc-open-app-drawer', onOpenDrawer)
  }, [])

  useEffect(() => {
    if (!drawerOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [drawerOpen])

  useEffect(() => {
    const onLoc = () => {
      queueMicrotask(() => {
        setAppLocation(readAppUserLocation())
      })
    }
    window.addEventListener('lc-app-user-location-changed', onLoc)
    return () => window.removeEventListener('lc-app-user-location-changed', onLoc)
  }, [])

  useEffect(() => {
    if (!isIndividualAppHome) return
    queueMicrotask(() => {
      setAppLocation(readAppUserLocation())
    })
  }, [isIndividualAppHome, pathname])

  const updateIndividualHomeChrome = useCallback(() => {
    if (!isIndividualAppHome) return
    const header = headerRef.current
    if (header) {
      const h = Math.ceil(header.getBoundingClientRect().height)
      document.documentElement.style.setProperty('--individual-home-sticky-top', `${h}px`)
    }
  }, [isIndividualAppHome])

  useLayoutEffect(() => {
    if (!isIndividualAppHome) {
      document.documentElement.style.removeProperty('--individual-home-sticky-top')
      return undefined
    }
    const id = requestAnimationFrame(() => {
      updateIndividualHomeChrome()
    })
    return () => {
      cancelAnimationFrame(id)
      document.documentElement.style.removeProperty('--individual-home-sticky-top')
    }
  }, [isIndividualAppHome, pathname, updateIndividualHomeChrome])

  useEffect(() => {
    if (!isIndividualAppHome) return undefined

    let raf = 0
    const schedule = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        updateIndividualHomeChrome()
      })
    }

    schedule()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)

    const onLayout = () => schedule()
    window.addEventListener('lc-individual-home-layout', onLayout)

    let ro
    const node = headerRef.current
    if (node && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(schedule)
      ro.observe(node)
    }

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('lc-individual-home-layout', onLayout)
      ro?.disconnect()
    }
  }, [isIndividualAppHome, updateIndividualHomeChrome])

  const headerBadge = useMemo(() => {
    const role = user?.role
    if (role === USER_ROLES.LABOUR && user?.labourProfile?.kycStatus) {
      const k = user.labourProfile.kycStatus
      if (k === KYC_STATUS.PENDING) {
        return user.labourProfile.kycSubmittedAt
          ? { label: 'KYC with admin', variant: 'amber' }
          : { label: 'KYC not submitted', variant: 'amber' }
      }
      if (k === KYC_STATUS.FAILED) return { label: 'KYC needs attention', variant: 'rose' }
      if (k === KYC_STATUS.VERIFIED) return { label: 'KYC verified', variant: 'emerald' }
    }
    return null
  }, [user])

  const { individualLocationTitle, individualLocationSubtitle } = useMemo(() => {
    if (!isIndividualAppHome) {
      return { individualLocationTitle: '', individualLocationSubtitle: '' }
    }
    const addr = appLocation?.address?.trim()
    const la = appLocation?.lat
    const ln = appLocation?.lng
    if (addr) {
      return {
        individualLocationTitle: addr,
        individualLocationSubtitle:
          la != null && ln != null ? `GPS ${la.toFixed(5)}, ${ln.toFixed(5)}` : 'Current work area',
      }
    }
    if (la != null && ln != null) {
      return {
        individualLocationTitle: 'Current location',
        individualLocationSubtitle: `${la.toFixed(5)}, ${ln.toFixed(5)}`,
      }
    }
    
    if (user?.currentLocation?.trim()) {
      return {
        individualLocationTitle: user.currentLocation.trim(),
        individualLocationSubtitle: 'Profile location',
      }
    }
    
    if (user?.permanentAddress?.trim()) {
      return {
        individualLocationTitle: user.permanentAddress.trim(),
        individualLocationSubtitle: 'Profile address',
      }
    }

    return {
      individualLocationTitle: 'Your location',
      individualLocationSubtitle: 'Tap to set address or use GPS',
    }
  }, [appLocation, isIndividualAppHome, user?.currentLocation, user?.permanentAddress])

  return (
    <div className="relative min-h-dvh w-full overflow-x-hidden print:overflow-visible text-slate-900">
      <AppAmbientBackground />

      <AnimatePresence>
        {drawerOpen ? (
          <>
            <motion.button
              key="drawer-overlay"
              type="button"
              className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-md"
              aria-label="Close menu"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22 }}
              onClick={() => setDrawerOpen(false)}
            />
            <motion.aside
              key="drawer-panel"
              className="fixed inset-y-0 left-0 z-50 flex w-[min(88vw,19.5rem)] flex-col border-r border-slate-200/80 bg-white shadow-[8px_0_40px_-12px_rgba(15,23,42,0.14)]"
              initial={{ x: '-105%' }}
              animate={{ x: 0 }}
              exit={{ x: '-105%' }}
              transition={reduce ? { duration: 0.2 } : appSpring}
              aria-hidden={!drawerOpen}
            >
              <div className="relative border-b border-slate-200/70 bg-linear-to-b from-slate-50/90 to-white px-4 pb-6 pt-5">
                <div className="pointer-events-none absolute inset-x-4 bottom-0 h-px bg-linear-to-r from-brand/30 via-slate-200/50 to-transparent" aria-hidden />

                <div className="relative flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-linear-to-br from-brand-bright to-brand text-sm font-black text-white shadow-md ring-2 ring-white">
                      {drawerInitials}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-base font-extrabold text-slate-900">
                        {user?.fullName || 'Menu'}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        {ROLE_LABELS[user?.role] || 'Account'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/90 bg-white text-slate-500 shadow-sm transition hover:border-brand/30 hover:bg-slate-50 hover:text-slate-900"
                    aria-label="Close menu"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {headerBadge ? (
                  <div className="relative mt-3">
                    <AppBadge variant={headerBadge.variant}>{headerBadge.label}</AppBadge>
                  </div>
                ) : null}
              </div>
              <nav
                className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-4 scrollbar-thin [scrollbar-color:rgba(148,163,184,0.45)_transparent]"
                aria-label="Main"
              >
                {drawerNav.map(({ id, to, end, neverActive, label, icon: Icon }) => (
                  <NavLink
                    key={`${id}-${to}`}
                    to={to}
                    end={Boolean(end)}
                    onClick={() => setDrawerOpen(false)}
                    className={({ isActive: navActive }) => {
                      const isActive = navActive && !neverActive
                      return `group relative flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold transition duration-200 ${isActive
                        ? 'bg-linear-to-r from-brand/10 to-white text-slate-900 shadow-[inset_0_0_0_1px_rgba(0,43,92,0.12)] before:absolute before:left-0 before:top-1/2 before:z-10 before:h-9 before:w-1 before:-translate-y-1/2 before:rounded-r-full before:bg-brand before:shadow-[2px_0_10px_-2px_rgba(0,43,92,0.45)]'
                        : 'text-slate-700 hover:bg-slate-50'
                      }`
                    }}
                  >
                    {({ isActive: navActive }) => {
                      const isActive = navActive && !neverActive
                      return (
                      <>
                        <span
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-sm ring-1 transition ${isActive
                            ? 'bg-white text-brand ring-brand/25'
                            : 'bg-white text-slate-500 ring-slate-200/80 group-hover:text-brand group-hover:ring-brand/15'
                            }`}
                        >
                          <Icon className="h-[18px] w-[18px]" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1 leading-snug">{label}</span>
                      </>
                      )
                    }}
                  </NavLink>
                ))}
              </nav>
              <div className="border-t border-slate-200/70 bg-linear-to-t from-slate-50/50 to-white p-3">
                {isGuest ? (
                  <Link
                    to={isServiceProviderPortal ? '/labours/auth' : '/users/auth'}
                    onClick={() => setDrawerOpen(false)}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-brand/30 bg-brand/5 py-3 text-sm font-semibold text-brand shadow-sm transition hover:bg-brand/10"
                  >
                    <LogOut className="h-4 w-4 rotate-180" aria-hidden />
                    Login / Register
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      logout()
                      navigate(isServiceProviderPortal ? '/labours/auth' : '/users/auth', { replace: true })
                    }}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200/90 bg-rose-50 py-3 text-sm font-semibold text-rose-800 shadow-sm transition hover:bg-rose-50/90 cursor-pointer"
                  >
                    <LogOut className="h-4 w-4" aria-hidden />
                    Sign out
                  </button>
                )}
              </div>
            </motion.aside>
          </>
        ) : null}
      </AnimatePresence>

      <div className="relative z-10 mx-auto flex min-h-dvh w-full max-w-lg flex-col">
        {isIndividualAppHome ? (
          <div
            className="pointer-events-none absolute left-1/2 top-0 z-0 h-[12.5rem] w-full max-w-lg -translate-x-1/2 bg-gradient-to-b from-[#012227] via-[#015F6C] to-brand"
            aria-hidden
          />
        ) : (isLabourAppHome || isLabourNotifications) ? (
          <div
            className="pointer-events-none absolute left-1/2 top-0 z-0 h-[min(52vh,26rem)] w-full max-w-lg -translate-x-1/2 rounded-b-[2rem] bg-gradient-to-b from-[#012227] via-[#015F6C] to-brand"
            aria-hidden
          />
        ) : null}

        {!hideShellHeader ? (
          <header
            ref={headerRef}
            className={`sticky top-0 z-40 hide-on-print transition-colors duration-200 ${
              isIndividualAppHome
                ? isScrolled
                  ? 'bg-[#012227]/95 backdrop-blur-md px-3 min-[380px]:px-4 pb-2.5 pt-[max(0.625rem,env(safe-area-inset-top,0px))] shadow-md border-b border-white/10'
                  : 'bg-transparent px-3 min-[380px]:px-4 pb-1 pt-[max(0.75rem,env(safe-area-inset-top,0px))]'
                : 'px-3 pt-[max(0.75rem,env(safe-area-inset-top,0px))] bg-white/95 backdrop-blur-md shadow-xs'
            }`}
          >
            {isIndividualAppHome ? (
              <div className="flex items-center gap-1.5 min-[360px]:gap-2 text-white">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className="flex h-9 w-9 min-[360px]:h-10 min-[360px]:w-10 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition active:scale-95 hover:bg-white/25"
                  aria-label="Open menu"
                >
                  <Menu className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLocationModalOpen(true)}
                  className="flex min-w-0 flex-1 items-start gap-2 rounded-xl py-0.5 text-left outline-none transition hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/40"
                  aria-haspopup="dialog"
                  aria-expanded={locationModalOpen}
                  aria-label="Open location settings"
                >
                  <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-white" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold text-white/80">Your location</p>
                    <div className="flex items-center gap-0.5">
                      <span className="truncate text-[13px] min-[360px]:text-sm font-extrabold tracking-tight sm:text-[0.95rem]">
                        {individualLocationTitle}
                      </span>
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-white/80" aria-hidden />
                    </div>
                    <p className="sr-only">{individualLocationSubtitle}</p>
                  </div>
                </button>
                <Link
                  to={isServiceProviderPortal ? '/serviceprovider/notifications' : '/user/notifications'}
                  className="relative flex h-9 w-9 min-[360px]:h-10 min-[360px]:w-10 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition active:scale-95 hover:bg-white/25"
                  aria-label="Notifications"
                >
                  <Bell className="h-5 w-5" aria-hidden />
                  {unreadNotifications > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-black text-white shadow-sm ring-2 ring-brand">
                      {unreadNotifications > 9 ? '9+' : unreadNotifications}
                    </span>
                  )}
                </Link>
                <Link
                  to={isServiceProviderPortal ? '/serviceprovider/profile' : '/user/profile'}
                  className="flex h-9 w-9 min-[360px]:h-10 min-[360px]:w-10 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition active:scale-95 hover:bg-white/25 overflow-hidden"
                  aria-label="Open profile"
                >
                  {profileImageUrl ? (
                    <img
                      src={profileImageUrl}
                      alt=""
                      className="h-full w-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span className="text-[11px] font-black">
                      {drawerInitials}
                    </span>
                  )}
                </Link>
              </div>
            ) : (
              <GlassPanel className="flex items-center gap-2 min-[360px]:gap-3 px-2.5 min-[360px]:px-3 py-2.5 ">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  className="flex h-10 w-10 min-[360px]:h-11 min-[360px]:w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200/70 bg-white/90 text-slate-700 shadow-sm transition hover:border-brand/30 hover:text-slate-900 active:scale-95"
                  aria-label="Open menu"
                >
                  <Menu className="h-5 w-5" />
                </button>
                <div className="min-w-0 flex-1">
                  <h1 className="truncate text-base min-[360px]:text-lg font-extrabold tracking-tight text-slate-900">{title}</h1>
                  <p className="truncate text-xs font-medium leading-snug text-slate-500">{headerTagline}</p>
                </div>
                <motion.div
                  className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-inner ring-1 sm:flex bg-linear-to-br from-brand/15 to-brand-muted/60 text-brand ring-brand/15"
                  aria-hidden
                >
                  <Sparkles className="h-5 w-5" />
                </motion.div>
              </GlassPanel>
            )}
          </header>
        ) : null}

        <main
          className={`relative z-10 flex-1 ${
            pathname.includes('/partner-onboarding') ||
            pathname.includes('/onboarding') ||
            isFromOnboardingSupport ||
            pathname.includes('/sub-category')
              ? `p-0 ${cartCount > 0 ? 'pb-36' : isFromOnboardingSupport ? 'pb-8' : 'pb-28'}`
              : `px-4 ${cartCount > 0 ? 'pb-48' : 'pb-32'} ${hideShellHeader
                  ? /\/(profile|bookings|my-bookings)\/?$/.test(pathname)
                    // these pages render AppStackScreenHeader, which already adds the safe-area inset
                    ? 'pt-0'
                    : 'pt-[max(0.5rem,env(safe-area-inset-top,0px))]'
                  : isIndividualAppHome
                    ? 'pt-0'
                    : 'pt-4'
                }`
          }`}
        >
          <AppPageTransition />
        </main>
      </div>

      {!pathname.includes('/partner-onboarding') &&
      !pathname.includes('/onboarding') &&
      !isFromOnboardingSupport &&
      !isLabourOnboardingIncomplete &&
      !pathname.includes('/booking/flow') &&
      !pathname.includes('/active-job') &&
      !pathname.includes('/sub-category') &&
      !pathname.includes('/cart') &&
      !pathname.includes('/booking/cart') &&
      !(pathname.includes('/packages/') && !pathname.endsWith('/packages')) ? (
        <AppBottomNav items={bottomNav} />
      ) : null}

      {/* Floating cart bar shown across all user app pages when items exist in cart */}
      <FloatingCartBar />

      {isIndividualAppHome ? (
        <SelectAddressSheet
          open={locationModalOpen}
          onClose={() => setLocationModalOpen(false)}
          onSelectAddress={() => setAppLocation(readAppUserLocation())}
        />
      ) : null}

      {/* Asks for location every time the user app is opened (once per launch) */}
      {isIndividualAppHome ? (
        <LocationLaunchPrompt
          onChooseManually={() => setLocationModalOpen(true)}
          onLocated={() => setAppLocation(readAppUserLocation())}
        />
      ) : null}

      {/* Floating prompt asking user to enable push notifications if default */}
      <PushNotificationPrompt />
    </div>
  )
}
