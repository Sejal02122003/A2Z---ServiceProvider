import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Zap, CalendarClock, Shield, ChevronRight } from 'lucide-react'
import LottieExport from 'lottie-react'
const Lottie = LottieExport.default || LottieExport

const TypewriterText = ({ text, className }) => {
  const [displayedText, setDisplayedText] = useState('');

  useEffect(() => {
    let i = 0;
    setDisplayedText(''); // Reset on mount
    const interval = setInterval(() => {
      if (i <= text.length) {
        setDisplayedText(text.slice(0, i));
        i++;
      } else {
        // Pause for 2 seconds (20 ticks) at the end, then loop
        if (i > text.length + 20) {
          i = 0;
        } else {
          i++;
        }
      }
    }, 100); // 100ms per tick
    return () => clearInterval(interval);
  }, [text]);

  return <span className={className}>{displayedText || '\u00A0'}</span>;
};
import instantAnimation from '../../../assets/lotties/booking (1).json'
import scheduleAnimation from '../../../assets/lotties/schedule.json'
import { fetchLabourCategoriesGrouped } from '../../../api/labourCategoriesApi.js'
import { readAppUserLocation } from '../../../lib/appUserLocationStorage.js'
import { IndividualHomeCategoryRail } from '../../../components/app/individual/IndividualHomeCategoryRail.jsx'
import { IndividualHomeHeroCarousel } from '../../../components/app/individual/IndividualHomeHeroCarousel.jsx'
import { IndividualHomeExploreBanner } from '../../../components/app/individual/IndividualHomeExploreBanner.jsx'
import { IndividualHomeRecentlyBooked } from '../../../components/app/individual/IndividualHomeRecentlyBooked.jsx'
import { IndividualHomeWorkerCarousel } from '../../../components/app/individual/IndividualHomeWorkerCarousel.jsx'
import { IndividualHomeServiceSections } from '../../../components/app/individual/IndividualHomeServiceSections.jsx'
import { IndividualHomeServiceOffers } from '../../../components/app/individual/IndividualHomeServiceOffers.jsx'
import { IndividualHomePackagesSection } from '../../../components/app/individual/IndividualHomePackagesSection.jsx'
import { BookingModeSheet } from '../../../components/app/booking/BookingModeSheet.jsx'
import { BookingTypeSheet } from '../../../components/app/booking/BookingTypeSheet.jsx'
import { writeBookingDraft, readBookingDraft } from '../../../lib/individualBookingDraft.js'
import { fetchDiscoverLabour, fetchDiscoverLabours } from '../../../api/discoverLaboursApi.js'
import { bookingsApi } from '../../../api/bookingsApi.js'
import { fetchActiveBanners } from '../../../api/bannersApi.js'
import { ApiError, apiRequest } from '../../../api/http.js'
import { LabourPublicDetailSheet } from '../labour/LabourPublicDetailSheet.jsx'
import { enrichDiscoverLabourUi, DEMO_LABOUR_ROWS } from '../../../lib/discoverLabourDummyUi.js'
import { displayBookingsList, loadIndividualBookings } from '../../../lib/individualBookings.js'
import { buildBookingFlowPath } from '../../../lib/bookingFlowNavigation.js'
import { useAuth } from '../../../hooks/useAuth.js'
import { CustomerNotificationBanner } from '../../../components/app/CustomerNotificationBanner.jsx'
import { FirstUserOffersModal } from '../../../components/app/FirstUserOffersModal.jsx'
import { extractOfferedServices } from '../../../lib/serviceOfferUtils.js'
import {
  hasSeenFirstUserPopupInSession,
  markFirstUserPopupSeenInSession,
} from '../../../lib/firstUserOfferStorage.js'
import { USER_ROLES } from '../../../constants/userRoles.js'
import heroImg from '../../../assets/hero.png'

function formatBookingDay(serviceDate) {
  if (!serviceDate) return 'Soon'
  const d = new Date(serviceDate)
  if (Number.isNaN(d.getTime())) return 'Soon'

  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const diffDays = Math.round((target.getTime() - today.getTime()) / (24 * 60 * 60 * 1000))

  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Tomorrow'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Home dashboard for homeowner / individual — premium image-first discovery.
 */
export function IndividualHomeScreen({ user }) {
  const navigate = useNavigate()

  const [tradeGroups, setTradeGroups] = useState([])
  const [specialOfferMeta, setSpecialOfferMeta] = useState(null)
  const [offerPopupConfig, setOfferPopupConfig] = useState(null)
  const [welcomeBonusMeta, setWelcomeBonusMeta] = useState(null)
  const [homeOfferPopupOpen, setHomeOfferPopupOpen] = useState(false)
  const [groupsLoading, setGroupsLoading] = useState(true)
  const [selectedGroupId, setSelectedGroupId] = useState(null)

  const [labours, setLabours] = useState([])
  const [laboursLoading, setLaboursLoading] = useState(true)
  const [laboursErr, setLaboursErr] = useState('')

  const [detailId, setDetailId] = useState(null)
  const [detailLabour, setDetailLabour] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [quickBookModeOpen, setQuickBookModeOpen] = useState(false)
  const [quickBookTypeOpen, setQuickBookTypeOpen] = useState(false)
  const [quickBookCategory, setQuickBookCategory] = useState(null)
  const [bookingsLoading, setBookingsLoading] = useState(true)
  const [bookings, setBookings] = useState([])
  const [exploreBanners, setExploreBanners] = useState([])
  const [bannerLoading, setBannerLoading] = useState(true)

  const enrichedLabours = useMemo(() => {
    return labours.map((l) => ({ ...l, _ui: enrichDiscoverLabourUi(l) }))
  }, [labours])

  const nearbyLabours = useMemo(() => {
    const available = enrichedLabours.filter((l) =>
      String(l?._ui?.workHoursLabel || '').toLowerCase().includes('available'),
    )
    return (available.length ? available : enrichedLabours).slice(0, 5)
  }, [enrichedLabours])

  const sortedBookings = useMemo(() => {
    const items = Array.isArray(bookings) ? bookings : []
    return [...items].sort((a, b) => {
      const bTime = String(b?.updatedAt || b?.createdAt || '')
      const aTime = String(a?.updatedAt || a?.createdAt || '')
      return bTime.localeCompare(aTime)
    })
  }, [bookings])

  const ongoingBookings = useMemo(() => {
    const activeStatuses = ['CREATED', 'BROADCASTING', 'ACCEPTED', 'ASSIGNED', 'EN_ROUTE', 'STARTED']
    return sortedBookings.filter((b) => activeStatuses.includes(b?.status)).slice(0, 3)
  }, [sortedBookings])

  const recentBookings = useMemo(() => {
    return ongoingBookings.length ? ongoingBookings : sortedBookings.slice(0, 3)
  }, [ongoingBookings, sortedBookings])

  useEffect(() => {
    document.body.style.overflow = quickBookTypeOpen || quickBookModeOpen ? 'hidden' : 'unset'
  }, [quickBookTypeOpen, quickBookModeOpen])

  const goSearch = useCallback(() => {
    navigate('/user/search')
  }, [navigate])

  const handleQuickBookCategory = useCallback((cat) => {
    navigate(`/user/sub-category/${cat._id}`, { state: { cat } })
  }, [navigate])

  const handleQuickBookMode = useCallback(
    (mode) => {
      setQuickBookModeOpen(false)
      if (mode === 'manual') {
        const cat = quickBookCategory
        setQuickBookCategory(null)
        if (cat) {
          navigate(
            `/user/search?categoryId=${encodeURIComponent(cat._id)}&groupId=${encodeURIComponent(cat.groupId || '')}&promptMode=1`,
          )
        }
      } else if (mode === 'smart') {
        setQuickBookTypeOpen(true)
      }
    },
    [navigate, quickBookCategory],
  )

  const handleQuickBookType = useCallback(
    (bookingType) => {
      if (!quickBookCategory) return
      const prev = readBookingDraft() || {}
      writeBookingDraft({
        ...prev,
        entryPoint: 'category',
        groupId: String(quickBookCategory.groupId || ''),
        groupName: quickBookCategory.groupName || '',
        categoryId: String(quickBookCategory._id),
        categoryName: quickBookCategory.name || '',
        serviceId: undefined,
        serviceName: undefined,
        subServiceId: undefined,
        subServiceName: undefined,
        chargeType: undefined,
        unitName: undefined,
        minHours: undefined,
        maxHours: undefined,
        hours: undefined,
        bookingType,
        matchMode: 'smart',
        selectedWorkers: [],
      })
      setQuickBookTypeOpen(false)
      setQuickBookCategory(null)
      navigate(buildBookingFlowPath('details', { categoryId: quickBookCategory._id }))
    },
    [navigate, quickBookCategory],
  )

  useEffect(() => {
    let cancelled = false
    const loadCategories = () => {
      setGroupsLoading(true)
      const loc = readAppUserLocation()
      console.log('IndividualHomeScreen fetch loc:', loc);
      fetchLabourCategoriesGrouped(loc?.lat, loc?.lng, loc?.city, loc?.address)
        .then((res) => {
          if (cancelled) return
          const groups = res.data?.groups ?? []
          const meta = res.data?.meta ?? {}
          const tradeKind = meta.tradeKind ?? 'trade'
          setSpecialOfferMeta(meta.specialOffer ?? null)
          setOfferPopupConfig(meta.firstUserOfferPopup ?? null)
          setWelcomeBonusMeta(meta.welcomeBonus ?? null)
          setTradeGroups(groups.filter((g) => g.kind === tradeKind))
        })
        .catch(() => {
          if (!cancelled) setTradeGroups([])
        })
        .finally(() => {
          if (!cancelled) setGroupsLoading(false)
        })
    }
    
    loadCategories()
    window.addEventListener('lc-app-user-location-changed', loadCategories)
    
    return () => {
      cancelled = true
      window.removeEventListener('lc-app-user-location-changed', loadCategories)
    }
  }, [user?._id])

  const loadLabours = useCallback(async () => {
    setLaboursErr('')
    setLaboursLoading(true)
    try {
      const res = await fetchDiscoverLabours({
        groupId: selectedGroupId || undefined,
        limit: 36,
      })
      setLabours(res.data?.items ?? [])
    } catch (e) {
      setLabours([])
      setLaboursErr(e instanceof ApiError ? e.message : 'Could not load service providers.')
    } finally {
      setLaboursLoading(false)
    }
  }, [selectedGroupId, user])

  useEffect(() => {
    queueMicrotask(() => {
      void loadLabours()
    })
  }, [loadLabours])

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('lc-individual-home-layout'))
    })
    return () => cancelAnimationFrame(id)
  }, [])

  const { token, isGuest } = useAuth()

  useEffect(() => {
    let cancelled = false
    if (!token || isGuest || !user || user._id === 'guest') {
      setBookings([])
      setBookingsLoading(false)
      return
    }
    bookingsApi.getMyBookings()
      .then((res) => {
        if (!cancelled) {
          setBookings(res.data?.bookings || [])
          setBookingsLoading(false)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          if (err?.statusCode !== 401) {
            console.error('Failed to load bookings', err)
          }
          setBookings([])
          setBookingsLoading(false)
        }
      })
    return () => { cancelled = true }
  }, [token, isGuest, user])

  useEffect(() => {
    let cancelled = false
    setBannerLoading(true)
    fetchActiveBanners('EXPLORE')
      .then((res) => {
        if (!cancelled && res.data?.banners?.length > 0) {
          setExploreBanners(res.data.banners)
        }
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) setBannerLoading(false)
      })
    return () => { cancelled = true }
  }, [])


  const homeOfferedServices = useMemo(() => {
    if (specialOfferMeta && specialOfferMeta.isEligible === false) return []
    return extractOfferedServices(tradeGroups)
  }, [tradeGroups, specialOfferMeta])

  useEffect(() => {
    if (groupsLoading) return
    if (user?.role === USER_ROLES.ADMIN || user?.role === USER_ROLES.SUB_ADMIN) return
    if (quickBookModeOpen || quickBookTypeOpen || detailId) return
    if (offerPopupConfig?.isEnabled === false) return
    if (hasSeenFirstUserPopupInSession(user)) return

    const isEligibleFirstUser = specialOfferMeta?.isLimitEnabled
      ? Boolean(specialOfferMeta?.isEligible) && Number(specialOfferMeta?.remainingOfferOrders ?? 0) > 0
      : Number(specialOfferMeta?.usedOrdersCount ?? 0) === 0

    if (!isEligibleFirstUser) return

    const showServices = offerPopupConfig?.showDiscountedServices !== false && homeOfferedServices.length > 0
    const showBonus =
      offerPopupConfig?.showWelcomeBonus !== false &&
      welcomeBonusMeta?.enabled !== false &&
      Number(welcomeBonusMeta?.amount ?? 0) > 0
    const showBanner = Boolean(offerPopupConfig?.bannerImageUrl)

    if (!showServices && !showBonus && !showBanner) return

    const timer = setTimeout(() => {
      if (hasSeenFirstUserPopupInSession(user) || document.getElementById('welcome-bonus-modal-card')) return
      markFirstUserPopupSeenInSession(user)
      setHomeOfferPopupOpen(true)
    }, 750)

    return () => clearTimeout(timer)
  }, [
    groupsLoading,
    user,
    quickBookModeOpen,
    quickBookTypeOpen,
    detailId,
    offerPopupConfig,
    specialOfferMeta,
    welcomeBonusMeta,
    homeOfferedServices.length,
  ])

  const openDetail = useCallback((id) => {
    setDetailId(id)
    setDetailLabour(null)
    setDetailLoading(true)

    fetchDiscoverLabour(id)
      .then((res) => {
        setDetailLabour(res.data?.labour ?? null)
      })
      .catch(() => {
        setDetailLabour(null)
      })
      .finally(() => {
        setDetailLoading(false)
      })
  }, [user])

  const closeDetail = useCallback(() => {
    setDetailId(null)
    setDetailLabour(null)
    setDetailLoading(false)
  }, [])

  return (
    <div
      className="-mx-4 flex flex-col pb-2"
      aria-label={user?.fullName ? `Home for ${user.fullName}` : 'Discover workers home'}
    >
      <div 
        className="sticky z-20 bg-transparent px-4 pb-3"
        style={{ top: 'var(--individual-home-sticky-top, 3.5rem)' }}
      >
        <IndividualHomeCategoryRail
          groups={tradeGroups}
          loading={groupsLoading}
          selectedGroupId={selectedGroupId}
          onSelectGroup={(id) => navigate(id ? `/user/search?groupId=${id}` : '/user/search')}
          onBrand
        />
      </div>

      <section className="lc-individual-home-sheet space-y-6">
        <IndividualHomeExploreBanner
          banners={exploreBanners}
          loading={bannerLoading}
          fallbackSrc={heroImg}
        />

        <CustomerNotificationBanner user={user} />

        <IndividualHomeRecentlyBooked
          bookings={ongoingBookings}
          loading={bookingsLoading}
          formatDay={formatBookingDay}
        />

        <IndividualHomeWorkerCarousel
          title="Explore services"
          workers={nearbyLabours}
          loading={laboursLoading}
          error={laboursErr}
          emptyAction="Find a skill"
          onSelectWorker={openDetail}
          onEmptyAction={goSearch}
        />

        <IndividualHomeHeroCarousel onBook={goSearch} />

        <IndividualHomeServiceOffers
          tradeGroups={tradeGroups}
          loading={groupsLoading}
          specialOffer={specialOfferMeta}
          onSelectService={(cat) => handleQuickBookCategory(cat)}
        />

        <IndividualHomePackagesSection />

        <IndividualHomeServiceSections
          tradeGroups={tradeGroups}
          loading={groupsLoading}
          onQuickBook={handleQuickBookCategory}
          onSelectGroup={(id) => navigate(id ? `/user/search?groupId=${id}` : '/user/search')}
        />
      </section>

      <BookingModeSheet
        open={quickBookModeOpen}
        onClose={() => {
          setQuickBookModeOpen(false)
          setQuickBookCategory(null)
        }}
        value={null}
        categoryLabel={quickBookCategory?.name}
        onSelect={handleQuickBookMode}
      />

      <BookingTypeSheet
        open={quickBookTypeOpen}
        onClose={() => {
          setQuickBookTypeOpen(false)
          setQuickBookCategory(null)
        }}
        value={null}
        categoryLabel={quickBookCategory?.name}
        onSelect={handleQuickBookType}
      />

      <AnimatePresence>
        {detailId ? (
          <LabourPublicDetailSheet
            labour={detailLabour}
            loading={detailLoading}
            onClose={closeDetail}
          />
        ) : null}
      </AnimatePresence>

      <FirstUserOffersModal
        open={homeOfferPopupOpen}
        onClose={() => {
          markFirstUserPopupSeenInSession(user)
          setHomeOfferPopupOpen(false)
        }}
        popupConfig={offerPopupConfig}
        welcomeBonus={
          welcomeBonusMeta
            ? {
                enabled: welcomeBonusMeta.enabled !== false,
                amount: Number(welcomeBonusMeta.amount ?? 1000),
                credited: Boolean(user?.welcomeBonusCredited),
              }
            : null
        }
        specialOffer={specialOfferMeta}
        offeredServices={homeOfferedServices}
        onPrimaryAction={() => {
          markFirstUserPopupSeenInSession(user)
          setHomeOfferPopupOpen(false)
          const el = document.getElementById('special-offers-section')
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' })
          } else {
            goSearch()
          }
        }}
        onSecondaryAction={() => {
          markFirstUserPopupSeenInSession(user)
          setHomeOfferPopupOpen(false)
          navigate(user?._id && user._id !== 'guest' ? '/user/wallet' : '/users/auth')
        }}
        onSelectService={(cat) => {
          markFirstUserPopupSeenInSession(user)
          setHomeOfferPopupOpen(false)
          if (cat) handleQuickBookCategory(cat)
          else goSearch()
        }}
      />
    </div>
  )
}

