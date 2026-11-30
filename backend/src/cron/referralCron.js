import { reconcileReferrals } from '../services/referralService.js'

const INTERVAL_MS = 10 * 60 * 1000
let intervalId = null
let running = false

async function run() {
  if (running) return
  running = true
  try {
    await reconcileReferrals()
  } catch (err) {
    console.error('[CRON_REFERRAL_ERR]', err.message)
  } finally {
    running = false
  }
}

export function initReferralCron() {
  if (intervalId) clearInterval(intervalId)
  setTimeout(run, 45000)
  intervalId = setInterval(run, INTERVAL_MS)
  console.log('[CRON] Referral reconciliation cron initialized (interval: 10m)')
}
