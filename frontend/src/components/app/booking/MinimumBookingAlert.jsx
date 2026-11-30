import { AlertTriangle, ArrowRight } from 'lucide-react'

function formatInr(amount) {
  return `₹${Number(amount || 0).toLocaleString('en-IN')}`
}

export function MinimumBookingAlert({
  minimumBooking,
  actionLabel,
  onAction,
  compact = false,
  className = '',
}) {
  if (!minimumBooking || minimumBooking.isMet !== false || !(minimumBooking.minimumAmount > 0)) {
    return null
  }

  const { minimumAmount, currentAmount, shortfall } = minimumBooking

  return (
    <div
      role="alert"
      className={`rounded-2xl border border-rose-200 bg-rose-50/90 text-rose-950 shadow-2xs ${
        compact ? 'p-3' : 'p-3.5 sm:p-4'
      } ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
          <AlertTriangle className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="text-xs font-extrabold uppercase tracking-wide text-rose-900">
              Minimum Booking Required: {formatInr(minimumAmount)}
            </p>
            {shortfall > 0 && (
              <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-black text-white">
                Add {formatInr(shortfall)} more
              </span>
            )}
          </div>
          <p className="text-xs font-medium leading-relaxed text-rose-800">
            Your current booking amount is{' '}
            <span className="font-bold text-rose-950">{formatInr(currentAmount)}</span>, which is below
            the <span className="font-bold text-rose-950">{formatInr(minimumAmount)}</span> minimum booking
            amount fixed by admin.
          </p>
          {actionLabel && typeof onAction === 'function' && (
            <button
              type="button"
              onClick={onAction}
              className="mt-1 inline-flex items-center gap-1 rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-800 shadow-2xs transition hover:bg-rose-100/70"
            >
              <span>{actionLabel}</span>
              <ArrowRight className="h-3 w-3" aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
