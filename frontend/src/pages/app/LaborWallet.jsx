import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion, AnimatePresence } from 'framer-motion'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CreditCard,
  IndianRupee,
  Loader2,
  Wallet,
  Info,
  History,
  ShieldAlert,
  ArrowDownLeft,
  ArrowUpRight,
  Gift,
  PlusCircle,
  X,
  Lock,
  Receipt,
  Sparkles,
  QrCode,
  Upload,
  ShieldCheck,
  MessageSquare,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth.js'
import { walletsApi } from '../../api/walletsApi.js'
import { walletEligibilityApi } from '../../api/walletEligibilityApi.js'
import { paymentsApi } from '../../api/paymentsApi.js'
import { adminQrPaymentsApi } from '../../api/adminQrPaymentsApi.js'
import { ApiError } from '../../api/http.js'
import { AppStackScreenHeader } from '../../components/app/AppStackScreenHeader.jsx'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'
import { ProviderQRPaymentModal } from '../../components/app/ProviderQRPaymentModal.jsx'
import { useSocket } from '../../context/SocketContext.jsx'

function formatInr(amount) {
  return `₹${Number(amount || 0).toLocaleString('en-IN')}`
}

function formatDate(dateStr) {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function loadRazorpay() {
  return new Promise((resolve) => {
    if (window.Razorpay) { resolve(true); return }
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.onload = () => resolve(true)
    script.onerror = () => resolve(false)
    document.body.appendChild(script)
  })
}

const QUICK_AMOUNTS = [200, 500, 1000, 2000]

export function LaborWallet() {
  const { user } = useAuth()
  const socket = useSocket()
  const reduce = useReducedMotion()
  const [wallet, setWallet] = useState(null)
  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Top Up Modal State (Online Gateway)
  const [showTopUpModal, setShowTopUpModal] = useState(false)
  const [topUpAmount, setTopUpAmount] = useState('500')
  const [recharging, setRecharging] = useState(false)
  const [topUpError, setTopUpError] = useState('')
  const [topUpSuccess, setTopUpSuccess] = useState('')

  // UPI QR Payment Modal State
  const [showQrModal, setShowQrModal] = useState(false)
  const [qrModalPurpose, setQrModalPurpose] = useState('WALLET_TOPUP')
  const [qrModalAmount, setQrModalAmount] = useState(500)
  const [qrModalAllowCustom, setQrModalAllowCustom] = useState(true)
  const [qrResubmitPayment, setQrResubmitPayment] = useState(null)

  // QR Payment Submissions History
  const [qrPayments, setQrPayments] = useState([])
  const [loadingQrPayments, setLoadingQrPayments] = useState(false)
  const [activeTab, setActiveTab] = useState('ledger') // 'ledger' | 'qr_submissions'

  // Clear Dues State
  const [clearing, setClearing] = useState(false)
  const [clearError, setClearError] = useState('')
  const [clearSuccess, setClearSuccess] = useState(false)

  // Selected Transaction for Details Modal / Popover
  const [selectedTx, setSelectedTx] = useState(null)
  const [eligibility, setEligibility] = useState(null)

  const fetchWalletData = useCallback(async () => {
    try {
      const [walletRes, txRes, eligRes] = await Promise.all([
        walletsApi.getMyWallet(),
        walletsApi.getMyTransactions().catch(() => ({ data: { transactions: [] } })),
        walletEligibilityApi.getProviderEligibility().catch(() => null),
      ])
      setWallet(walletRes.data?.wallet || {})
      setTransactions(txRes.data?.transactions || [])
      if (eligRes?.data) {
        setEligibility(eligRes.data)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load wallet')
    }
  }, [])

  const fetchQrPayments = useCallback(async () => {
    try {
      setLoadingQrPayments(true)
      const [qrRes, rechargeRes] = await Promise.all([
        adminQrPaymentsApi.fetchMyProviderPayments().catch(() => ({ data: { payments: [] } })),
        walletsApi.getMyRechargeRequests().catch(() => ({ data: { requests: [] } })),
      ])

      const providerPayments = (qrRes.data?.payments || []).map((p) => ({
        ...p,
        itemType: 'provider_payment',
        adminRemarks: p.adminRemarks || p.paymentVerificationDetails?.notes || '',
        notes: p.notes || p.userRemarks || '',
      }))

      const unifiedRecharges = (rechargeRes.data?.requests || []).map((r) => ({
        _id: r._id,
        amount: r.amount,
        status: String(r.status).toLowerCase(),
        purpose: 'WALLET_TOPUP',
        utr: r.utrNumber,
        receiptUrl: r.paymentScreenshot,
        createdAt: r.createdAt,
        rejectionReason: r.rejectionReason,
        adminRemarks: r.adminRemarks || '',
        notes: r.notes || r.userRemarks || '',
        financialActionDetails: r.financialActionDetails,
        itemType: 'recharge_request',
      }))

      const combined = [...unifiedRecharges, ...providerPayments].sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
      )
      setQrPayments(combined)
    } catch {
      // safe fallback
    } finally {
      setLoadingQrPayments(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)

    Promise.all([
      fetchWalletData(),
      fetchQrPayments(),
    ]).finally(() => {
      if (!cancelled) setLoading(false)
    })

    return () => { cancelled = true }
  }, [fetchWalletData, fetchQrPayments])

  // Real-time synchronization via Socket.IO
  useEffect(() => {
    if (!socket) return

    const handlePaymentUpdate = (payload) => {
      console.log('[Socket] Provider PAYMENT_STATUS_UPDATE / PAYMENT_VERIFIED received:', payload)
      fetchWalletData()
      fetchQrPayments()
    }

    socket.on('PAYMENT_STATUS_UPDATE', handlePaymentUpdate)
    socket.on('PAYMENT_VERIFIED', handlePaymentUpdate)

    return () => {
      socket.off('PAYMENT_STATUS_UPDATE', handlePaymentUpdate)
      socket.off('PAYMENT_VERIFIED', handlePaymentUpdate)
    }
  }, [socket, fetchWalletData, fetchQrPayments])

  // Refresh on window focus / app returned to foreground
  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'visible') {
        fetchWalletData()
        fetchQrPayments()
      }
    }
    window.addEventListener('focus', handleVisibility)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', handleVisibility)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [fetchWalletData, fetchQrPayments])

  const handleTopUp = async () => {
    const num = Number(topUpAmount)
    if (isNaN(num) || num < 1) {
      setTopUpError('Please enter a valid amount of at least ₹1')
      return
    }

    setRecharging(true)
    setTopUpError('')
    setTopUpSuccess('')

    try {
      const razorpayLoaded = await loadRazorpay()
      if (!razorpayLoaded) {
        setTopUpError('Payment gateway SDK failed to load. Please check your internet connection.')
        setRecharging(false)
        return
      }

      const payRes = await paymentsApi.initPayment({
        amount: num,
        purpose: 'WALLET_TOPUP',
      })

      const order = payRes.data?.order
      if (!order) {
        throw new Error('Could not create payment order')
      }

      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_8sYbzHWidwe5Zw',
        amount: order.amount,
        currency: order.currency || 'INR',
        order_id: order.id,
        name: 'A2Z Service Provider',
        description: `Wallet Top-up ₹${num}`,
        prefill: {
          name: user?.fullName || '',
          email: user?.email || '',
          contact: user?.phone ? String(user.phone).replace(/\D/g, '').slice(-10) : '',
        },
        handler: async function (response) {
          try {
            await paymentsApi.verifyPayment({
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            })
            setTopUpSuccess(`₹${num} added to your wallet!`)
            setShowTopUpModal(false)
            fetchWalletData()
          } catch (err) {
            setTopUpError(err?.message || 'Payment verification failed. Please contact support.')
          } finally {
            setRecharging(false)
          }
        },
        modal: {
          backdropclose: false,
          escape: false,
          handleback: true,
          confirm_close: true,
          ondismiss: () => {
            setRecharging(false)
          },
        },
        retry: {
          enabled: true,
          max_count: 3,
        },
        send_sms_hash: true,
        theme: { color: '#015F6C' },
      }

      const rzp = new window.Razorpay(options)
      rzp.on('payment.failed', function (resp) {
        setTopUpError(resp.error?.description || 'Payment failed. Please try again.')
        setRecharging(false)
      })
      rzp.open()
    } catch (err) {
      setTopUpError(err instanceof ApiError ? err.message : err.message || 'Failed to initialize recharge')
      setRecharging(false)
    }
  }

  const handleClearDues = useCallback(async () => {
    if (!wallet || (wallet.adminBalance || 0) <= 0) return
    setClearing(true)
    setClearError('')

    try {
      const razorpayLoaded = await loadRazorpay()
      if (!razorpayLoaded) {
        setClearError('Payment gateway failed to load. Please check your connection.')
        setClearing(false)
        return
      }

      const payRes = await paymentsApi.initPayment({
        amount: wallet.adminBalance,
        purpose: 'WALLET_CLEARANCE',
      })

      const order = payRes.data?.order
      if (!order) throw new Error('Payment initialization failed')

      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || 'rzp_test_8sYbzHWidwe5Zw',
        amount: order.amount,
        currency: order.currency || 'INR',
        order_id: order.id,
        name: 'A2Z Service Provider',
        description: 'Clear wallet dues',
        prefill: {
          name: user?.fullName || '',
          email: user?.email || '',
          contact: user?.phone ? String(user.phone).replace(/\D/g, '').slice(-10) : '',
        },
        handler: async function (response) {
          try {
            await paymentsApi.verifyPayment({
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            })
            setClearSuccess(true)
            fetchWalletData()
            setTimeout(() => setClearSuccess(false), 4000)
          } catch {
            setClearError('Payment verification failed. Contact support.')
          } finally {
            setClearing(false)
          }
        },
        modal: {
          backdropclose: false,
          escape: false,
          handleback: true,
          confirm_close: true,
          ondismiss: () => {
            setClearing(false)
          },
        },
        retry: {
          enabled: true,
          max_count: 3,
        },
        send_sms_hash: true,
        theme: { color: '#015F6C' },
      }

      const rzp = new window.Razorpay(options)
      rzp.on('payment.failed', function (resp) {
        setClearError(resp.error?.description || 'Payment failed.')
        setClearing(false)
      })
      rzp.open()
    } catch (err) {
      setClearError(err instanceof ApiError ? err.message : err.message || 'Payment failed')
      setClearing(false)
    }
  }, [wallet, user, fetchWalletData])

  if (loading) {
    return (
      <div className="space-y-4">
        <AppStackScreenHeader title="Service Provider Wallet" backTo="/serviceprovider" />
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-brand" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-4">
        <AppStackScreenHeader title="Service Provider Wallet" backTo="/serviceprovider" />
        <GlassPanel className="p-6 text-center">
          <p className="text-sm font-semibold text-rose-700">{error}</p>
        </GlassPanel>
      </div>
    )
  }

  const minRequired = eligibility?.minimumWalletBalance ?? (wallet?.minimumRequiredBalance || 300)
  const reservedCharges = minRequired || 300
  const currentBalance = wallet?.currentBalance ?? (wallet?.selfBalance || 0)
  const availableBalance = wallet?.availableBalance !== undefined
    ? wallet.availableBalance
    : Math.max(0, currentBalance - reservedCharges)
  const adminBalance = wallet?.adminBalance || 0
  const commissionPercentage = eligibility?.commissionPercentage ?? (wallet?.commissionPercentage || 25)
  const isEligible = eligibility ? eligibility.eligible : (currentBalance >= minRequired)
  const shortageAmount = Math.max(0, minRequired - currentBalance)

  return (
    <div className="space-y-4 pb-8">
      <AppStackScreenHeader title="Service Provider Wallet" backTo="/serviceprovider" />

      {/* Main Available Balance Hero Card */}
      <motion.div
        initial={reduce ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#012227] via-[#014852] to-[#015F6C] p-6 text-white shadow-xl shadow-[#012227]/25"
      >
        <div className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-[#01C7D0]/20 blur-3xl" />
        <div className="pointer-events-none absolute -left-12 -bottom-12 h-44 w-44 rounded-full bg-[#015F6C]/30 blur-3xl" />

        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 backdrop-blur-md">
              <Wallet className="h-4 w-4 text-[#01C7D0]" />
            </span>
            <span className="text-xs font-bold uppercase tracking-wider text-teal-100/90">Available to Accept Jobs</span>
          </div>
          <div className="flex items-center gap-2">
            {isEligible ? (
              <span className="rounded-full bg-emerald-500/25 border border-emerald-400/40 px-2.5 py-1 text-[11px] font-bold text-emerald-100 backdrop-blur-md flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3 text-emerald-300" /> Eligible
              </span>
            ) : (
              <span className="rounded-full bg-amber-500/30 border border-amber-300/50 px-2.5 py-1 text-[11px] font-bold text-amber-200 backdrop-blur-md flex items-center gap-1 animate-pulse">
                <AlertTriangle className="h-3 w-3 text-amber-300" /> Low Balance
              </span>
            )}
          </div>
        </div>

        <div className="mt-4">
          <p className="text-3xl sm:text-4xl font-black tracking-tight text-white">{formatInr(availableBalance)}</p>
          <p className="mt-1 text-xs text-teal-100/80">
            Booking acceptance rule: Available balance must be ≥ Booking amount
          </p>
        </div>

        {/* Action button inside Hero */}
        <div className="mt-5 flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={() => {
              setQrModalPurpose('WALLET_TOPUP')
              setQrModalAmount(shortageAmount > 0 ? Math.max(300, shortageAmount) : 500)
              setQrModalAllowCustom(true)
              setQrResubmitPayment(null)
              setShowQrModal(true)
            }}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#01C7D0] py-3 text-xs sm:text-sm font-extrabold text-[#263238] shadow-md shadow-[#01C7D0]/30 transition hover:bg-[#00b2bb] active:scale-[0.98]"
          >
            <QrCode className="h-4 w-4" />
            Scan UPI QR to Recharge (0% Fee)
          </button>
          <button
            type="button"
            onClick={() => setShowTopUpModal(true)}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-white/15 px-4 py-3 text-xs font-bold text-white hover:bg-white/25 active:scale-[0.98] transition"
          >
            <CreditCard className="h-4 w-4" />
            Cards / Netbanking
          </button>
        </div>
      </motion.div>

      {/* Low Balance Alert Banner */}
      {!isEligible && (
        <motion.div
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          className="flex items-start gap-3 rounded-2xl border border-amber-300/80 bg-amber-50 p-4 shadow-sm"
        >
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <h4 className="text-xs font-extrabold uppercase tracking-wide text-amber-900">Low Wallet Balance Alert</h4>
            <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
              Your available balance ({formatInr(availableBalance)}) is below the required minimum baseline ({formatInr(minRequired)}). Shortage: <strong className="font-extrabold text-amber-950">{formatInr(shortageAmount)}</strong>. Recharge your wallet to continue accepting bookings.
            </p>
            <button
              onClick={() => {
                setQrModalPurpose('WALLET_TOPUP')
                setQrModalAmount(Math.max(300, shortageAmount))
                setQrModalAllowCustom(true)
                setShowQrModal(true)
              }}
              className="mt-2 text-xs font-bold text-amber-900 underline underline-offset-2 hover:text-amber-950 flex items-center gap-1"
            >
              <QrCode className="h-3.5 w-3.5" /> Recharge now via UPI QR (min ₹{Math.max(300, shortageAmount)}) &rarr;
            </button>
          </div>
        </motion.div>
      )}

      {/* Secondary Balance Breakdown Cards */}
      <div className="grid grid-cols-2 gap-3">
        {/* Total / Ledger Balance */}
        <GlassPanel className="p-4 border-slate-200/70">
          <div className="flex items-center gap-1.5 text-slate-500">
            <ArrowDownLeft className="h-3.5 w-3.5 text-emerald-600" />
            <p className="text-[11px] font-bold uppercase tracking-wider">Total Balance</p>
          </div>
          <p className="mt-1.5 text-xl font-extrabold text-slate-900">{formatInr(currentBalance)}</p>
          <p className="mt-0.5 text-[10px] text-slate-400">Total deposited & earned</p>
        </GlassPanel>

        {/* Reserved Charges (₹300 for all providers) */}
        <GlassPanel className="p-4 border-slate-200/70">
          <div className="flex items-center gap-1.5 text-slate-500">
            <Lock className="h-3.5 w-3.5 text-blue-600" />
            <p className="text-[11px] font-bold uppercase tracking-wider">Reserved Charges</p>
          </div>
          <p className="mt-1.5 text-xl font-extrabold text-blue-700">{formatInr(reservedCharges)}</p>
          <p className="mt-0.5 text-[10px] text-slate-400">Held for active accepted jobs</p>
        </GlassPanel>
      </div>

      {/* Outstanding Dues (if any) */}
      {adminBalance > 0 && (
        <GlassPanel className="p-4 border-rose-200 bg-rose-50/40">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-rose-700 font-bold text-xs">
                <AlertTriangle className="h-4 w-4" />
                <span>Outstanding Platform Dues</span>
              </div>
              <p className="mt-1 text-2xl font-black text-rose-800">{formatInr(adminBalance)}</p>
              <p className="text-[11px] text-rose-600">Pending recovery from previous cash jobs</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setQrModalPurpose('WALLET_CLEARANCE')
                  setQrModalAmount(adminBalance)
                  setQrModalAllowCustom(false)
                  setQrResubmitPayment(null)
                  setShowQrModal(true)
                }}
                className="rounded-xl bg-[#015F6C] px-3.5 py-2.5 text-xs font-black text-white shadow-md hover:bg-[#014d57] active:scale-[0.98] transition flex items-center gap-1.5"
              >
                <QrCode className="h-4 w-4" /> Pay via UPI QR
              </button>
              <button
                disabled={clearing}
                onClick={handleClearDues}
                className="rounded-xl bg-white border border-rose-300 px-3 py-2.5 text-xs font-bold text-rose-800 hover:bg-rose-50 active:scale-[0.98] disabled:opacity-50"
              >
                {clearing ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Gateway'}
              </button>
            </div>
          </div>
        </GlassPanel>
      )}

      {/* How Cash Booking Settlement Works Card */}
      <GlassPanel className="p-4 border-slate-200/70">
        <div className="flex items-center gap-2 mb-2">
          <Info className="h-4 w-4 text-cyan-600" />
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">Cash Booking Settlement Rules</h3>
        </div>
        <div className="space-y-1.5 text-xs text-slate-600 leading-relaxed">
          <p className="flex items-start gap-1.5">
            <span className="font-bold text-slate-800">• Cash Retention:</span> You receive and retain the 100% cash paid directly by the customer.
          </p>
          <p className="flex items-start gap-1.5">
            <span className="font-bold text-slate-800">• A2Z Recovery:</span> Only applicable platform fee, commission & GST are deducted from your wallet upon completion.
          </p>
          <p className="flex items-start gap-1.5">
            <span className="font-bold text-slate-800">• Eligibility:</span> You must maintain an available balance at least equal to the job amount to accept new jobs.
          </p>
        </div>
      </GlassPanel>

      {/* Penalties & Disputes Shortcut */}
      <Link
        to="/serviceprovider/penalties"
        className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-600 border border-rose-100">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-900">Late Fees & Penalties</p>
            <p className="text-[11px] text-slate-500">Review deductions or raise a dispute</p>
          </div>
        </div>
        <span className="text-xs font-bold text-slate-400">&rarr;</span>
      </Link>

      <Link
        to="/serviceprovider/refer"
        className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4 transition-all hover:border-slate-300 hover:shadow-sm"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100">
            <Gift className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-900">Refer & Earn</p>
            <p className="text-[11px] text-slate-500">Get wallet rewards when your referrals complete orders</p>
          </div>
        </div>
        <span className="text-xs font-bold text-slate-400">&rarr;</span>
      </Link>

      {/* Transaction History & QR Submissions Section */}
      <section className="space-y-3 pt-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-2xl border border-slate-200">
            <button
              type="button"
              onClick={() => setActiveTab('ledger')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition ${
                activeTab === 'ledger'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              Wallet Ledger ({transactions.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('qr_submissions')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition ${
                activeTab === 'qr_submissions'
                  ? 'bg-white text-[#015F6C] shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              UPI QR Submissions ({qrPayments.length})
            </button>
          </div>
        </div>

        {activeTab === 'ledger' && (
          <div>

        {transactions.length === 0 ? (
          <GlassPanel className="p-8 text-center border-dashed border-slate-200">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 mb-3">
              <History className="h-6 w-6" />
            </div>
            <p className="text-sm font-bold text-slate-700">No Transactions Yet</p>
            <p className="text-xs text-slate-400 mt-1">
              Your wallet recharges, booking fee deductions, and payouts will appear here.
            </p>
          </GlassPanel>
        ) : (
          <div className="space-y-2.5">
            {transactions.map((tx) => {
              const isSettlement = tx.context === 'CASH_BOOKING_SETTLEMENT' || tx.context === 'BOOKING_COMMISSION_SETTLEMENT'
              const isHold = tx.type === 'HOLD' || tx.context === 'BOOKING_COMMISSION_RESERVE'
              const isRelease = tx.type === 'RELEASE' || tx.context === 'BOOKING_COMMISSION_RELEASE'
              const isRecharge = tx.context === 'WALLET_RECHARGE'
              const isPenalty = tx.context === 'PENALTY'
              const isPayout = tx.context === 'PAYOUT'
              const isClearance = tx.context === 'CLEARANCE'
              const isReversal = tx.context === 'REVERSAL'
              const isCredit = tx.type === 'CREDIT'

              let badgeText = tx.context || tx.type
              let badgeStyle = 'bg-slate-100 text-slate-700 border-slate-200'
              let amountColor = isCredit ? 'text-emerald-600' : 'text-slate-900'
              let prefix = isCredit ? '+' : '-'

              if (isHold) {
                badgeText = 'Commission Hold'
                badgeStyle = 'bg-amber-50 text-amber-800 border-amber-200'
                amountColor = 'text-amber-800'
                prefix = '🔒 '
              } else if (isRelease) {
                badgeText = 'Hold Released'
                badgeStyle = 'bg-teal-50 text-teal-700 border-teal-200'
                amountColor = 'text-teal-700'
                prefix = '🔓 +'
              } else if (isSettlement) {
                badgeText = tx.context === 'BOOKING_COMMISSION_SETTLEMENT' ? 'Commission Settled' : 'Cash Settlement'
                badgeStyle = 'bg-blue-50 text-blue-700 border-blue-200'
                amountColor = 'text-blue-700'
                prefix = '-'
              } else if (isRecharge) {
                badgeText = 'Wallet Recharge'
                badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200'
              } else if (isPenalty) {
                badgeText = 'Penalty'
                badgeStyle = 'bg-rose-50 text-rose-700 border-rose-200'
                amountColor = 'text-rose-600'
              } else if (isPayout) {
                badgeText = 'Online Payout'
                badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200'
              } else if (isReversal) {
                badgeText = 'Reversal Refund'
                badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200'
              } else if (tx.context === 'REFERRAL_BONUS') {
                badgeText = 'Referral Reward'
                badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200'
              } else if (tx.context === 'REFERRAL_REVERSAL') {
                badgeText = 'Referral Reversal'
                badgeStyle = 'bg-rose-50 text-rose-700 border-rose-200'
                amountColor = 'text-rose-600'
              }

              const breakdown = tx.chargesBreakdown

              return (
                <GlassPanel
                  key={tx._id}
                  onClick={() => setSelectedTx(selectedTx?._id === tx._id ? null : tx)}
                  className={`p-3.5 border transition-all cursor-pointer hover:border-slate-300 ${
                    isHold ? 'border-amber-200/80 bg-amber-50/15' : isSettlement ? 'border-blue-100 bg-blue-50/10' : 'border-slate-200/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${badgeStyle}`}>
                        {isHold ? (
                          <Lock className="h-4 w-4 text-amber-700" />
                        ) : isRelease ? (
                          <ArrowDownLeft className="h-4 w-4 text-teal-600" />
                        ) : isCredit ? (
                          <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <ArrowUpRight className="h-4 w-4 text-slate-700" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-xs font-bold text-slate-900">
                            {isHold
                              ? 'Booking Commission Hold'
                              : isRelease
                              ? 'Commission Hold Released'
                              : isSettlement
                              ? (tx.context === 'BOOKING_COMMISSION_SETTLEMENT' ? 'Booking Commission Settled' : 'Job Recovery Deduction')
                              : isRecharge
                              ? 'Wallet Top-up'
                              : isPenalty
                              ? 'Penalty Deduction'
                              : isPayout
                              ? 'Booking Payout'
                              : isReversal
                              ? 'Settlement Reversal'
                              : tx.context === 'REFERRAL_BONUS'
                              ? 'Referral Reward'
                              : tx.context === 'REFERRAL_REVERSAL'
                              ? 'Referral Reward Reversed'
                              : `${tx.context || 'Transaction'}`}
                          </p>
                          <span className={`inline-flex rounded-md border px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider ${badgeStyle}`}>
                            {badgeText}
                          </span>
                        </div>

                        {tx.description && (
                          <p className="mt-0.5 text-xs text-slate-600 leading-snug line-clamp-2">
                            {tx.description}
                          </p>
                        )}

                        {/* Admin Remark if present */}
                        {tx.metadata?.adminRemarks && (
                          <div className="mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[10px] text-emerald-900 font-medium">
                            <MessageSquare className="h-3 w-3 text-emerald-600 shrink-0" />
                            <span className="font-bold text-emerald-800">Admin Remark:</span>
                            <span>{tx.metadata.adminRemarks}</span>
                          </div>
                        )}

                        {/* Commission Snapshot or Charges Breakdown Pill */}
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                          {tx.commissionPercentageSnapshot != null && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 border border-slate-200">
                              Comm Snapshot: {tx.commissionPercentageSnapshot}%
                            </span>
                          )}
                          {tx.minimumBalanceSnapshot != null && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 border border-slate-200">
                              Min Req: ₹{tx.minimumBalanceSnapshot}
                            </span>
                          )}
                          {isSettlement && breakdown && breakdown.commission > 0 && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 border border-slate-200">
                              Comm: ₹{breakdown.commission}
                            </span>
                          )}
                          {isSettlement && breakdown && breakdown.platformFee > 0 && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 border border-slate-200">
                              Fee: ₹{breakdown.platformFee}
                            </span>
                          )}
                          {isSettlement && breakdown && breakdown.gst > 0 && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 border border-slate-200">
                              GST: ₹{breakdown.gst}
                            </span>
                          )}
                        </div>

                        <p className="mt-1 text-[10px] font-medium text-slate-400">
                          {formatDate(tx.createdAt)} {tx.transactionId ? `• ID: ${tx.transactionId}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <p className={`text-sm font-black tabular-nums ${amountColor}`}>
                        {prefix}{formatInr(tx.amount)}
                      </p>
                      <span className={`text-[10px] font-semibold uppercase ${tx.status === 'COMPLETED' ? 'text-emerald-600' : tx.status === 'PARTIAL' ? 'text-amber-600' : 'text-slate-400'}`}>
                        {tx.status || 'COMPLETED'}
                      </span>
                    </div>
                  </div>
                </GlassPanel>
              )
            })}
          </div>
        )}
          </div>
        )}

        {/* TAB 2: UPI QR SUBMISSIONS */}
        {activeTab === 'qr_submissions' && (
          <div className="space-y-3">
            {loadingQrPayments ? (
              <GlassPanel className="p-8 text-center">
                <Loader2 className="h-6 w-6 animate-spin mx-auto text-[#015F6C] mb-2" />
                <p className="text-xs text-slate-500 font-medium">Loading your payment submissions...</p>
              </GlassPanel>
            ) : qrPayments.length === 0 ? (
              <GlassPanel className="p-8 text-center border-dashed border-slate-200">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 text-[#015F6C] mb-3">
                  <QrCode className="h-6 w-6" />
                </div>
                <p className="text-sm font-bold text-slate-800">No UPI QR Payments Yet</p>
                <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                  When you make payments via official Admin UPI QR, your submissions and review status will appear here.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setQrModalPurpose('WALLET_TOPUP')
                    setQrModalAmount(500)
                    setQrModalAllowCustom(true)
                    setShowQrModal(true)
                  }}
                  className="mt-4 px-4 py-2 bg-[#015F6C] text-white rounded-xl text-xs font-bold shadow-xs hover:bg-[#014d57]"
                >
                  Make a UPI Payment
                </button>
              </GlassPanel>
            ) : (
              <div className="space-y-2.5">
                {qrPayments.map((p) => {
                  const isApproved = p.status === 'approved'
                  const isRejected = p.status === 'rejected'

                  return (
                    <GlassPanel
                      key={p._id}
                      className={`p-4 border transition-all ${
                        isApproved
                          ? 'border-emerald-200 bg-emerald-50/20'
                          : isRejected
                          ? 'border-rose-200 bg-rose-50/20'
                          : 'border-slate-200/80 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-extrabold text-sm text-slate-900">
                              {formatInr(p.amount)}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                                isApproved
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : isRejected
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {isApproved ? 'Approved & Credited' : isRejected ? 'Rejected' : 'Under Review'}
                            </span>
                          </div>

                          <p className="text-xs font-semibold text-slate-600 mt-1">
                            Purpose:{' '}
                            <span className="font-bold text-slate-800">
                              {p.purpose === 'WALLET_TOPUP'
                                ? 'Wallet Recharge'
                                : p.purpose === 'WALLET_CLEARANCE'
                                ? 'Commission Clearance'
                                : p.purpose}
                            </span>
                          </p>

                          {p.utr && (
                            <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                              UTR: <span className="font-bold text-slate-700">{p.utr}</span>
                            </p>
                          )}

                          {/* Provider's own note / remarks */}
                          {(p.notes || p.userRemarks) && (
                            <p className="text-[11px] text-slate-500 mt-1 flex items-start gap-1">
                              <span className="font-semibold text-slate-600 shrink-0">Your Note:</span>
                              <span className="text-slate-700 italic">"{p.notes || p.userRemarks}"</span>
                            </p>
                          )}

                          <p className="text-[10px] text-slate-400 mt-1">
                            Submitted: {formatDate(p.createdAt)}
                          </p>

                          {/* Rejection notice + resubmit action */}
                          {isRejected && (
                            <div className="mt-2.5 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs space-y-1.5">
                              <p className="font-bold flex items-center gap-1">
                                <AlertTriangle className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                                Rejection Reason:
                              </p>
                              <p className="text-[11px] text-rose-800">{p.rejectionReason || 'Details could not be verified'}</p>
                              {p.adminRemarks && p.adminRemarks !== p.rejectionReason && (
                                <p className="text-[10px] text-rose-700">Admin Remark: {p.adminRemarks}</p>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setQrResubmitPayment(p)
                                  setQrModalPurpose(p.purpose)
                                  setQrModalAmount(p.amount)
                                  setQrModalAllowCustom(false)
                                  setShowQrModal(true)
                                }}
                                className="mt-1 px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-xs transition"
                              >
                                Correct & Resubmit Details &rarr;
                              </button>
                            </div>
                          )}

                          {/* Approved / Recharged successfully notice with Admin Remark */}
                          {isApproved && (
                            <div className="mt-2.5 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs space-y-1.5">
                              <p className="font-bold flex items-center gap-1.5 text-emerald-800">
                                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                                Recharge Approved & Credited
                              </p>
                              {(p.adminRemarks || p.paymentVerificationDetails?.notes) && (
                                <div className="p-2 rounded-lg bg-white/90 border border-emerald-200 text-[11px] text-emerald-900 flex items-start gap-1.5">
                                  <MessageSquare className="h-3.5 w-3.5 text-emerald-700 mt-0.5 shrink-0" />
                                  <div>
                                    <span className="font-bold text-emerald-850">Admin Remark: </span>
                                    <span className="font-medium text-slate-800">{p.adminRemarks || p.paymentVerificationDetails?.notes}</span>
                                  </div>
                                </div>
                              )}
                              {p.financialActionDetails?.balanceAfter !== undefined && (
                                <p className="text-[10px] font-semibold text-emerald-700 pl-5">
                                  Updated Wallet Balance: {formatInr(p.financialActionDetails.balanceAfter)}
                                </p>
                              )}
                            </div>
                          )}
                        </div>

                        {p.receiptUrl && (
                          <a
                            href={p.receiptUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-12 h-12 rounded-xl overflow-hidden border border-slate-200 shrink-0 bg-slate-100 flex items-center justify-center hover:opacity-80 transition"
                            title="View Receipt"
                          >
                            <img src={p.receiptUrl} alt="Receipt" className="w-full h-full object-cover" />
                          </a>
                        )}
                      </div>
                    </GlassPanel>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Top-up Modal */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {showTopUpModal && (
              <div 
                onClick={() => setShowTopUpModal(false)}
                className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-md overflow-y-auto"
              >
            <motion.div
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.92, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.92, y: 15 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="w-full max-w-md rounded-3xl bg-white p-5 sm:p-6 shadow-2xl my-auto border border-slate-100 max-h-[90vh] flex flex-col overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-4 border-b border-slate-100 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-50 text-cyan-700">
                    <PlusCircle className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-slate-900 text-base">Recharge Wallet</h3>
                    <p className="text-[11px] font-medium text-slate-500">Instant UPI & Online Payment</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowTopUpModal(false)}
                  className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition active:scale-95"
                  aria-label="Close"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* UPI QR Quick Option */}
              <div className="mt-4 p-3.5 rounded-2xl bg-teal-50 border border-teal-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <QrCode className="h-6 w-6 text-[#015F6C] shrink-0" />
                  <div>
                    <p className="text-xs font-black text-slate-900">Scan Official UPI QR</p>
                    <p className="text-[10px] text-teal-800 font-medium">0% transaction charge • Instant scan</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowTopUpModal(false)
                    setQrModalPurpose('WALLET_TOPUP')
                    setQrModalAmount(Number(topUpAmount) || 500)
                    setQrModalAllowCustom(true)
                    setQrResubmitPayment(null)
                    setShowQrModal(true)
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[#015F6C] hover:bg-[#014d57] text-white text-xs font-black shadow-xs transition"
                >
                  Use UPI QR
                </button>
              </div>

              <div className="py-4 space-y-4.5">
                <div>
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Or Enter Amount for Online Gateway (₹)
                  </label>
                  <div className="relative mt-2">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-bold text-slate-400">₹</span>
                    <input
                      type="number"
                      min="1"
                      value={topUpAmount}
                      onChange={(e) => setTopUpAmount(e.target.value)}
                      placeholder="500"
                      className="w-full rounded-2xl border-2 border-slate-200 bg-slate-50 py-3.5 pl-10 pr-4 text-2xl font-black text-slate-900 outline-none transition focus:border-cyan-500 focus:bg-white focus:ring-4 focus:ring-cyan-500/10"
                    />
                  </div>
                </div>

                {/* Quick select buttons */}
                <div>
                  <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">Quick amounts</p>
                  <div className="grid grid-cols-4 gap-2">
                    {QUICK_AMOUNTS.map((amt) => {
                      const isSelected = topUpAmount === String(amt)
                      return (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setTopUpAmount(String(amt))}
                          className={`rounded-xl border py-2.5 text-xs font-black transition active:scale-95 ${
                            isSelected
                              ? 'border-cyan-500 bg-cyan-50 text-cyan-800 ring-2 ring-cyan-500/20 shadow-sm'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          ₹{amt}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {topUpError && (
                  <p className="rounded-xl bg-rose-50 p-3 text-xs font-semibold text-rose-700 border border-rose-200">
                    {topUpError}
                  </p>
                )}

                <div className="pt-2">
                  <button
                    disabled={recharging || !topUpAmount || Number(topUpAmount) <= 0}
                    onClick={handleTopUp}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl bg-cyan-500 py-4 text-base font-black text-slate-950 shadow-lg shadow-cyan-500/25 transition hover:bg-cyan-400 active:scale-[0.98] disabled:opacity-50"
                  >
                    {recharging ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <>
                        <CreditCard className="h-5 w-5" />
                        Pay Online ₹{topUpAmount || 0}
                      </>
                    )}
                  </button>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-2.5 text-center">
                  <p className="text-[11px] text-slate-600 font-medium">
                    Mobile App me Netbanking ya UPI open hone me problem ho toh{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setShowTopUpModal(false)
                        setQrModalPurpose('WALLET_TOPUP')
                        setQrModalAmount(Number(topUpAmount) || 500)
                        setQrModalAllowCustom(true)
                        setShowQrModal(true)
                      }}
                      className="text-teal-700 font-bold underline hover:text-teal-900"
                    >
                      Official UPI QR Scan
                    </button>{' '}
                    se instant recharge karein.
                  </p>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )}

      {/* Provider UPI QR Payment Modal */}
      <ProviderQRPaymentModal
        isOpen={showQrModal}
        onClose={() => {
          setShowQrModal(false)
          setQrResubmitPayment(null)
        }}
        purpose={qrModalPurpose}
        defaultAmount={qrModalAmount}
        allowCustomAmount={qrModalAllowCustom}
        existingPayment={qrResubmitPayment}
        onPaymentSubmitted={() => {
          fetchWalletData()
          fetchQrPayments()
        }}
      />
    </div>
  )
}
