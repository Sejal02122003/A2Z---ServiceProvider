// Keeps the code from a referral link until the account is created
const KEY = 'a2z_referral_code'
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export const cleanReferralCode = (value) =>
  String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)

export function saveReferralCode(code) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ code: cleanReferralCode(code), savedAt: Date.now() }))
  } catch {
    // Storage unavailable: the code can still be typed in
  }
}

export function readReferralCode() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
    return saved && Date.now() - saved.savedAt < MAX_AGE_MS ? cleanReferralCode(saved.code) : ''
  } catch {
    return ''
  }
}

export function clearReferralCode() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Nothing to clear
  }
}
