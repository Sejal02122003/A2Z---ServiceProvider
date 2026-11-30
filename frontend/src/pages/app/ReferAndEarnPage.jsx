import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Gift, Loader2, Share2, Users } from 'lucide-react'
import { AppStackScreenHeader } from '../../components/app/AppStackScreenHeader.jsx'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'
import { referralApi } from '../../api/referralApi.js'
import { cleanReferralCode } from '../../lib/referralCodeStorage.js'

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`

const STATUS_VIEW = {
  PENDING: { label: 'Waiting for first order', style: 'bg-amber-50 text-amber-800 border-amber-200' },
  UNDER_REVIEW: { label: 'Under review', style: 'bg-blue-50 text-blue-700 border-blue-200' },
  QUALIFIED: { label: 'Reward on hold', style: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  REWARDED: { label: 'Credited', style: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  EXPIRED: { label: 'Expired', style: 'bg-slate-100 text-slate-600 border-slate-200' },
  REJECTED: { label: 'Not eligible', style: 'bg-rose-50 text-rose-700 border-rose-200' },
  REVERSED: { label: 'Reversed', style: 'bg-rose-50 text-rose-700 border-rose-200' },
}

/** "their first order" / "2 completed orders", worded for the kind of account invited */
function orderPhrase(requiredOrders, invites) {
  const noun = invites === 'provider' ? 'job' : 'order'
  return requiredOrders > 1 ? `${requiredOrders} completed and paid ${noun}s` : `their first completed and paid ${noun}`
}

export default function ReferAndEarnPage() {
  const [summary, setSummary] = useState(null)
  const [referrals, setReferrals] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [code, setCode] = useState('')
  const [applying, setApplying] = useState(false)

  const load = useCallback(async () => {
    try {
      const [summaryRes, listRes] = await Promise.all([referralApi.getMySummary(), referralApi.getMyReferrals()])
      setSummary(summaryRes.data)
      setReferrals(listRes.data?.referrals || [])
      setError('')
    } catch (e) {
      setError(e.message || 'Could not load referrals')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const flash = (message) => {
    setNotice(message)
    setTimeout(() => setNotice(''), 3000)
  }

  const linkFor = (offer) => `${window.location.origin}${offer.linkPath}`

  const messageFor = (offer) => {
    const link = linkFor(offer)
    const base = String(summary.shareMessage || '').replaceAll('{code}', summary.code).replaceAll('{link}', link)
    const withLink = base.includes(link) ? base : `${base} ${link}`.trim()
    return offer.theyGet > 0
      ? `${withLink}\nYou get ${inr(offer.theyGet)} after ${orderPhrase(offer.requiredOrders, offer.invites).replace('their', 'your')}.`
      : withLink
  }

  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text)
      flash(`${label} copied`)
    } catch {
      flash('Could not copy. Press and hold to copy it.')
    }
  }

  const share = async (offer) => {
    const text = messageFor(offer)
    if (navigator.share) {
      try {
        await navigator.share({ text })
        return
      } catch (e) {
        if (e?.name === 'AbortError') return
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer')
  }

  const apply = async (event) => {
    event.preventDefault()
    if (!code) return
    setApplying(true)
    try {
      const res = await referralApi.applyCode(code)
      flash(res.message)
      setCode('')
      await load()
    } catch (e) {
      setError(e.message || 'Could not apply the code')
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="space-y-4 pb-24">
      <AppStackScreenHeader title="Refer & Earn" />

      {error ? <p className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      {notice ? (
        <p className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">
          <Check className="h-4 w-4 shrink-0" aria-hidden /> {notice}
        </p>
      ) : null}

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-7 w-7 animate-spin text-brand" aria-label="Loading" />
        </div>
      ) : summary ? (
        <>
          {summary.myReward && summary.myReward.amount > 0 && ['PENDING', 'QUALIFIED', 'UNDER_REVIEW'].includes(summary.myReward.status) ? (
            <GlassPanel className="p-4">
              <p className="text-sm font-bold text-slate-900">Your welcome reward: {inr(summary.myReward.amount)}</p>
              <p className="mt-1 text-xs text-slate-600">
                {summary.myReward.status === 'PENDING'
                  ? `Credited after ${summary.myReward.requiredOrders > 1 ? `${summary.myReward.requiredOrders} orders are` : 'your first order is'} completed and paid${summary.myReward.minOrderAmount > 0 ? ` (minimum ${inr(summary.myReward.minOrderAmount)})` : ''}.`
                  : STATUS_VIEW[summary.myReward.status].label}
              </p>
            </GlassPanel>
          ) : null}

          {!summary.enabled || summary.offers.length === 0 ? (
            <GlassPanel className="p-6 text-center">
              <Gift className="mx-auto h-8 w-8 text-slate-300" aria-hidden />
              <p className="mt-2 text-sm font-bold text-slate-700">Referrals are not available right now</p>
            </GlassPanel>
          ) : (
            <>
              <GlassPanel className="p-4 text-center">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Your referral code</p>
                <p className="mt-1 break-all font-mono text-3xl font-extrabold tracking-widest text-slate-900">{summary.code}</p>
                <button
                  type="button"
                  onClick={() => copy(summary.code, 'Code')}
                  className="mt-3 inline-flex items-center gap-2 rounded-full border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700"
                >
                  <Copy className="h-4 w-4" aria-hidden /> Copy code
                </button>
              </GlassPanel>

              {summary.offers.map((offer) => (
                <GlassPanel key={offer.program} className="space-y-3 p-4">
                  <p className="text-sm font-bold text-slate-900">
                    Invite a {offer.invites === 'provider' ? 'service provider' : 'customer'}
                  </p>
                  <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">
                    {offer.youGet > 0 ? <li>You get <strong>{inr(offer.youGet)}</strong></li> : null}
                    {offer.theyGet > 0 ? <li>They get <strong>{inr(offer.theyGet)}</strong></li> : null}
                    <li>
                      Paid only after <strong>{orderPhrase(offer.requiredOrders, offer.invites)}</strong>. Signing up alone earns nothing.
                    </li>
                    {offer.invites === 'provider' ? <li>They must also have verified KYC</li> : null}
                    {offer.minOrderAmount > 0 ? <li>Minimum order value: {inr(offer.minOrderAmount)}</li> : null}
                    {offer.validityDays > 0 ? <li>The order must be placed within {offer.validityDays} days of signup</li> : null}
                    {offer.holdDays > 0 ? <li>Credited {offer.holdDays} days after the order succeeds</li> : null}
                  </ul>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => share(offer)}
                      className="flex flex-1 items-center justify-center gap-2 rounded-full bg-brand py-2.5 text-xs font-bold text-white"
                    >
                      <Share2 className="h-4 w-4" aria-hidden /> Share
                    </button>
                    <button
                      type="button"
                      onClick={() => copy(linkFor(offer), 'Link')}
                      className="flex flex-1 items-center justify-center gap-2 rounded-full border border-slate-200 py-2.5 text-xs font-bold text-slate-700"
                    >
                      <Copy className="h-4 w-4" aria-hidden /> Copy link
                    </button>
                  </div>
                </GlassPanel>
              ))}
            </>
          )}

          {summary.canApplyCode ? (
            <GlassPanel className="p-4">
              <form onSubmit={apply} className="space-y-2">
                <label htmlFor="referral-apply" className="block text-sm font-bold text-slate-900">Have a referral code?</label>
                <div className="flex gap-2">
                  <input
                    id="referral-apply"
                    value={code}
                    onChange={(e) => setCode(cleanReferralCode(e.target.value))}
                    placeholder="Enter code"
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm uppercase"
                  />
                  <button type="submit" disabled={applying || !code} className="rounded-xl bg-brand px-4 text-xs font-bold text-white disabled:opacity-50">
                    {applying ? 'Applying…' : 'Apply'}
                  </button>
                </div>
              </form>
            </GlassPanel>
          ) : null}

          <div className="grid grid-cols-3 gap-2">
            {[
              ['Invited', summary.totals.invited],
              ['Rewarded', summary.totals.byStatus.REWARDED || 0],
              ['Earned', inr(summary.totals.earned)],
            ].map(([label, value]) => (
              <GlassPanel key={label} className="p-3 text-center">
                <p className="text-lg font-extrabold text-slate-900">{value}</p>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
              </GlassPanel>
            ))}
          </div>

          {summary.totals.notWithdrawable > 0 ? (
            <p className="rounded-2xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
              {inr(summary.totals.notWithdrawable)} of your wallet is referral reward. It is used for platform charges and cannot be withdrawn.
            </p>
          ) : null}

          <div className="space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Users className="h-4 w-4" aria-hidden /> People you invited
            </h2>
            {referrals.length === 0 ? (
              <GlassPanel className="p-5 text-center text-xs text-slate-500">Nobody has joined with your code yet.</GlassPanel>
            ) : (
              referrals.map((r) => {
                const view = STATUS_VIEW[r.status] || STATUS_VIEW.PENDING
                return (
                  <GlassPanel key={r.id} className="flex items-center justify-between gap-3 p-3.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900">
                        {r.name} {r.phoneEnd ? <span className="font-medium text-slate-400">••{r.phoneEnd}</span> : null}
                      </p>
                      <p className="text-[11px] text-slate-500">Joined {new Date(r.joinedAt).toLocaleDateString('en-IN')}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <span className={`inline-flex rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${view.style}`}>{view.label}</span>
                      <p className={`mt-1 text-sm font-extrabold ${r.paid ? 'text-emerald-600' : 'text-slate-400'}`}>
                        {r.paid ? '+' : ''}{inr(r.amount)}
                      </p>
                    </div>
                  </GlassPanel>
                )
              })
            )}
          </div>

          {summary.termsText ? (
            <GlassPanel className="p-4">
              <p className="text-sm font-bold text-slate-900">Terms</p>
              <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-600">{summary.termsText}</p>
            </GlassPanel>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
