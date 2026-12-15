const SESSION_PREFIX = 'a2z_first_offer_popup_session_'

export function resolveOfferPopupUserKey(user) {
  return String(user?._id || user?.id || user?.phone || 'guest')
}

export function hasSeenFirstUserPopupInSession(user) {
  try {
    const key = resolveOfferPopupUserKey(user)
    return sessionStorage.getItem(`${SESSION_PREFIX}${key}`) === '1'
  } catch {
    return false
  }
}

export function markFirstUserPopupSeenInSession(user) {
  try {
    const key = resolveOfferPopupUserKey(user)
    sessionStorage.setItem(`${SESSION_PREFIX}${key}`, '1')
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export const DEFAULT_FIRST_USER_POPUP_CONTENT = Object.freeze({
  isEnabled: true,
  badgeText: 'First-User Exclusive',
  title: 'Welcome! Your First-Order Offers Are Unlocked',
  subtitle: 'Enjoy your registration wallet bonus and exclusive discounted service deals from Admin.',
  highlights: [
    'Instant checkout savings from your A2Z Welcome Wallet Bonus',
    'Special discounted prices unlocked on your first orders',
    'Valid across Salon, Cleaning, AC, Electrical & more',
  ],
  bannerImageUrl: '',
  ctaText: 'Book & Claim Offer',
  secondaryCtaText: 'View Wallet',
  showWelcomeBonus: true,
  showDiscountedServices: true,
  maxServicesToShow: 6,
})
