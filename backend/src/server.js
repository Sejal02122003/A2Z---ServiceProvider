import './config/env.js'
import http from 'http'
import app from './app.js'
import { connectDb } from './config/db.js'
import { initSocket } from './socket.js'
import { initBroadcastCron } from './cron/broadcastCron.js'
import { initSubscriptionRefundCron } from './cron/subscriptionRefund.js'
import { initRewardReconciliationCron } from './cron/rewardReconciliationCron.js'
import { initBookingReminderCron } from './cron/bookingReminderCron.js'
import { initPenaltyCron } from './cron/penaltyCron.js'
import { initReferralCron } from './cron/referralCron.js'

const port = Number(process.env.PORT) || 5005

async function main() {
  await connectDb()
  
  const server = http.createServer(app)
  initSocket(server)
  console.log('Cron jobs initialized')
  initBroadcastCron()
  initSubscriptionRefundCron()
  initRewardReconciliationCron()
  initBookingReminderCron()
  initPenaltyCron()
  initReferralCron()

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n[FATAL] Port ${port} is already in use.`)
      if (port === 5000) {
        console.error(`Note: On macOS, port 5000 is used by AirPlay Receiver (ControlCenter).`)
        console.error(`Turn off 'AirPlay Receiver' in System Settings > AirDrop & AirPlay or set PORT=5005 in .env.\n`)
      }
    } else {
      console.error('[FATAL] Server error:', err)
    }
    process.exit(1)
  })

  server.listen(port, '0.0.0.0', () => {
    console.log(`A2Z API listening on :${port}`)
  })
}

// Graceful handling of transient network/DNS drops to prevent nodemon from crashing
process.on('unhandledRejection', (reason) => {
  const msg = reason?.message || String(reason || '')
  if (reason?.name === 'MongoNetworkError' || msg.includes('ENOTFOUND') || msg.includes('topology was destroyed')) {
    console.warn('[MongoDB Network Warning] Transient DNS or connection interruption:', msg)
    return
  }
  console.error('[UNHANDLED REJECTION]:', reason)
})

process.on('uncaughtException', (err) => {
  const msg = err?.message || String(err || '')
  if (err?.name === 'MongoNetworkError' || err?.code === 'ENOTFOUND' || msg.includes('ENOTFOUND')) {
    console.warn('[MongoDB Network Warning] Transient DNS or connection interruption:', msg)
    return
  }
  console.error('[UNCAUGHT EXCEPTION]:', err)
  process.exit(1)
})

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

