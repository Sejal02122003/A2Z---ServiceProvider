import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  ArrowRight,
  CheckCircle2,
  Flame,
  Gift,
  PartyPopper,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react'
import { DEFAULT_FIRST_USER_POPUP_CONTENT } from '../../lib/firstUserOfferStorage.js'
import { getCategoryImageUrl, onCategoryImgError } from '../../lib/labourCategoryDisplay.js'
import { ServiceOfferBadge } from './services/ServiceOfferBadge.jsx'

const CONFETTI_PIECES = [
  { top: '10%', left: '12%', color: 'bg-amber-400', size: 'w-2.5 h-2.5', rotate: 'rotate-12' },
  { top: '16%', right: '14%', color: 'bg-emerald-400', size: 'w-3 h-2', rotate: '-rotate-45' },
  { top: '24%', left: '8%', color: 'bg-rose-400', size: 'w-2 h-3', rotate: 'rotate-45' },
  { top: '30%', right: '10%', color: 'bg-indigo-400', size: 'w-2.5 h-2.5', rotate: 'rotate-6' },
  { top: '52%', left: '9%', color: 'bg-teal-400', size: 'w-3 h-1.5', rotate: '-rotate-12' },
  { top: '68%', right: '9%', color: 'bg-amber-300', size: 'w-2 h-2.5', rotate: 'rotate-30' },
]

/**
 * Admin-managed First-User Offers popup showing Welcome Wallet Bonus + active discounted services.
 */
export function FirstUserOffersModal({
  open,
  onClose,
  popupConfig = null,
  welcomeBonus = null,
  specialOffer = null,
  offeredServices = [],
  onPrimaryAction,
  onSecondaryAction,
  onSelectService,
  isPreview = false,
}) {
  const reduce = useReducedMotion()

  const cfg = {
    ...DEFAULT_FIRST_USER_POPUP_CONTENT,
    ...(popupConfig && typeof popupConfig === 'object' ? popupConfig : {}),
  }

  const highlights = Array.isArray(cfg.highlights) ? cfg.highlights.filter(Boolean) : []
  const maxServices = Math.max(1, Math.min(12, Number(cfg.maxServicesToShow) || 6))
  const visibleServices =
    cfg.showDiscountedServices !== false &&
    (!specialOffer || specialOffer.isEligible !== false)
      ? (Array.isArray(offeredServices) ? offeredServices.slice(0, maxServices) : [])
      : []

  const bonusAmount = Number(welcomeBonus?.amount ?? welcomeBonus?.bonusAmount ?? 0)
  const hasBonusCard =
    cfg.showWelcomeBonus !== false &&
    bonusAmount > 0 &&
    (Boolean(welcomeBonus?.credited) || welcomeBonus?.enabled !== false)

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined

    const prevBodyOverflow = document.body.style.overflow
    const prevHtmlOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'

    return () => {
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overflow = prevHtmlOverflow
    }
  }, [open])

  if (!open || typeof document === 'undefined') return null

  const hasOrderLimit =
    Boolean(specialOffer?.isLimitEnabled) && Number(specialOffer?.maxEligibleOrders) > 0

  const modalContent = (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[210] flex items-center justify-center p-3 sm:p-5 overflow-y-auto overscroll-none"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose?.()
        }}
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-slate-950/70 backdrop-blur-md transition-opacity"
          aria-hidden="true"
        />

        <motion.div
          id="welcome-bonus-modal-card"
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: 18 }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: 12 }}
          transition={{ type: 'spring', damping: 24, stiffness: 300 }}
          className="relative z-10 w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-3xl bg-white shadow-2xl ring-1 ring-slate-900/10 text-center"
          style={{ WebkitOverflowScrolling: 'touch' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="first-user-offer-popup-title"
        >
          {CONFETTI_PIECES.map((p, idx) => (
            <span
              key={idx}
              className={`absolute pointer-events-none rounded-sm ${p.size} ${p.color} ${p.rotate}`}
              style={{ top: p.top, left: p.left, right: p.right }}
            />
          ))}

          {/* Top Decorative / Admin Banner Header */}
          <div className="relative bg-gradient-to-br from-amber-500 via-amber-600 to-yellow-600 px-5 pt-7 pb-6 text-white overflow-hidden">
            <div className="absolute -top-12 -left-12 h-40 w-40 rounded-full bg-white/15 blur-2xl pointer-events-none" />
            <div className="absolute -bottom-10 -right-10 h-44 w-44 rounded-full bg-yellow-300/20 blur-2xl pointer-events-none" />

            <button
              type="button"
              onClick={onClose}
              className="absolute top-3.5 right-3.5 z-20 rounded-full bg-white/20 p-1.5 text-white/95 hover:bg-white/30 transition focus:outline-none focus:ring-2 focus:ring-white"
              aria-label="Close Offers popup"
            >
              <X className="h-5 w-5" />
            </button>

            {isPreview && (
              <span className="absolute top-3.5 left-3.5 z-20 rounded-full bg-slate-900/65 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                Admin Preview
              </span>
            )}

            {cfg.badgeText ? (
              <div className="inline-flex items-center gap-1.5 rounded-full bg-white/25 px-3.5 py-1 text-[11px] font-black tracking-wider uppercase text-white shadow-xs backdrop-blur-xs mb-3 border border-white/20">
                <PartyPopper className="h-3.5 w-3.5 text-amber-100" />
                <span>{cfg.badgeText}</span>
                <Sparkles className="h-3.5 w-3.5 text-yellow-100" />
              </div>
            ) : null}

            {cfg.bannerImageUrl ? (
              <div className="mx-auto mb-3 overflow-hidden rounded-2xl border border-white/25 bg-white/10 shadow-lg max-h-36">
                <img
                  src={cfg.bannerImageUrl}
                  alt={cfg.title || 'Special Offer'}
                  className="h-36 w-full object-cover"
                />
              </div>
            ) : (
              <div className="relative mx-auto my-1 flex h-16 w-16 items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-white/20 animate-ping pointer-events-none opacity-60" />
                <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-xl shadow-amber-900/30 ring-4 ring-white/30">
                  <Gift className="h-8 w-8 text-amber-600" />
                </div>
              </div>
            )}

            <h2
              id="first-user-offer-popup-title"
              className="text-xl sm:text-2xl font-black tracking-tight text-white mt-2 leading-snug"
            >
              {cfg.title}
            </h2>
            {cfg.subtitle ? (
              <p className="text-xs font-semibold text-amber-50/95 max-w-sm mx-auto mt-1.5 leading-relaxed">
                {cfg.subtitle}
              </p>
            ) : null}

            {hasOrderLimit ? (
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-slate-950/25 px-3 py-1 text-[11px] font-extrabold text-amber-50 border border-white/15">
                <Flame className="h-3.5 w-3.5 text-amber-200" />
                <span>
                  First {specialOffer.maxEligibleOrders} order{specialOffer.maxEligibleOrders === 1 ? '' : 's'} offer
                  {specialOffer.remainingOfferOrders !== null && specialOffer.remainingOfferOrders !== undefined
                    ? ` • ${specialOffer.remainingOfferOrders} left`
                    : ''}
                </span>
              </div>
            ) : null}
          </div>

          {/* Modal Body */}
          <div className="px-5 py-4 space-y-4 text-left">
            {/* Welcome Bonus Card */}
            {hasBonusCard ? (
              <div className="rounded-2xl bg-gradient-to-b from-emerald-50/95 to-teal-50/55 p-3.5 border border-emerald-200/80 shadow-2xs text-center">
                <p className="text-[11px] font-black uppercase tracking-wider text-emerald-800 flex items-center justify-center gap-1">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                  {welcomeBonus?.credited ? 'Welcome Wallet Credit Added' : 'First-User Wallet Bonus'}
                </p>
                <div className="mt-0.5 text-3xl sm:text-4xl font-black text-emerald-700 tracking-tight">
                  ₹{bonusAmount.toLocaleString('en-IN')}
                </div>
                <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                  {welcomeBonus?.credited
                    ? 'Added directly to your A2Z Wallet balance'
                    : 'Use your welcome wallet balance for instant savings at checkout'}
                </p>
              </div>
            ) : null}

            {/* Admin-Controlled Offer Highlights */}
            {highlights.length > 0 ? (
              <div className="rounded-xl bg-slate-50 p-3 space-y-2 border border-slate-100">
                {highlights.map((text, idx) => (
                  <div key={idx} className="flex items-start gap-2.5">
                    <div className="rounded-md bg-emerald-100 p-1 text-emerald-700 shrink-0 mt-0.5">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    </div>
                    <p className="text-xs font-medium text-slate-700 leading-snug">{text}</p>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Active Admin Special Service Offers */}
            {visibleServices.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Flame className="h-3.5 w-3.5 text-amber-500" />
                    Unlocked Service Deals ({visibleServices.length})
                  </p>
                </div>
                <ul className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                  {visibleServices.map((item) => {
                    const { offer, parentCat } = item
                    const imgUrl = item.iconUrl
                      ? getCategoryImageUrl({ name: item.name, imageUrl: item.iconUrl })
                      : getCategoryImageUrl(parentCat)

                    return (
                      <li
                        key={String(item._id)}
                        className="flex items-center gap-2.5 rounded-2xl border border-amber-200/70 bg-gradient-to-r from-amber-50/40 to-white p-2 shadow-2xs"
                      >
                        <img
                          src={imgUrl}
                          alt=""
                          className="h-14 w-14 shrink-0 rounded-xl bg-slate-100 object-cover"
                          onError={onCategoryImgError}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <ServiceOfferBadge label={offer.offerBadge} variant="compact" />
                          </div>
                          <p className="mt-0.5 truncate text-xs font-extrabold text-slate-900">
                            {item.name}
                          </p>
                          <div className="mt-0.5 flex items-baseline gap-1.5">
                            <span className="text-[11px] text-slate-400 line-through">
                              {offer.displayOriginalPrice}
                            </span>
                            <span className="text-xs font-black text-blue-600">
                              {offer.displayPrice}
                            </span>
                            <span className="text-[10px] font-bold text-emerald-600">
                              Save {offer.displaySavings}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (isPreview) return
                            onClose?.()
                            if (onSelectService) {
                              onSelectService(parentCat, item)
                            } else {
                              onPrimaryAction?.()
                            }
                          }}
                          className="shrink-0 rounded-xl bg-brand px-3 py-1.5 text-[11px] font-bold text-white shadow-xs hover:bg-brand-600 active:scale-95 transition"
                        >
                          Book
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : null}

            {/* Action Buttons */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (isPreview) {
                    onClose?.()
                    return
                  }
                  onPrimaryAction?.()
                }}
                className="w-full flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-teal-700 px-5 py-3.5 text-sm font-black text-white shadow-lg shadow-teal-700/25 hover:from-emerald-700 hover:to-teal-800 transition active:scale-[0.98]"
              >
                <span>{cfg.ctaText || 'Book & Claim Offer'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>

              {cfg.secondaryCtaText && cfg.showWelcomeBonus !== false ? (
                <button
                  type="button"
                  onClick={() => {
                    if (isPreview) {
                      onClose?.()
                      return
                    }
                    onSecondaryAction?.()
                  }}
                  className="w-full flex items-center justify-center gap-2 rounded-2xl bg-slate-100 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-200 transition"
                >
                  <Wallet className="h-3.5 w-3.5 text-slate-500" />
                  <span>{cfg.secondaryCtaText}</span>
                </button>
              ) : null}
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  )

  return createPortal(modalContent, document.body)
}
