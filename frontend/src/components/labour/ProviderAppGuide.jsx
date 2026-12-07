import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  BellRing,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  IndianRupee,
  KeyRound,
  Power,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react'
import { useLockBodyScroll } from '../../hooks/useLockBodyScroll.js'

/**
 * First-time "How to use the app" guide for service providers.
 *
 * Part 1 – short swipeable slides explaining the job cycle in plain words.
 * Part 2 – a spotlight tour that highlights the real controls on the Home screen.
 *          Targets are elements marked with `data-guide="<id>"`; missing ones are skipped.
 */

function buildSlides({ firstName, minBalance }) {
  const balanceText = minBalance
    ? `Keep at least ₹${Number(minBalance).toLocaleString('en-IN')} in your wallet to accept jobs.`
    : 'Keep the minimum balance in your wallet to accept jobs.'

  return [
    {
      icon: Sparkles,
      tone: 'from-brand to-blue-600',
      title: firstName ? `Welcome, ${firstName}!` : 'Welcome to A2Z!',
      subtitle: 'Learn how the app works in 1 minute.',
      points: [
        'Get jobs near you',
        'Do the work and collect payment',
        'Earn money and rewards',
      ],
    },
    {
      icon: Power,
      tone: 'from-emerald-500 to-emerald-700',
      title: 'Go Online to get jobs',
      subtitle: 'You only get new jobs when you are Online.',
      points: [
        'Turn ON the Online switch on Home',
        'Set your work area (location)',
        'Allow notifications so you hear the job alert sound',
      ],
    },
    {
      icon: Wallet,
      tone: 'from-amber-500 to-orange-600',
      title: 'Keep wallet balance',
      subtitle: 'A small amount is held from your wallet for each job.',
      points: [
        balanceText,
        'Low balance? Tap Wallet → Recharge',
      ],
    },
    {
      icon: BellRing,
      tone: 'from-rose-500 to-rose-700',
      title: 'Accept jobs quickly',
      subtitle: 'A new job rings with a sound. Others can take it too.',
      points: [
        'Tap Accept job to take it',
        'See the address and time in My Jobs',
        'Reach on time. Cancelling late can lead to a penalty',
      ],
    },
    {
      icon: KeyRound,
      tone: 'from-violet-500 to-indigo-700',
      title: 'Start and finish with OTP',
      subtitle: 'The customer gives you a code (OTP) at the start and the end.',
      points: [
        'Start: take a photo, then enter the Start OTP',
        'Finish: take a photo, then enter the Completion OTP',
        'Collect the amount shown on the screen',
      ],
      extraIcon: Camera,
    },
    {
      icon: IndianRupee,
      tone: 'from-blue-600 to-slate-900',
      title: 'Get paid',
      subtitle: 'Your earnings are added after every completed job.',
      points: [
        'Check your money in Earnings',
        'Withdraw to your bank from Earnings',
        'Good ratings bring more jobs and rewards',
      ],
    },
  ]
}

const TOUR_STEPS = [
  {
    id: 'duty-toggle',
    title: 'Online / Offline switch',
    text: 'Turn this ON to get new jobs. When it is OFF, you will not get any jobs.',
  },
  {
    id: 'work-area',
    title: 'Your work area',
    text: 'Set your location here so that jobs near you reach you.',
  },
  {
    id: 'wallet-status',
    title: 'Can you accept jobs?',
    text: 'This shows if your wallet has enough balance. If it says Low Balance, recharge first.',
  },
  {
    id: 'wallet',
    title: 'Wallet',
    text: 'Tap here to check your balance and recharge.',
  },
  {
    id: 'time-management',
    title: 'Working hours',
    text: 'Choose the days and times you want to work. You get jobs only in these hours.',
  },
  {
    id: 'quick-actions',
    title: 'Shortcuts',
    text: 'Open My Jobs, Earnings, Wallet, Support and more from here. Swipe to see all.',
  },
  {
    id: 'menu',
    title: 'Menu',
    text: 'Find everything else here: profile, policies, FAQs and this guide (How to use the app).',
  },
]

const PAD = 8

function findTarget(id) {
  if (typeof document === 'undefined') return null
  const el = document.querySelector(`[data-guide="${id}"]`)
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width === 0 && r.height === 0) return null
  return el
}

function GuideSlides({ slides, onSkip, onFinish, reduce }) {
  const [idx, setIdx] = useState(0)
  const [dir, setDir] = useState(1)
  const slide = slides[idx]
  const isLast = idx === slides.length - 1

  const go = useCallback(
    (next) => {
      if (next < 0 || next >= slides.length) return
      setDir(next > idx ? 1 : -1)
      setIdx(next)
    },
    [idx, slides.length],
  )

  const Icon = slide.icon
  const ExtraIcon = slide.extraIcon

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduce ? undefined : { opacity: 0, y: 24 }}
      className="relative z-10 flex w-full max-w-md flex-col overflow-hidden rounded-t-[2rem] bg-white shadow-2xl sm:rounded-[2rem]"
      role="dialog"
      aria-modal="true"
      aria-label="How to use the app"
    >
      <div className="flex items-center justify-between px-5 pt-4">
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">
          {idx + 1} / {slides.length}
        </span>
        <button
          type="button"
          onClick={onSkip}
          className="flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
        >
          Skip
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      <div className="relative min-h-[22rem] overflow-hidden">
        <AnimatePresence mode="wait" custom={dir} initial={false}>
          <motion.div
            key={idx}
            custom={dir}
            initial={reduce ? false : { opacity: 0, x: dir * 48 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduce ? undefined : { opacity: 0, x: dir * -48 }}
            transition={{ duration: 0.22 }}
            drag={reduce ? false : 'x'}
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.25}
            onDragEnd={(_, info) => {
              if (info.offset.x < -60) go(idx + 1)
              else if (info.offset.x > 60) go(idx - 1)
            }}
            className="flex cursor-grab flex-col items-center px-6 pb-2 pt-4 text-center active:cursor-grabbing"
          >
            <div className="relative">
              <div
                className={`flex h-24 w-24 items-center justify-center rounded-[1.75rem] bg-linear-to-br ${slide.tone} text-white shadow-lg`}
              >
                <Icon className="h-11 w-11" strokeWidth={2.2} aria-hidden />
              </div>
              {ExtraIcon ? (
                <span className="absolute -bottom-2 -right-2 flex h-9 w-9 items-center justify-center rounded-xl bg-white text-slate-700 shadow-md ring-1 ring-slate-200">
                  <ExtraIcon className="h-4.5 w-4.5" aria-hidden />
                </span>
              ) : null}
            </div>

            <h2 className="mt-5 text-xl font-black tracking-tight text-slate-900">{slide.title}</h2>
            <p className="mt-1.5 text-sm font-medium leading-relaxed text-slate-500">{slide.subtitle}</p>

            <ul className="mt-5 w-full space-y-2.5 text-left">
              {slide.points.map((p) => (
                <li
                  key={p}
                  className="flex items-start gap-3 rounded-2xl border border-slate-100 bg-slate-50 px-3.5 py-3"
                >
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
                    <Check className="h-3 w-3" strokeWidth={3.5} aria-hidden />
                  </span>
                  <span className="text-[13px] font-semibold leading-snug text-slate-800">{p}</span>
                </li>
              ))}
            </ul>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="flex justify-center gap-1.5 pb-3 pt-2" aria-hidden>
        {slides.map((_, i) => (
          <span
            key={i}
            className={`h-1.5 rounded-full transition-all duration-300 ${i === idx ? 'w-6 bg-brand' : 'w-1.5 bg-slate-200'}`}
          />
        ))}
      </div>

      <div className="flex gap-2.5 border-t border-slate-100 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3.5">
        {idx > 0 ? (
          <button
            type="button"
            onClick={() => go(idx - 1)}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-700 transition active:scale-95"
            aria-label="Previous"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        ) : null}
        {isLast ? (
          <button
            type="button"
            onClick={onFinish}
            className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-brand text-sm font-black text-white shadow-md shadow-brand/30 transition active:scale-[0.98]"
          >
            <Compass className="h-4.5 w-4.5" aria-hidden />
            Show me the Home screen
          </button>
        ) : (
          <button
            type="button"
            onClick={() => go(idx + 1)}
            className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-brand text-sm font-black text-white shadow-md shadow-brand/30 transition active:scale-[0.98]"
          >
            Next
            <ChevronRight className="h-4.5 w-4.5" aria-hidden />
          </button>
        )}
      </div>
    </motion.div>
  )
}

function GuideTour({ onDone, reduce }) {
  // Only keep the steps whose element is on screen right now (some cards appear conditionally)
  const steps = useMemo(() => TOUR_STEPS.filter((s) => findTarget(s.id)), [])
  const [idx, setIdx] = useState(0)
  const [rect, setRect] = useState(null)
  const step = steps[idx]

  useEffect(() => {
    if (steps.length === 0) onDone()
  }, [steps.length, onDone])

  const measure = useCallback(() => {
    if (!step) return
    const el = findTarget(step.id)
    if (!el) return
    const r = el.getBoundingClientRect()
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height })
  }, [step])

  useLayoutEffect(() => {
    if (!step) return undefined
    const el = findTarget(step.id)
    if (!el) return undefined
    el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    measure()
    const t1 = window.setTimeout(measure, 120)
    const t2 = window.setTimeout(measure, 450)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.clearTimeout(t1)
      window.clearTimeout(t2)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [step, measure, reduce])

  if (!step) return null

  const isLast = idx === steps.length - 1
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const placeAbove = rect ? rect.top + rect.height / 2 > vh / 2 : false

  const hole = rect
    ? {
        top: rect.top - PAD,
        left: rect.left - PAD,
        width: rect.width + PAD * 2,
        height: rect.height + PAD * 2,
      }
    : null

  return (
    <div className="absolute inset-0" role="dialog" aria-modal="true" aria-label={`Guide: ${step.title}`}>
      {hole ? (
        <motion.div
          className="pointer-events-none absolute rounded-2xl ring-[3px] ring-white"
          initial={false}
          animate={hole}
          transition={reduce ? { duration: 0 } : { type: 'spring', damping: 28, stiffness: 260 }}
          style={{ boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.74)' }}
        >
          {!reduce ? (
            <motion.span
              className="absolute inset-0 rounded-2xl ring-2 ring-brand-bright"
              animate={{ opacity: [0.9, 0.2, 0.9], scale: [1, 1.04, 1] }}
              transition={{ duration: 1.6, repeat: Infinity }}
            />
          ) : null}
        </motion.div>
      ) : (
        <div className="absolute inset-0 bg-slate-950/75" />
      )}

      {rect ? (
        <motion.div
          key={step.id}
          initial={reduce ? false : { opacity: 0, y: placeAbove ? 10 : -10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: reduce ? 0 : 0.15 }}
          className="absolute left-4 right-4 mx-auto max-w-sm rounded-3xl bg-white p-4 shadow-2xl"
          style={
            placeAbove
              ? { bottom: Math.max(16, vh - hole.top + 14) }
              : { top: Math.min(vh - 220, hole.top + hole.height + 14) }
          }
        >
          <div className="flex items-center justify-between">
            <span className="rounded-full bg-brand/10 px-2.5 py-1 text-[11px] font-black text-brand">
              {idx + 1} of {steps.length}
            </span>
            <button
              type="button"
              onClick={onDone}
              className="rounded-full px-2.5 py-1 text-xs font-bold text-slate-500 transition hover:bg-slate-100"
            >
              Skip tour
            </button>
          </div>
          <h3 className="mt-2.5 text-base font-black text-slate-900">{step.title}</h3>
          <p className="mt-1 text-[13px] font-medium leading-relaxed text-slate-600">{step.text}</p>

          <div className="mt-4 flex gap-2">
            {idx > 0 ? (
              <button
                type="button"
                onClick={() => setIdx((i) => i - 1)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-slate-200 text-slate-700 transition active:scale-95"
                aria-label="Previous"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => (isLast ? onDone() : setIdx((i) => i + 1))}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-brand text-sm font-black text-white shadow-md shadow-brand/30 transition active:scale-[0.98]"
            >
              {isLast ? 'Got it, start working' : 'Next'}
              {isLast ? <Check className="h-4.5 w-4.5" /> : <ChevronRight className="h-4.5 w-4.5" />}
            </button>
          </div>
        </motion.div>
      ) : null}
    </div>
  )
}

/**
 * @param {{ open: boolean, onClose: () => void, userName?: string, minBalance?: number | null }} props
 */
export function ProviderAppGuide({ open, onClose, userName, minBalance }) {
  const reduce = useReducedMotion()
  const [phase, setPhase] = useState('slides')
  useLockBodyScroll(open)

  useEffect(() => {
    if (open) setPhase('slides')
  }, [open])

  const firstName = String(userName || '').trim().split(/\s+/)[0] || ''
  const slides = useMemo(() => buildSlides({ firstName, minBalance }), [firstName, minBalance])

  if (typeof document === 'undefined') return null

  // Portal to <body> so page transitions (transforms) on ancestors can't shift the overlay
  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          key="provider-app-guide"
          className="fixed inset-0 z-[80] touch-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          {phase === 'slides' ? (
            <div className="absolute inset-0 flex items-end justify-center bg-slate-950/70 backdrop-blur-sm sm:items-center sm:p-4">
              <GuideSlides
                slides={slides}
                reduce={reduce}
                onSkip={onClose}
                onFinish={() => setPhase('tour')}
              />
            </div>
          ) : (
            <GuideTour reduce={reduce} onDone={onClose} />
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}

export default ProviderAppGuide
