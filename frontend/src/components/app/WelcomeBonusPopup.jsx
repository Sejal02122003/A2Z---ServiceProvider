import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useSelector } from 'react-redux'
import { USER_ROLES } from '../../constants/userRoles.js'
import { getPublicSettings } from '../../api/adminSettingsApi.js'
import { fetchLabourCategoriesGrouped } from '../../api/labourCategoriesApi.js'
import { readAppUserLocation } from '../../lib/appUserLocationStorage.js'
import { extractOfferedServices } from '../../lib/serviceOfferUtils.js'
import {
  DEFAULT_FIRST_USER_POPUP_CONTENT,
  markFirstUserPopupSeenInSession,
} from '../../lib/firstUserOfferStorage.js'
import { FirstUserOffersModal } from './FirstUserOffersModal.jsx'

export function WelcomeBonusPopup() {
  const navigate = useNavigate()
  const location = useLocation()
  const user = useSelector((s) => s.auth.user)
  const audioCtxRef = useRef(null)

  const [isOpen, setIsOpen] = useState(false)
  const [popupConfig, setPopupConfig] = useState(DEFAULT_FIRST_USER_POPUP_CONTENT)
  const [specialOffer, setSpecialOffer] = useState(null)
  const [offeredServices, setOfferedServices] = useState([])
  const [bonusData, setBonusData] = useState({
    enabled: true,
    amount: 1000,
    balance: 1000,
    credited: true,
    message: '',
  })

  // Play a pleasant celebratory chime when popup opens
  const playCelebrationChime = useCallback(() => {
    try {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext
      if (!AudioCtxClass) return
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtxClass()
      }
      const ctx = audioCtxRef.current
      if (ctx.state === 'suspended') {
        ctx.resume()
      }

      const now = ctx.currentTime
      const notes = [
        { freq: 523.25, time: 0.0, dur: 0.22 }, // C5
        { freq: 659.25, time: 0.12, dur: 0.22 }, // E5
        { freq: 783.99, time: 0.24, dur: 0.26 }, // G5
        { freq: 1046.5, time: 0.38, dur: 0.55 }, // C6 (long ring)
      ]

      notes.forEach(({ freq, time, dur }) => {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'triangle'
        osc.frequency.setValueAtTime(freq, now + time)
        gain.gain.setValueAtTime(0.28, now + time)
        gain.gain.exponentialRampToValueAtTime(0.001, now + time + dur)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(now + time)
        osc.stop(now + time + dur)
      })
    } catch {
      // Audio autoplay policy fallback
    }
  }, [])

  const triggerOpen = useCallback(
    async (data = {}) => {
      const userKey = user?._id || user?.phone || 'customer'
      markFirstUserPopupSeenInSession(user)
      try {
        localStorage.setItem(`a2z_welcome_bonus_celebrated_${userKey}`, 'true')
        sessionStorage.removeItem('a2z_pending_welcome_bonus')
      } catch {
        // Ignore storage errors
      }

      const amt = Number(data.amount || data.bonusAmount || user?.welcomeBonusAmount || 1000)
      const bal = Number(data.balance || data.balanceAfter || amt)
      const msg = data.message || `₹${amt.toLocaleString('en-IN')} welcome bonus added to your wallet`

      const loc = readAppUserLocation()
      const [pubRes, catRes] = await Promise.all([
        getPublicSettings().catch(() => null),
        fetchLabourCategoriesGrouped(loc?.lat, loc?.lng, loc?.city, loc?.address).catch(() => null),
      ])

      const meta = catRes?.data?.meta || {}
      const pubData = pubRes?.data || {}
      const resolvedPopup = meta.firstUserOfferPopup || pubData.firstUserOfferPopup || DEFAULT_FIRST_USER_POPUP_CONTENT
      if (resolvedPopup?.isEnabled === false) {
        return
      }

      const tradeKind = meta.tradeKind ?? 'trade'
      const tradeGroups = (catRes?.data?.groups || []).filter((g) => g.kind === tradeKind)
      const liveOffers = extractOfferedServices(tradeGroups)
      const resolvedWelcomeMeta = meta.welcomeBonus || pubData.welcomeBonus

      setPopupConfig(resolvedPopup)
      setSpecialOffer(meta.specialOffer || pubData.specialOffer || null)
      setOfferedServices(liveOffers)
      setBonusData({
        enabled: resolvedWelcomeMeta ? resolvedWelcomeMeta.enabled !== false : true,
        amount: amt || Number(resolvedWelcomeMeta?.amount ?? 1000),
        balance: bal,
        credited: true,
        message: msg,
      })
      setIsOpen(true)
      playCelebrationChime()
    },
    [user, playCelebrationChime],
  )

  const handleDismiss = useCallback(() => {
    setIsOpen(false)
    const userKey = user?._id || user?.phone || 'customer'
    markFirstUserPopupSeenInSession(user)
    try {
      localStorage.setItem(`a2z_welcome_bonus_celebrated_${userKey}`, 'true')
      sessionStorage.removeItem('a2z_pending_welcome_bonus')
    } catch {
      // Ignore storage errors
    }
  }, [user])

  const handleViewWallet = useCallback(() => {
    handleDismiss()
    navigate('/user/wallet')
  }, [handleDismiss, navigate])

  const handleExploreServices = useCallback(() => {
    handleDismiss()
    if (location.pathname === '/user' || location.pathname === '/user/') {
      const target = document.getElementById('special-offers-section')
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' })
        return
      }
    }
    navigate('/user')
  }, [handleDismiss, location.pathname, navigate])

  const handleSelectService = useCallback(
    (cat) => {
      handleDismiss()
      if (cat?._id) {
        navigate(`/user/sub-category/${cat._id}`, { state: { cat } })
      } else {
        navigate('/user')
      }
    },
    [handleDismiss, navigate],
  )

  // 1. Check for imperative custom event trigger
  useEffect(() => {
    const handleCustomEvent = (e) => {
      if (e?.detail) {
        void triggerOpen(e.detail)
      }
    }
    window.addEventListener('a2z-show-welcome-bonus', handleCustomEvent)
    return () => window.removeEventListener('a2z-show-welcome-bonus', handleCustomEvent)
  }, [triggerOpen])

  // 2. Check for navigation state trigger
  useEffect(() => {
    if (location.state?.welcomeBonus?.credited) {
      queueMicrotask(() => {
        void triggerOpen(location.state.welcomeBonus)
      })
    }
  }, [location.state, triggerOpen])

  // 3. Check for pending bonus in sessionStorage
  useEffect(() => {
    try {
      const pendingRaw = sessionStorage.getItem('a2z_pending_welcome_bonus')
      if (pendingRaw) {
        const parsed = JSON.parse(pendingRaw)
        if (parsed?.credited) {
          queueMicrotask(() => {
            void triggerOpen(parsed)
          })
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, [triggerOpen])

  // 4. Check for newly registered customer user who hasn't seen the celebration popup yet
  useEffect(() => {
    if (!user || user.role === USER_ROLES.LABOUR || user.role === USER_ROLES.ADMIN || user.role === USER_ROLES.SUB_ADMIN) return

    const userKey = user._id || user.phone
    if (!userKey) return

    try {
      const alreadyCelebrated = localStorage.getItem(`a2z_welcome_bonus_celebrated_${userKey}`)
      if (!alreadyCelebrated && user.welcomeBonusCredited) {
        const t = setTimeout(() => {
          void triggerOpen({
            amount: user.welcomeBonusAmount || 1000,
            balance: user.welcomeBonusAmount || 1000,
          })
        }, 550)
        return () => clearTimeout(t)
      }
    } catch {
      // Ignore storage errors
    }
  }, [user, triggerOpen])

  return (
    <FirstUserOffersModal
      open={isOpen}
      onClose={handleDismiss}
      popupConfig={popupConfig}
      welcomeBonus={bonusData}
      specialOffer={specialOffer}
      offeredServices={offeredServices}
      onPrimaryAction={handleExploreServices}
      onSecondaryAction={handleViewWallet}
      onSelectService={handleSelectService}
    />
  )
}
