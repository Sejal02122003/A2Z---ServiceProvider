import React, { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import { ChevronRight, Trash2 } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { useBookingCart } from '../../../context/BookingCartContext.jsx'
import { getPublicSettings } from '../../../api/adminSettingsApi.js'

export function FloatingCartBar() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { cartCount, cartSubtotal, clearCart } = useBookingCart()
  const [hideCartBar, setHideCartBar] = useState(false)
  const [minBookingAmount, setMinBookingAmount] = useState(0)

  useEffect(() => {
    let cancelled = false
    getPublicSettings()
      .then((res) => {
        if (cancelled) return
        const cfg = res?.data?.minimumBookingAmount
        const amt = cfg?.isActive && Number(cfg?.amount) > 0 ? Number(cfg.amount) : 0
        setMinBookingAmount(amt)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return

    const handleCustomToggle = (e) => {
      if (e.detail?.hide !== undefined) {
        setHideCartBar(Boolean(e.detail.hide))
      }
    }

    const handleFocusIn = (e) => {
      if ((e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) || e.target?.isContentEditable) {
        if (window.innerWidth < 768 || window.matchMedia('(pointer: coarse)').matches) {
          setHideCartBar(true)
        }
      }
    }

    const handleFocusOut = () => {
      setTimeout(() => {
        const active = document.activeElement
        if (!active || (!['INPUT', 'TEXTAREA'].includes(active.tagName) && !active.isContentEditable)) {
          setHideCartBar(false)
        }
      }, 120)
    }

    window.addEventListener('app-toggle-bottom-nav', handleCustomToggle)
    window.addEventListener('focusin', handleFocusIn)
    window.addEventListener('focusout', handleFocusOut)

    return () => {
      window.removeEventListener('app-toggle-bottom-nav', handleCustomToggle)
      window.removeEventListener('focusin', handleFocusIn)
      window.removeEventListener('focusout', handleFocusOut)
    }
  }, [])

  if (typeof document === 'undefined') return null

  // Hide on cart review and checkout screens to avoid blocking action buttons
  const isCartPage =
    hideCartBar ||
    pathname.includes('/cart') ||
    pathname.includes('/booking/cart') ||
    pathname.includes('/checkout')

  if (isCartPage) return null

  // Check if AppBottomNav is currently displayed on this page
  const hasBottomNav =
    !pathname.includes('/partner-onboarding') &&
    !pathname.includes('/onboarding') &&
    !pathname.includes('/booking/flow') &&
    !pathname.includes('/active-job') &&
    !pathname.includes('/sub-category') &&
    !pathname.includes('/cart') &&
    !pathname.includes('/booking/cart')

  return createPortal(
    <AnimatePresence>
      {cartCount > 0 && (
        <motion.div
          key="floating-cart-bar-popup"
          initial={{ y: 90, opacity: 0, scale: 0.95 }}
          animate={{ y: 0, opacity: 1, scale: 1 }}
          exit={{ y: 90, opacity: 0, scale: 0.95 }}
          transition={{ type: 'spring', damping: 24, stiffness: 300 }}
          style={{
            bottom: hasBottomNav
              ? 'calc(5.25rem + max(0.75rem, env(safe-area-inset-bottom, 0px)))'
              : 'calc(1rem + env(safe-area-inset-bottom, 0px))',
          }}
          className="fixed inset-x-3 sm:inset-x-4 z-40 max-w-md mx-auto pointer-events-auto transition-all duration-300"
        >
          {minBookingAmount > 0 && Number(cartSubtotal || 0) < minBookingAmount && (
            <div className="mb-1.5 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-1.5 text-[11px] font-bold text-amber-900 shadow-sm backdrop-blur-md">
              <span>Minimum booking required: ₹{minBookingAmount.toLocaleString('en-IN')}</span>
              <span className="font-mono text-rose-700">
                +₹{Math.ceil(minBookingAmount - Number(cartSubtotal || 0)).toLocaleString('en-IN')} more
              </span>
            </div>
          )}
          <div className="flex items-center justify-between rounded-2xl sm:rounded-3xl bg-white px-4 py-2.5 sm:px-5 sm:py-3 shadow-[0_12px_40px_rgba(0,0,0,0.18),0_4px_12px_rgba(0,0,0,0.08)] border border-slate-200/90 backdrop-blur-md">
            {/* Left: Cart Icon + Item Count */}
            <div className="flex items-center gap-2.5 min-w-0 pr-2">
              <div className="shrink-0 text-[#01C7D0]">
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2zM1 2v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.14 0-.25-.11-.25-.25l.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.58-6.49c.08-.14.12-.31.12-.48 0-.55-.45-1-1-1H5.21l-.94-2H1zm16 16c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2z" />
                </svg>
              </div>
              <div className="text-[13px] sm:text-sm truncate select-none">
                <strong className="font-extrabold text-[#263238]">
                  {cartCount} {cartCount === 1 ? 'item' : 'items'}
                </strong>
                <span className="text-[#64747B] font-normal ml-1">in cart</span>
              </div>
            </div>

            {/* Right: Pill Button + Trash Icon */}
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => navigate('/user/cart')}
                className="rounded-full bg-[#015F6C] hover:bg-[#014b55] active:scale-95 transition text-white px-4 py-2 text-xs sm:text-sm font-bold flex items-center gap-1 shadow-sm shadow-[#015F6C]/25 cursor-pointer"
              >
                <span className="font-mono font-bold tracking-tight">
                  ₹ {Number(cartSubtotal).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <ChevronRight className="h-4 w-4 stroke-[3]" />
              </button>

              <button
                type="button"
                onClick={clearCart}
                title="Clear cart"
                className="p-1.5 -mr-1 text-slate-400 hover:text-rose-600 active:scale-90 transition cursor-pointer rounded-lg hover:bg-slate-100"
              >
                <Trash2 className="h-5 w-5 stroke-[1.8]" />
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}

export default FloatingCartBar
