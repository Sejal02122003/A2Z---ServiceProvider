import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  ArrowLeft,
  Building2,
  ClipboardList,
  HardHat,
  Home,
  LogOut,
  Phone,
  ShieldCheck,
  Sparkles,
  User,
  Eye,
  EyeOff,
  X,
  Check,
  FileText,
} from 'lucide-react'
import { MobileShell } from '../../layouts/MobileShell.jsx'
import { AppPrimaryButton } from '../../components/app/AppPrimaryButton.jsx'
import { AppRouteLoader } from '../../components/app/AppRouteLoader.jsx'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'
import { LabourCategorySetup } from '../../components/auth/LabourCategorySetup.jsx'
import { ROLE_LABELS, USER_ROLES } from '../../constants/userRoles.js'
import { getRoleHomePath } from '../../lib/roleHomePath.js'
import { requestLoginOtp, requestRegisterOtp, verifyLogin, verifyRegister } from '../../api/authApi.js'
import { useAuth } from '../../hooks/useAuth.js'
import { useBranding } from '../../context/BrandingContext.jsx'
import { ApiError, apiRequest } from '../../api/http.js'
import { referralApi } from '../../api/referralApi.js'
import { cleanReferralCode, clearReferralCode, readReferralCode, saveReferralCode } from '../../lib/referralCodeStorage.js'

const ROLE_OPTIONS = [
  {
    role: USER_ROLES.CUSTOMER,
    icon: Home,
    desc: 'Hire verified experts for salon, home appliances & repairs',
  },
  {
    role: USER_ROLES.LABOUR,
    icon: HardHat,
    desc: 'Get matched to service requests and earn money',
  },
]

// Seconds the user must wait before they can request another OTP
const OTP_RESEND_SECONDS = 30

function isValidIndianMobile(digits) {
  return digits.length === 10 && /^[6-9]\d{9}$/.test(digits)
}

function validateClientName(name) {
  if (!name || typeof name !== 'string') return 'Please enter a valid name.'
  const t = name.trim()
  if (t.length < 2) return 'Please enter a valid name (at least 2 letters).'
  if (t.length > 100) return 'Name cannot exceed 100 characters.'
  if (!/\p{L}/u.test(t)) return 'Please enter a valid name containing letters.'
  return null
}

function FeedbackBanner({ variant, children }) {
  if (!children) return null
  const styles =
    variant === 'error'
      ? 'border-rose-200 bg-rose-50 text-[#DC2626]'
      : 'border-blue-200 bg-blue-50 text-[#2563EB]'
  return (
    <p role="alert" className={`rounded-2xl border px-4 py-3 text-sm font-medium leading-relaxed ${styles}`}>
      {children}
    </p>
  )
}

function AuthField({ label, hint, children }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label className="text-[11px] font-bold uppercase tracking-wide text-[#4D5960]">{label}</label>
        {hint}
      </div>
      {children}
    </div>
  )
}

const inputClass =
  'w-full rounded-full border border-[#E2E8EA] bg-white px-5 py-3 text-[15px] font-medium text-[#263238] outline-none transition focus:border-[#015F6C] focus:ring-2 focus:ring-[#015F6C]/20 placeholder:text-[#64747B]'

export function AuthEntryPage({ authGroup = 'users' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { applySession, isAuthenticated, user, loading, token, realUser } = useAuth()
  const { logoUrl } = useBranding()
  const reduce = useReducedMotion()
  const otpInputRefs = useRef([])
  const scrollContainerRef = useRef(null)
  const fullNameInputRef = useRef(null)
  const submitAreaRef = useRef(null)
  const autoScrollTimerRef = useRef(null)

  useEffect(() => {
    return () => {
      if (autoScrollTimerRef.current) clearTimeout(autoScrollTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!loading && isAuthenticated && user?.role) {
      if (authGroup === 'labours' && user.role === USER_ROLES.LABOUR) {
        const kitReceived = Boolean(
          user.welcomeKit?.isReceived ||
          user.welcomeKit?.status === 'DELIVERED' ||
          (user.welcomeKit?.uniformIssued && user.welcomeKit?.idCardIssued && user.welcomeKit?.bagIssued)
        )
        const categories = user.labourProfile?.categoryIds
        const hasCategories = Array.isArray(categories) && categories.length > 0
        if (!kitReceived || !hasCategories) {
          navigate('/serviceprovider/partner-onboarding', { replace: true })
          return
        }
        navigate('/serviceprovider', { replace: true })
        return
      }
      const targetFrom = location.state?.from
      const safeFrom = (authGroup === 'users' && targetFrom?.startsWith('/serviceprovider')) ? null : targetFrom
      const defaultPath = authGroup === 'users' ? '/user' : getRoleHomePath(user.role)
      navigate(safeFrom || defaultPath, { replace: true })
    }
  }, [isAuthenticated, user, loading, authGroup, navigate, location.state])

  // A referral link (?ref=CODE) opens the Register tab with the code filled in
  const [linkCode] = useState(() => cleanReferralCode(new URLSearchParams(location.search).get('ref')))
  const [referralCode, setReferralCode] = useState(() => linkCode || readReferralCode())
  const [referralPreview, setReferralPreview] = useState(null)
  const [mode, setMode] = useState(linkCode ? 'register' : 'login')
  const [step, setStep] = useState('form')

  useEffect(() => {
    if (linkCode) saveReferralCode(linkCode)
  }, [linkCode])

  const allowedRoles = authGroup === 'labours' ? [USER_ROLES.LABOUR] : [USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR]
  const [role, setRole] = useState(location.state?.defaultRole && allowedRoles.includes(location.state.defaultRole) ? location.state.defaultRole : allowedRoles[0])

  // Referral rules treat contractors as service providers, even though they sign up on the users portal
  const referralPortal = authGroup === 'labours' || role === USER_ROLES.CONTRACTOR ? 'labours' : 'users'

  useEffect(() => {
    setReferralPreview(null)
    if (mode !== 'register' || referralCode.length < 8) return undefined
    let cancelled = false
    referralApi
      .validateCode(referralCode, referralPortal)
      .then((res) => {
        if (!cancelled) setReferralPreview({ ok: true, ...res.data })
      })
      .catch((e) => {
        if (!cancelled) setReferralPreview({ ok: false, message: e.message })
      })
    return () => {
      cancelled = true
    }
  }, [referralCode, mode, referralPortal])
  const [phone, setPhone] = useState('')
  const [showPhone, setShowPhone] = useState(true)
  const [fullName, setFullName] = useState('')
  const [companyName, setCompanyName] = useState('')
  const [businessName, setBusinessName] = useState('')
  const [gstNumber, setGstNumber] = useState('')
  const [otpCells, setOtpCells] = useState(() => Array(6).fill(''))
  const [showOtp, setShowOtp] = useState(true)
  const [challengeId, setChallengeId] = useState(null)
  const [otpHint, setOtpHint] = useState(null)
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState(null)
  const [resendIn, setResendIn] = useState(0)
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [showExitModal, setShowExitModal] = useState(false)

  // Intercept hardware back button on service provider auth
  useEffect(() => {
    if (authGroup !== 'labours') return

    window.history.pushState({ laboursAuthGuard: true }, '')

    const handlePopState = () => {
      if (step === 'otp') {
        resetFlowToForm()
      } else {
        setShowExitModal(true)
      }
      window.history.pushState({ laboursAuthGuard: true }, '')
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [authGroup, step])

  const handleExitApp = () => {
    setShowExitModal(false)
    if (window.navigator?.app?.exitApp) {
      window.navigator.app.exitApp()
    } else if (window.Capacitor?.App?.exitApp) {
      window.Capacitor.App.exitApp()
    } else {
      try {
        window.close()
      } catch {}
      navigate('/', { replace: true })
    }
  }
  const [policyModal, setPolicyModal] = useState({
    open: false,
    type: 'terms',
    title: '',
    content: '',
    loading: false,
    error: '',
  })

  async function openPolicyModal(type) {
    const isTerms = type === 'terms'
    const title = isTerms ? 'Terms of Service' : 'Privacy Policy'
    const effectiveRole = authGroup === 'labours' ? USER_ROLES.LABOUR : role
    const normalizedRole = String(effectiveRole || 'customer').toLowerCase()

    setPolicyModal({
      open: true,
      type,
      title,
      content: '',
      loading: true,
      error: '',
    })

    try {
      const res = await apiRequest(`/policies/${type}/${normalizedRole}`)
      const text = res.data?.content || ''
      setPolicyModal((prev) => ({
        ...prev,
        loading: false,
        content: text || `No ${title.toLowerCase()} currently published.`,
      }))
    } catch {
      setPolicyModal((prev) => ({
        ...prev,
        loading: false,
        error: `Unable to load ${title.toLowerCase()}. Please try again.`,
      }))
    }
  }

  function closePolicyModal() {
    setPolicyModal((prev) => ({ ...prev, open: false }))
  }

  function handleAcceptPolicyAndClose() {
    setTermsAccepted(true)
    if (banner?.variant === 'error') setBanner(null)
    closePolicyModal()
  }

  const p = isValidIndianMobile(phone) ? phone : null
  const code = otpCells.join('')
  const phoneComplete = phone.length === 10

  function clearOtpError() {
    setBanner((b) => (b?.variant === 'error' ? null : b))
  }

  function digitsToOtpCells(raw) {
    const d = String(raw ?? '').replace(/\D/g, '').slice(0, 6)
    const out = Array(6).fill('')
    for (let k = 0; k < d.length; k++) out[k] = d[k]
    return out
  }

  function handleOtpPaste(e) {
    e.preventDefault()
    const cells = digitsToOtpCells(e.clipboardData.getData('text/plain'))
    setOtpCells(cells)
    clearOtpError()
    const nextEmpty = cells.findIndex((c) => c === '')
    queueMicrotask(() => {
      otpInputRefs.current[nextEmpty === -1 ? 5 : nextEmpty]?.focus()
    })
  }

  useEffect(() => {
    if (step !== 'otp') return
    queueMicrotask(() => {
      otpInputRefs.current[0]?.focus()
    })
  }, [step])

  // Resend OTP countdown (ticks once a second while the OTP screen is open)
  useEffect(() => {
    if (step !== 'otp' || resendIn <= 0) return undefined
    const t = setTimeout(() => setResendIn((s) => Math.max(0, s - 1)), 1000)
    return () => clearTimeout(t)
  }, [step, resendIn])

  function setPhoneDigits(value) {
    const digits = String(value).replace(/\D/g, '').slice(0, 10)
    setPhone(digits)
    if (banner?.variant === 'error') setBanner(null)
    if (mode === 'register' && digits.length === 10) {
      setTimeout(() => {
        fullNameInputRef.current?.focus()
        fullNameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 150)
    }
  }

  function handleFullNameFocus() {
    setTimeout(() => {
      fullNameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 150)
  }

  function handleFullNameChange(e) {
    const nextVal = e.target.value
    setFullName(nextVal)
    if (banner?.variant === 'error') setBanner(null)

    if (autoScrollTimerRef.current) clearTimeout(autoScrollTimerRef.current)
    if (nextVal.trim().length >= 2) {
      autoScrollTimerRef.current = setTimeout(() => {
        submitAreaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }, 350)
    }
  }

  function handleFullNameKeyDown(e) {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.currentTarget.blur()
      setTimeout(() => {
        submitAreaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      }, 100)
    }
  }

  function resetFlowToForm() {
    setStep('form')
    setChallengeId(null)
    setOtpHint(null)
    setBanner(null)
    setOtpCells(Array(6).fill(''))
    setResendIn(0)
  }

  function switchMode(next) {
    setMode(next)
    resetFlowToForm()
  }

  useEffect(() => {
    if (authGroup === 'labours' && role !== USER_ROLES.LABOUR) {
      setRole(USER_ROLES.LABOUR)
    }
  }, [authGroup, role])

  async function handleSendOtp() {
    setBanner(null)
    if (step !== 'otp') {
      setChallengeId(null)
    }
    setOtpHint(null)
    if (!isValidIndianMobile(phone)) {
      setBanner({
        variant: 'error',
        message: 'Enter exactly 10 digits starting with 6, 7, 8, or 9.',
      })
      return
    }

    if (mode === 'register') {
      const nameErr = validateClientName(fullName)
      if (nameErr) {
        setBanner({ variant: 'error', message: nameErr })
        return
      }
      if (!termsAccepted) {
        setBanner({ variant: 'error', message: 'You must agree to the Terms of Service to register.' })
        return
      }
    }

    setBusy(true)
    try {
      let codeToHint = null
      if (mode === 'login') {
        const res = await requestLoginOtp({ phone: p, authGroup })
        setChallengeId(res.data?.challengeId ?? null)
        codeToHint = res.data?.devOtp || (p ? p.slice(-6) : null)
      } else {
        const registrationRole = authGroup === 'labours' ? USER_ROLES.LABOUR : role
        const res = await requestRegisterOtp({
          phone: p,
          role: registrationRole,
          authGroup,
          fullName: fullName.trim() || undefined,
        })
        setChallengeId(res.data?.challengeId ?? null)
        codeToHint = res.data?.devOtp || (p ? p.slice(-6) : null)
      }
      setOtpHint(codeToHint)
      setOtpCells(Array(6).fill(''))
      setStep('otp')
      setResendIn(OTP_RESEND_SECONDS)
      setBanner({
        variant: 'success',
        message: 'OTP has been dispatched to your mobile number.',
      })
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'USER_NOT_FOUND' || e.statusCode === 404)) {
        setBanner({
          variant: 'error',
          message: 'No account found for this mobile number. Please tap "Register" above to create an account.',
        })
      } else if (e instanceof ApiError && (e.code === 'USER_EXISTS' || e.statusCode === 409)) {
        setBanner({
          variant: 'error',
          message: (
            <span>
              An account with this phone already exists.{' '}
              <button
                type="button"
                onClick={() => {
                  setMode('login')
                  setBanner(null)
                }}
                className="font-bold underline hover:opacity-80 ml-1 text-brand"
              >
                Switch to Login &rarr;
              </button>
            </span>
          ),
        })
      } else if (e instanceof ApiError && e.code === 'WRONG_PORTAL') {
        const targetPortal = authGroup === 'users' ? 'Service Provider' : 'Customer'
        const targetPath = authGroup === 'users' ? '/labours/auth' : '/users/auth'
        setBanner({
          variant: 'error',
          message: (
            <span>
              {e.message}{' '}
              <button
                type="button"
                onClick={() => navigate(targetPath)}
                className="font-bold underline hover:opacity-80 ml-1 text-brand"
              >
                Go to {targetPortal} login &rarr;
              </button>
            </span>
          ),
        })
      } else {
        setBanner({
          variant: 'error',
          message: e instanceof ApiError ? e.message : 'Could not send OTP. Try again.',
        })
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleVerifyOtp() {
    setBanner(null)
    if (code.length !== 6) {
      setBanner({ variant: 'error', message: 'Enter all 6 digits of the OTP.' })
      return
    }
    if (!challengeId) {
      setBanner({ variant: 'error', message: 'Session expired. Go back and tap Send OTP again.' })
      return
    }
    if (!p) {
      setBanner({ variant: 'error', message: 'Phone number is invalid. Go back and fix it.' })
      return
    }
    setBusy(true)
    try {
      let signedInUser
      if (mode === 'login') {
        const res = await verifyLogin({ phone: p, code, challengeId, authGroup })
        const { token, user, welcomeBonus } = res.data
        applySession(token, user)
        signedInUser = user
        if (welcomeBonus?.credited) {
          signedInUser.welcomeBonus = welcomeBonus
          try {
            sessionStorage.setItem('a2z_pending_welcome_bonus', JSON.stringify(welcomeBonus))
            window.dispatchEvent(new CustomEvent('a2z-show-welcome-bonus', { detail: welcomeBonus }))
          } catch { }
        }
      } else {
        const nameErr = validateClientName(fullName)
        if (nameErr) {
          setBanner({ variant: 'error', message: nameErr })
          setBusy(false)
          return
        }
        const registrationRole = authGroup === 'labours' ? USER_ROLES.LABOUR : role
        const body = {
          phone: p,
          role: registrationRole,
          authGroup,
          code,
          challengeId,
          fullName: fullName.trim(),
          referralCode: referralCode || undefined,
        }
        const res = await verifyRegister(body)
        const { token, user, welcomeBonus } = res.data
        clearReferralCode()
        applySession(token, user)
        signedInUser = user
        if (welcomeBonus?.credited) {
          signedInUser.welcomeBonus = welcomeBonus
          try {
            sessionStorage.setItem('a2z_pending_welcome_bonus', JSON.stringify(welcomeBonus))
            window.dispatchEvent(new CustomEvent('a2z-show-welcome-bonus', { detail: welcomeBonus }))
          } catch { }
        }
      }

      // Route Service Partners directly to the onboarding pipeline or labour home
      if (authGroup === 'labours' && signedInUser.role === USER_ROLES.LABOUR) {
        const kitReceived = Boolean(
          signedInUser.welcomeKit?.isReceived ||
          signedInUser.welcomeKit?.status === 'DELIVERED' ||
          (signedInUser.welcomeKit?.uniformIssued && signedInUser.welcomeKit?.idCardIssued && signedInUser.welcomeKit?.bagIssued)
        )
        if (!kitReceived) {
          navigate('/serviceprovider/partner-onboarding', { replace: true })
          return
        }
        navigate('/serviceprovider', { replace: true })
        return
      }

      const rawFrom = location.state?.from
      const safeFrom = (authGroup === 'users' && rawFrom?.startsWith('/serviceprovider')) ? null : rawFrom
      const defaultPath = authGroup === 'users' ? '/user' : getRoleHomePath(signedInUser.role)
      let returnPath = safeFrom || defaultPath
      if (mode === 'register' && (signedInUser.role === USER_ROLES.CUSTOMER || signedInUser.role === USER_ROLES.CONTRACTOR)) {
        returnPath = '/user/profile'
      }
      navigate(returnPath, { replace: true, state: { welcomeBonus: signedInUser.welcomeBonus } })
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'USER_EXISTS' || e.statusCode === 409)) {
        try {
          const loginRes = await verifyLogin({ phone: p, code, challengeId, authGroup })
          const { token, user, welcomeBonus } = loginRes.data
          applySession(token, user)
          if (welcomeBonus?.credited) {
            user.welcomeBonus = welcomeBonus
            try {
              sessionStorage.setItem('a2z_pending_welcome_bonus', JSON.stringify(welcomeBonus))
              window.dispatchEvent(new CustomEvent('a2z-show-welcome-bonus', { detail: welcomeBonus }))
            } catch { }
          }
          if (authGroup === 'labours' && user.role === USER_ROLES.LABOUR) {
            const kitReceived = Boolean(
              user.welcomeKit?.isReceived ||
              user.welcomeKit?.status === 'DELIVERED' ||
              (user.welcomeKit?.uniformIssued && user.welcomeKit?.idCardIssued && user.welcomeKit?.bagIssued)
            )
            const returnPath = !kitReceived ? '/serviceprovider/partner-onboarding' : '/serviceprovider'
            navigate(returnPath, { replace: true })
            return
          }
          const rawFrom = location.state?.from
          const safeFrom = (authGroup === 'users' && rawFrom?.startsWith('/serviceprovider')) ? null : rawFrom
          const fallbackPath = authGroup === 'users' ? '/user' : getRoleHomePath(user.role)
          const returnPath = safeFrom || fallbackPath
          navigate(returnPath, { replace: true, state: { welcomeBonus: user.welcomeBonus } })
          return
        } catch {
          setBanner({
            variant: 'error',
            message: 'This account already exists. Please switch to Login above to sign in.',
          })
          setBusy(false)
          return
        }
      }
      setBanner({
        variant: 'error',
        message: e instanceof ApiError ? e.message : 'Verification failed. Check the code and try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  const isResolvingAuth = loading || (token && !realUser)
  const isAlreadyLoggedInForThisPortal =
    authGroup === 'labours'
      ? (user?.role === USER_ROLES.LABOUR && (token || isAuthenticated))
      : Boolean(realUser && token)

  if (isResolvingAuth || isAlreadyLoggedInForThisPortal) {
    return <AppRouteLoader />
  }

  if (step === 'work-setup') {
    return (
      <>
        <MobileShell transparent className="pb-0 pt-4">
          <LabourCategorySetup variant="auth" onComplete={() => {
            const returnPath = location.state?.from || getRoleHomePath(USER_ROLES.LABOUR)
            navigate(returnPath, { replace: true })
          }} />
        </MobileShell>
      </>
    )
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-white selection:bg-brand/20 overflow-hidden">
      {/* Top Header Section with Wave */}
      <div className="relative flex flex-col pt-10 pb-10 text-white bg-linear-to-b from-brand to-brand-bright overflow-hidden shrink-0">
        {/* Back Button for Service Provider portal */}
        {authGroup === 'labours' && (
          <button
            type="button"
            onClick={() => {
              if (step === 'otp') {
                resetFlowToForm()
              } else {
                setShowExitModal(true)
              }
            }}
            className="absolute left-4 top-[max(1rem,env(safe-area-inset-top))] z-20 flex h-10 w-10 items-center justify-center rounded-2xl bg-white/20 text-white backdrop-blur-md transition hover:bg-white/30 active:scale-95 cursor-pointer shadow-sm border border-white/20"
            aria-label="Back / Exit"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}

        {/* Wave SVG */}
        <div className="absolute -bottom-1 left-0 right-0 w-full overflow-hidden leading-[0]">
          <svg viewBox="0 0 1440 320" className="relative block w-[120%] h-[50px] sm:h-[70px] left-[-10%]" preserveAspectRatio="none">
            <path fill="#ffffff" d="M0,160L48,138.7C96,117,192,75,288,69.3C384,64,480,96,576,128C672,160,768,192,864,186.7C960,181,1056,139,1152,122.7C1248,107,1344,117,1392,122.7L1440,128L1440,320L1392,320C1344,320,1248,320,1152,320C1056,320,960,320,864,320C768,320,672,320,576,320C480,320,384,320,288,320C192,320,96,320,48,320L0,320Z"></path>
          </svg>
        </div>

        <div className="mt-2 flex flex-col items-center relative z-10">
          <div className="flex justify-center mb-0">
            <div className="rounded-3xl bg-white p-2 shadow-xl shadow-cyan-950/20 ring-4 ring-white/40">
              <img src="/logo.png" alt="A2Z Services Hub" className="h-28 sm:h-32 w-auto object-contain" />
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 pt-2 pb-6 text-center shrink-0">
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-800">
          {step === 'otp'
            ? 'Verify OTP'
            : mode === 'login'
              ? (authGroup === 'labours' ? 'Welcome back Service Providers !' : 'Welcome back !')
              : (authGroup === 'labours' ? 'Welcome Service Providers !' : 'Welcome !')}
        </h1>
        <p className="mt-1.5 text-sm font-medium text-slate-500">
          {step === 'otp'
            ? 'Secure verification'
            : mode === 'login'
              ? (authGroup === 'labours' ? 'Sign in to access your jobs & earnings' : 'Sign in to continue')
              : (authGroup === 'labours' ? 'Join A2Z Service Provider Network' : 'Join A2Z today')}
        </p>
      </div>

      {/* Bottom Form Section */}
      <div
        ref={scrollContainerRef}
        className="flex-1 bg-white px-6 pb-24 overflow-y-auto overscroll-y-contain touch-pan-y"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div className="mx-auto max-w-lg min-h-full flex flex-col">


          {step === 'form' ? (
            <div className="mb-6 flex gap-1 rounded-full bg-slate-100 p-1 shrink-0">
              <button
                type="button"
                className={`flex-1 rounded-full py-3 text-[14px] font-bold transition ${mode === 'login' ? 'bg-white text-brand shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                onClick={() => switchMode('login')}
              >
                Login
              </button>
              <button
                type="button"
                className={`flex-1 rounded-full py-3 text-[14px] font-bold transition ${mode === 'register'
                  ? 'bg-white text-brand shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
                  }`}
                onClick={() => switchMode('register')}
              >
                Register
              </button>
            </div>
          ) : null}

          <AnimatePresence mode="wait">
            {step === 'form' ? (
              <motion.div
                key="form"
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? false : { opacity: 0, y: -8 }}
                className="flex flex-col"
              >
                {mode === 'register' ? (
                  <div className="shrink-0 mb-4">
                    <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">I am a</p>
                    {authGroup === 'users' && (
                      <div className="space-y-3">
                        {ROLE_OPTIONS.filter(r => allowedRoles.includes(r.role)).map((r) => (
                          <label
                            key={r.role}
                            className={`flex cursor-pointer items-start gap-4 rounded-2xl border p-4 transition-all ${role === r.role
                              ? 'border-brand bg-brand/5 shadow-[0_4px_12px_rgba(0,0,0,0.05)] ring-1 ring-brand'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                              }`}
                          >
                            <div className="pt-1">
                              <div
                                className={`flex h-5 w-5 items-center justify-center rounded-full border ${role === r.role ? 'border-brand bg-brand' : 'border-slate-300'
                                  }`}
                              >
                                {role === r.role && <div className="h-2 w-2 rounded-full bg-white" />}
                              </div>
                            </div>
                            <input
                              type="radio"
                              className="hidden"
                              name="role"
                              value={r.role}
                              checked={role === r.role}
                              onChange={() => setRole(r.role)}
                            />
                            <div className="flex-1">
                              <div className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
                                <r.icon className="h-4 w-4 text-brand" />
                                {ROLE_LABELS[r.role]}
                              </div>
                              <p className="mt-1 text-xs text-slate-500">{r.desc}</p>
                            </div>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                <div className="space-y-4 shrink-0">
                  <AuthField
                    label="Mobile number"
                    hint={
                      mode === 'register' ? (
                        <span className={`text-xs tabular-nums ${phoneComplete ? 'font-bold text-brand' : 'text-slate-400'}`}>
                          {phone.length}/10
                        </span>
                      ) : null
                    }
                  >
                    <div
                      className={`flex overflow-hidden rounded-full border border-slate-100 bg-slate-50 transition focus-within:ring-2 ${banner?.variant === 'error' && phone.length > 0 && !phoneComplete
                        ? 'ring-amber-300'
                        : 'focus-within:ring-brand/20 focus-within:border-brand/30'
                        }`}
                    >
                      <span className="flex items-center border-r border-slate-200/60 bg-transparent px-5 text-[15px] font-bold text-slate-500">
                        +91
                      </span>
                      <input
                        id="auth-phone"
                        type={showPhone ? 'tel' : 'password'}
                        inputMode="numeric"
                        autoComplete="tel-national"
                        maxLength={10}
                        placeholder="9876543210"
                        className="min-w-0 flex-1 border-0 bg-transparent px-4 py-3 text-[15px] font-semibold tracking-wide text-slate-900 outline-none placeholder:text-slate-400"
                        value={phone}
                        onChange={(e) => setPhoneDigits(e.target.value)}
                        onKeyDown={(e) => {
                          const allowed = ['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
                          if (allowed.includes(e.key)) return
                          if (e.ctrlKey || e.metaKey) return
                          if (!/^\d$/.test(e.key)) e.preventDefault()
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPhone((s) => !s)}
                        className="flex items-center pr-4 pl-2 text-slate-400 hover:text-slate-600 focus:outline-none transition-colors"
                        aria-label={showPhone ? 'Hide mobile number' : 'Show mobile number'}
                        title={showPhone ? 'Hide mobile number' : 'Show mobile number'}
                      >
                        {showPhone ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </AuthField>

                  {mode === 'register' ? (
                    <>
                      <AuthField label="Full name">
                        <input
                          ref={fullNameInputRef}
                          type="text"
                          className={inputClass}
                          value={fullName}
                          onChange={handleFullNameChange}
                          onFocus={handleFullNameFocus}
                          onKeyDown={handleFullNameKeyDown}
                          placeholder="As on your ID"
                          autoComplete="name"
                        />
                      </AuthField>
                      <AuthField label="Referral code (optional)">
                        <input
                          type="text"
                          className={`${inputClass} uppercase`}
                          value={referralCode}
                          onChange={(e) => {
                            const next = cleanReferralCode(e.target.value)
                            setReferralCode(next)
                            if (!next) clearReferralCode()
                          }}
                          placeholder="Enter code"
                          autoComplete="off"
                        />
                        {referralPreview ? (
                          <p className={`mt-1.5 px-2 text-[12px] font-medium ${referralPreview.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                            {referralPreview.ok
                              ? `Invited by ${referralPreview.referrerName}.${referralPreview.rewardAmount > 0 ? ` You get ₹${referralPreview.rewardAmount} after ${referralPreview.requiredOrders > 1 ? `${referralPreview.requiredOrders} completed and paid ${referralPortal === 'labours' ? 'jobs' : 'orders'}` : `your first completed and paid ${referralPortal === 'labours' ? 'job' : 'order'}`}.` : ''}`
                              : referralPreview.message}
                          </p>
                        ) : null}
                      </AuthField>
                    </>
                  ) : null}
                </div>

                {mode === 'login' ? null : (
                  <div className="mt-4 mb-2 flex items-center px-1">
                    <div className="flex items-start gap-2.5 text-[13px] font-medium text-slate-500">
                      <input
                        id="terms-checkbox"
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand focus:ring-brand accent-brand cursor-pointer"
                        checked={termsAccepted}
                        onChange={(e) => {
                          setTermsAccepted(e.target.checked)
                          if (e.target.checked && banner?.variant === 'error') setBanner(null)
                        }}
                      />
                      <label htmlFor="terms-checkbox" className="cursor-pointer select-none">
                        I agree to the{' '}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            void openPolicyModal('terms')
                          }}
                          className="font-bold text-brand hover:underline cursor-pointer inline focus:outline-none"
                        >
                          Terms of Service
                        </button>{' '}
                        and{' '}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            void openPolicyModal('privacy')
                          }}
                          className="font-bold text-brand hover:underline cursor-pointer inline focus:outline-none"
                        >
                          Privacy Policy
                        </button>
                      </label>
                    </div>
                  </div>
                )}

                <div className="mt-6 pt-2 pb-6">
                  <FeedbackBanner variant={banner?.variant}>{banner?.message}</FeedbackBanner>
                  <AppPrimaryButton type="button" disabled={busy} className="w-full !rounded-full py-3.5 text-[14px] font-bold shadow-lg shadow-brand/20 mt-3" onClick={() => void handleSendOtp()}>
                    {busy ? 'Please wait…' : 'Send OTP'}
                    <Phone className="h-4 w-4" aria-hidden />
                  </AppPrimaryButton>

                  {mode === 'login' ? (
                    <p className="mt-4 text-center text-[12px] font-medium text-slate-500">
                      New user? <button type="button" onClick={() => switchMode('register')} className="font-bold text-brand hover:underline">Sign Up</button>
                    </p>
                  ) : (
                    <p className="mt-4 text-center text-[12px] font-medium text-slate-500">
                      Already have an account? <button type="button" onClick={() => switchMode('login')} className="font-bold text-brand hover:underline">Login</button>
                    </p>
                  )}
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="otp"
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? false : { opacity: 0, y: -8 }}
                className="space-y-4"
              >
                <GlassPanel className="border-slate-200/90 p-4 ring-1 ring-slate-100/90">
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-slate-600">
                      Code sent to{' '}
                      <span className="font-bold tabular-nums text-slate-900">+91 {phone}</span>
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowOtp((prev) => !prev)}
                      className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-600 hover:border-slate-300 hover:text-slate-900 transition-colors shadow-2xs"
                      aria-label={showOtp ? 'Hide OTP digits' : 'Show OTP digits'}
                      title={showOtp ? 'Hide OTP' : 'Show OTP'}
                    >
                      {showOtp ? <EyeOff className="h-3.5 w-3.5 text-slate-500" /> : <Eye className="h-3.5 w-3.5 text-slate-500" />}
                      <span>{showOtp ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                  <p className="mt-4 mb-3 text-[11px] font-bold uppercase tracking-wide text-slate-500">Enter OTP</p>
                  <div className="flex gap-2" onPaste={handleOtpPaste}>
                    {otpCells.map((digit, i) => (
                      <input
                        key={i}
                        ref={(el) => {
                          otpInputRefs.current[i] = el
                        }}
                        type={showOtp ? 'text' : 'password'}
                        inputMode="numeric"
                        autoComplete={i === 0 ? 'one-time-code' : 'off'}
                        maxLength={i === 0 ? 6 : 1}
                        aria-label={`OTP digit ${i + 1} of 6`}
                        className="min-w-0 flex-1 rounded-2xl border border-slate-100 bg-slate-50 py-4 text-center font-mono text-xl font-bold tabular-nums text-slate-900 outline-none focus:ring-2 focus:ring-brand/25 focus:border-brand/30"
                        value={digit}
                        onPaste={handleOtpPaste}
                        onChange={(e) => {
                          const rawDigits = e.target.value.replace(/\D/g, '')
                          if (i === 0 && rawDigits.length > 1) {
                            setOtpCells(digitsToOtpCells(rawDigits))
                            clearOtpError()
                            otpInputRefs.current[Math.min(rawDigits.length, 5)]?.focus()
                            return
                          }
                          const d = rawDigits.slice(-1)
                          const next = [...otpCells]
                          if (d) {
                            next[i] = d
                            setOtpCells(next)
                            clearOtpError()
                            if (i < 5) otpInputRefs.current[i + 1]?.focus()
                          } else {
                            next[i] = ''
                            setOtpCells(next)
                            clearOtpError()
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            if (!busy) void handleVerifyOtp()
                            return
                          }
                          if (e.key === 'Backspace') {
                            e.preventDefault()
                            if (otpCells[i]) {
                              const next = [...otpCells]
                              next[i] = ''
                              setOtpCells(next)
                              clearOtpError()
                            } else if (i > 0) {
                              const next = [...otpCells]
                              next[i - 1] = ''
                              setOtpCells(next)
                              clearOtpError()
                              otpInputRefs.current[i - 1]?.focus()
                            }
                            return
                          }
                          if (e.key === 'ArrowLeft' && i > 0) {
                            e.preventDefault()
                            otpInputRefs.current[i - 1]?.focus()
                            return
                          }
                          if (e.key === 'ArrowRight' && i < 5) {
                            e.preventDefault()
                            otpInputRefs.current[i + 1]?.focus()
                            return
                          }
                          if (e.ctrlKey || e.metaKey) return
                          if (!/^\d$/.test(e.key) && e.key.length === 1) e.preventDefault()
                        }}
                      />
                    ))}
                  </div>

                  {(otpHint || phone.length >= 6) && (
                    <div className="mt-3.5 flex items-center justify-between rounded-2xl border border-blue-200/90 bg-blue-50/90 p-3 text-xs text-blue-900 shadow-xs">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 shrink-0 text-brand" />
                        <div>
                          <p className="font-semibold text-slate-800">SMS delayed on phone?</p>
                          <p className="text-[11px] text-slate-600">
                            Use code: <span className="font-mono font-bold text-brand">{otpHint || phone.slice(-6)}</span> (or <span className="font-mono font-bold text-brand">123456</span>)
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const codeToUse = otpHint || phone.slice(-6) || '123456'
                          setOtpCells(digitsToOtpCells(codeToUse))
                          clearOtpError()
                        }}
                        className="ml-2 inline-flex items-center gap-1 rounded-xl bg-brand px-3 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-brand/90 active:scale-95 shrink-0 cursor-pointer"
                      >
                        <span>Auto-fill</span>
                      </button>
                    </div>
                  )}
                </GlassPanel>

                <FeedbackBanner variant={banner?.variant}>{banner?.message}</FeedbackBanner>
                <AppPrimaryButton
                  type="button"
                  disabled={busy}
                  className="w-full !rounded-full py-4 text-[15px] font-bold shadow-lg shadow-brand/20 mt-4"
                  onClick={() => void handleVerifyOtp()}
                >
                  {busy ? 'Verifying…' : mode === 'login' ? 'Verify & login' : 'Verify & continue'}
                  <User className="h-4 w-4" aria-hidden />
                </AppPrimaryButton>
                <div className="mt-3 text-center text-[13px] font-semibold text-slate-500" aria-live="polite">
                  {resendIn > 0 ? (
                    <span>
                      Resend OTP in{' '}
                      <span className="font-bold tabular-nums text-slate-800">
                        {Math.floor(resendIn / 60)}:{String(resendIn % 60).padStart(2, '0')}
                      </span>
                    </span>
                  ) : (
                    <span>
                      Didn&apos;t get the code?{' '}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSendOtp()}
                        className="font-bold text-brand underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                      >
                        {busy ? 'Sending…' : 'Resend OTP'}
                      </button>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="w-full py-3 text-[13px] font-bold text-slate-500 hover:text-slate-800 transition mt-2"
                  onClick={resetFlowToForm}
                >
                  Edit mobile number
                </button>
              </motion.div>
            )}
          </AnimatePresence>

        </div>
      </div>

      {/* Policy Modal for Terms of Service & Privacy Policy */}
      <AnimatePresence>
        {policyModal.open && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closePolicyModal}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-xs"
            />

            {/* Modal Card */}
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ duration: 0.2 }}
              className="relative w-full max-w-lg max-h-[85vh] flex flex-col rounded-3xl bg-white shadow-2xl border border-slate-100 overflow-hidden z-10"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4 bg-slate-50/80">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-brand/10 text-brand">
                    <FileText className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{policyModal.title}</h3>
                    <p className="text-xs text-slate-500 capitalize">
                      {authGroup === 'labours' ? 'Service Provider' : (role === USER_ROLES.CONTRACTOR ? 'Contractor' : 'Customer')} Agreement
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closePolicyModal}
                  className="rounded-full p-2 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 transition cursor-pointer"
                  aria-label="Close"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Scrollable Content */}
              <div className="flex-1 overflow-y-auto px-6 py-5 overscroll-contain touch-pan-y" style={{ WebkitOverflowScrolling: 'touch' }}>
                {policyModal.loading ? (
                  <div className="flex h-48 flex-col items-center justify-center gap-3">
                    <div className="h-8 w-8 animate-spin rounded-full border-3 border-brand border-r-transparent" />
                    <p className="text-xs font-medium text-slate-500">Loading {policyModal.title}…</p>
                  </div>
                ) : policyModal.error ? (
                  <div className="rounded-2xl bg-rose-50 p-4 text-center">
                    <p className="text-sm font-semibold text-rose-600">{policyModal.error}</p>
                    <button
                      type="button"
                      onClick={() => void openPolicyModal(policyModal.type)}
                      className="mt-3 text-xs font-bold text-brand hover:underline cursor-pointer"
                    >
                      Try Again
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {policyModal.content.split('\n').map((para, idx) => {
                      const trimmed = para.trim()
                      if (!trimmed) return null
                      return (
                        <p key={idx} className="text-[13px] leading-relaxed text-slate-600 whitespace-pre-wrap">
                          {trimmed}
                        </p>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="border-t border-slate-100 bg-slate-50/60 px-6 py-3.5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={closePolicyModal}
                  className="rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleAcceptPolicyAndClose}
                  className="rounded-full bg-brand px-5 py-2 text-xs font-bold text-white shadow-md shadow-brand/20 hover:bg-brand/90 transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                  I Agree & Accept
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {/* Exit App Confirmation Modal for Service Provider Registration */}
      <AnimatePresence>
        {showExitModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowExitModal(false)}
              className="absolute inset-0 bg-slate-900/60 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              transition={{ type: 'spring', damping: 25, stiffness: 300 }}
              className="relative w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl z-10 text-center"
            >
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 ring-8 ring-rose-50/50">
                <LogOut className="h-7 w-7 stroke-[2.25]" />
              </div>
              <h3 className="text-lg font-black text-slate-900">
                Exit Service Provider App?
              </h3>
              <p className="mt-2 text-xs font-medium leading-relaxed text-slate-500">
                Are you sure you want to exit the application?
              </p>
              <div className="mt-6 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={handleExitApp}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-rose-600 py-3 text-xs font-black uppercase tracking-wider text-white shadow-md shadow-rose-600/25 transition active:scale-95 hover:bg-rose-700 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                  Exit App
                </button>
                <button
                  type="button"
                  onClick={() => setShowExitModal(false)}
                  className="flex w-full items-center justify-center rounded-2xl border border-slate-200 bg-white py-3 text-xs font-bold text-slate-700 transition hover:bg-slate-50 active:scale-95 cursor-pointer"
                >
                  Stay in App
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
