import { formatRoleText } from '../../constants/userRoles.js'
import { useCallback, useEffect, useState } from 'react'
import { Download, Loader2, RefreshCw, Save, Search, X } from 'lucide-react'
import { adminReferralApi } from '../../api/referralApi.js'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'

const PROGRAMS = {
  C2C: { title: 'Customer invites customer', order: 'order' },
  P2P: { title: 'Provider invites provider', order: 'job' },
  P2C: { title: 'Provider invites customer', order: 'order' },
  C2P: { title: 'Customer invites provider', order: 'job' },
}

const STATUS_VIEW = {
  PENDING: ['Waiting for order', 'bg-amber-50 text-amber-800 border-amber-200'],
  UNDER_REVIEW: ['Needs review', 'bg-blue-50 text-blue-700 border-blue-200'],
  QUALIFIED: ['On hold', 'bg-indigo-50 text-indigo-700 border-indigo-200'],
  REWARDED: ['Rewarded', 'bg-emerald-50 text-emerald-700 border-emerald-200'],
  EXPIRED: ['Expired', 'bg-slate-100 text-slate-600 border-slate-200'],
  REJECTED: ['Rejected', 'bg-rose-50 text-rose-700 border-rose-200'],
  REVERSED: ['Reversed', 'bg-rose-50 text-rose-700 border-rose-200'],
}

const FLAG_LABELS = {
  COMPLETION_NOT_VERIFIED: 'No record that the provider or admin completed the job',
  CASH_NOT_CONFIRMED_BY_PROVIDER: 'Cash confirmed only by the customer',
  COMPLETED_TOO_FAST: 'Job completed within 5 minutes of starting',
  SHARED_DEVICE: 'Both accounts used the same device',
  HIGH_VELOCITY: 'Many signups for this referrer in a short time',
  SAME_ADDRESS: "Order is at the referrer's saved address",
  REPEATED_PROVIDER: "Same provider keeps serving this referrer's referrals",
  BUDGET_EXHAUSTED: 'Referral budget is used up',
  ORDER_CHANGED_AFTER_REWARD: 'Order was changed after the reward was paid',
}

const AMOUNT_FIELDS = [
  ['referrerAmount', 'Referrer gets (₹)'],
  ['refereeAmount', 'New account gets (₹)'],
  ['minOrderAmount', 'Minimum order value (₹)'],
]
const LIMIT_FIELDS = [
  ['requiredOrders', 'Completed orders required', 1],
  ['validityDays', 'Days to place the order (0 = no limit)', 0],
  ['holdDays', 'Hold days before credit', 0],
  ['maxRewardsPerReferrerPerMonth', 'Max per referrer each month (0 = no limit)', 0],
]
const PAYMENT_METHODS = ['CASH', 'ONLINE', 'WALLET']

const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—')
const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-brand'

function StatusBadge({ status }) {
  const [label, style] = STATUS_VIEW[status] || [status, 'bg-slate-100 text-slate-600 border-slate-200']
  return <span className={`inline-flex whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-bold ${style}`}>{label}</span>
}

function Field({ label, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-bold text-slate-600">{label}</span>
      {children}
    </label>
  )
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm font-bold text-slate-800">
      <input type="checkbox" className="h-4 w-4 accent-brand" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

// ─── Overview ────────────────────────────────────────────────────────────────

function Overview({ stats }) {
  if (!stats) return null
  const budgetLeft = stats.budget.total > 0 ? inr(Math.max(0, stats.budget.total - stats.budget.spent)) : 'No limit'
  const tiles = [
    ['Referred signups', stats.total],
    ['Rewarded', stats.byStatus.REWARDED],
    ['Need review', stats.byStatus.UNDER_REVIEW],
    ['Paid out', inr(stats.totalPaid)],
    ['May still be paid', inr(stats.openLiability)],
    ['Budget left', budgetLeft],
    ['Reversed', stats.byStatus.REVERSED],
    ['Not recovered', inr(stats.unrecovered)],
  ]
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map(([label, value]) => (
          <GlassPanel key={label} className="p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-extrabold text-slate-900">{value}</p>
          </GlassPanel>
        ))}
      </div>
      <GlassPanel className="overflow-x-auto p-4">
        <table className="w-full min-w-[480px] text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th className="py-2">Program</th>
              <th>Signups</th>
              <th>Rewarded</th>
              <th>Conversion</th>
              <th>Paid</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(stats.byProgram).map(([key, p]) => (
              <tr key={key} className="border-t border-slate-100">
                <td className="py-2 font-bold text-slate-800">{PROGRAMS[key].title}</td>
                <td>{p.signups}</td>
                <td>{p.rewarded}</td>
                <td>{p.signups ? `${Math.round((p.rewarded / p.signups) * 100)}%` : '—'}</td>
                <td>{inr(p.paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </GlassPanel>
    </div>
  )
}

// ─── Settings ────────────────────────────────────────────────────────────────

function Settings({ initial, onSaved, notify }) {
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)

  useEffect(() => setForm(initial), [initial])
  if (!form) return null

  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const setProgram = (key, patch) =>
    setForm((f) => ({ ...f, programs: { ...f.programs, [key]: { ...f.programs[key], ...patch } } }))

  const save = async (event) => {
    event.preventDefault()
    const { enabled, totalBudget, lateApplyDays, shareMessage, termsText, programs } = form
    setSaving(true)
    try {
      const res = await adminReferralApi.updateSettings({ enabled, totalBudget, lateApplyDays, shareMessage, termsText, programs })
      onSaved(res.data.settings)
      notify('Referral settings saved')
    } catch (e) {
      notify(e.message || 'Could not save settings', true)
    } finally {
      setSaving(false)
    }
  }

  const noReward = Object.entries(form.programs).filter(
    ([, p]) => p.enabled && !Number(p.referrerAmount) && !Number(p.refereeAmount),
  )

  return (
    <form onSubmit={save} className="space-y-4">
      <GlassPanel className="space-y-4 p-5">
        <Toggle label="Referral system is on" checked={form.enabled} onChange={(enabled) => set({ enabled })} />
        <p className="text-xs text-slate-500">
          Amount and rule changes apply to new signups. People already referred keep what they were promised when they joined.
        </p>
        {form.enabled && noReward.length > 0 ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-800">
            Set an amount for: {noReward.map(([key]) => PROGRAMS[key].title).join(', ')}. These are on but pay ₹0.
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Total budget (₹, 0 = no limit)">
            <input type="number" min="0" className={inputClass} value={form.totalBudget} onChange={(e) => set({ totalBudget: e.target.value })} />
          </Field>
          <Field label="Spent so far">
            <input className={`${inputClass} bg-slate-50`} value={inr(form.spentBudget)} readOnly />
          </Field>
          <Field label="Days to add a code after signup">
            <input type="number" min="0" max="365" className={inputClass} value={form.lateApplyDays} onChange={(e) => set({ lateApplyDays: e.target.value })} />
          </Field>
        </div>
        <Field label="Share message ({code} and {link} are filled in)">
          <textarea rows={2} maxLength={500} className={inputClass} value={form.shareMessage} onChange={(e) => set({ shareMessage: e.target.value })} />
        </Field>
        <Field label="Terms shown to users">
          <textarea rows={4} maxLength={4000} className={inputClass} value={form.termsText || ''} onChange={(e) => set({ termsText: e.target.value })} />
        </Field>
      </GlassPanel>

      <div className="grid gap-4 xl:grid-cols-2">
        {Object.entries(PROGRAMS).map(([key, meta]) => {
          const p = form.programs[key]
          return (
            <GlassPanel key={key} className="space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-slate-900">{meta.title}</h3>
                <Toggle label="On" checked={p.enabled} onChange={(enabled) => setProgram(key, { enabled })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {AMOUNT_FIELDS.map(([field, label]) => (
                  <Field key={field} label={label}>
                    <input type="number" min="0" step="any" className={inputClass} value={p[field]} onChange={(e) => setProgram(key, { [field]: e.target.value })} />
                  </Field>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {LIMIT_FIELDS.map(([field, label, min]) => (
                  <Field key={field} label={label}>
                    <input type="number" min={min} step="1" className={inputClass} value={p[field]} onChange={(e) => setProgram(key, { [field]: e.target.value })} />
                  </Field>
                ))}
              </div>
              <div>
                <p className="mb-1 text-xs font-bold text-slate-600">Payment methods that count</p>
                <div className="flex flex-wrap gap-4">
                  {PAYMENT_METHODS.map((m) => (
                    <Toggle
                      key={m}
                      label={m}
                      checked={p.paymentMethods.includes(m)}
                      onChange={(on) =>
                        setProgram(key, { paymentMethods: on ? [...p.paymentMethods, m] : p.paymentMethods.filter((x) => x !== m) })
                      }
                    />
                  ))}
                </div>
              </div>
              <Toggle
                label={`No reward if the referrer is on the other side of the ${meta.order}`}
                checked={p.blockSameParty}
                onChange={(blockSameParty) => setProgram(key, { blockSameParty })}
              />
            </GlassPanel>
          )
        })}
      </div>

      <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save settings
      </button>
    </form>
  )
}

// ─── Detail drawer ───────────────────────────────────────────────────────────

function Person({ title, person, onBlock }) {
  return (
    <div className="rounded-2xl border border-slate-200 p-3">
      <p className="text-[11px] font-bold uppercase text-slate-500">{title}</p>
      {person ? (
        <>
          <p className="text-sm font-bold text-slate-900">{person.fullName || 'No name'}</p>
          <p className="text-xs text-slate-500">{person.phone} · {formatRoleText(person.role)}{person.isActive === false ? ' · inactive' : ''}</p>
          {onBlock ? (
            <button type="button" onClick={() => onBlock(person)} className="mt-2 text-xs font-bold text-rose-600 underline">
              {person.referralBlocked ? 'Unblock referrer' : 'Block referrer'}
            </button>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-slate-500">Account deleted</p>
      )}
    </div>
  )
}

function Detail({ id, onClose, onChanged, notify }) {
  const [data, setData] = useState(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await adminReferralApi.getOne(id)
      setData(res.data)
    } catch (e) {
      notify(e.message || 'Could not load referral', true)
      onClose()
    }
  }, [id, notify, onClose])

  useEffect(() => {
    load()
  }, [load])

  const run = async (work) => {
    setBusy(true)
    try {
      const res = await work()
      notify(res.message)
      setReason('')
      await load()
      onChanged()
    } catch (e) {
      notify(e.message || 'Action failed', true)
    } finally {
      setBusy(false)
    }
  }

  const decide = (action) => {
    if (!reason.trim()) return notify('Please enter a reason', true)
    if (action === 'reverse' && !window.confirm('Take this reward back from the wallets?')) return undefined
    return run(() => adminReferralApi.decide(id, action, reason.trim()))
  }

  const toggleBlock = (person) => run(() => adminReferralApi.setReferrerBlocked(person._id, !person.referralBlocked))

  const r = data?.referral
  const actions = r
    ? [
        ['UNDER_REVIEW', 'QUALIFIED'].includes(r.status) && ['approve', 'Approve', 'bg-emerald-600'],
        ['PENDING', 'UNDER_REVIEW', 'QUALIFIED'].includes(r.status) && ['reject', 'Reject', 'bg-rose-600'],
        r.status === 'REWARDED' && ['reverse', 'Reverse reward', 'bg-rose-600'],
      ].filter(Boolean)
    : []

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" role="dialog" aria-modal="true">
      <div className="h-full w-full max-w-lg overflow-y-auto bg-white p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-extrabold text-slate-900">Referral</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </div>
        {!r ? (
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-brand" />
        ) : (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={r.status} />
              <span className="font-bold text-slate-700">{PROGRAMS[r.program].title}</span>
              <span className="font-mono text-xs text-slate-500">{r.codeUsed}</span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Person title="Referrer" person={r.referrerId} onBlock={toggleBlock} />
              <Person title="New account" person={r.refereeId} />
            </div>

            {r.fraudFlags?.length ? (
              <ul className="list-disc rounded-2xl border border-amber-200 bg-amber-50 py-3 pl-7 pr-3 text-xs font-semibold text-amber-900">
                {r.fraudFlags.map((f) => <li key={f}>{FLAG_LABELS[f] || f}</li>)}
              </ul>
            ) : null}

            <div className="rounded-2xl border border-slate-200 p-3 text-xs text-slate-600">
              <p>Promised at signup: referrer {inr(r.rulesSnapshot.referrerAmount)}, new account {inr(r.rulesSnapshot.refereeAmount)}</p>
              <p>Minimum order {inr(r.rulesSnapshot.minOrderAmount)} · orders required {r.rulesSnapshot.requiredOrders}</p>
              <p>Joined {when(r.createdAt)} · expires {when(r.expiresAt)}</p>
              {['referrer', 'referee'].map((side) => {
                const reward = r.rewards?.[side]
                return reward && reward.status !== 'PENDING' ? (
                  <p key={side}>
                    {side === 'referrer' ? 'Referrer' : 'New account'}: {reward.status.toLowerCase()} {inr(reward.amount)}
                    {reward.skipReason ? ` (${reward.skipReason.replaceAll('_', ' ').toLowerCase()})` : ''}
                    {reward.unrecoveredAmount > 0 ? `, ${inr(reward.unrecoveredAmount)} not recovered` : ''}
                  </p>
                ) : null
              })}
              {r.rejectionReason ? <p>Reason: {r.rejectionReason}</p> : null}
            </div>

            <div>
              <p className="mb-1 font-bold text-slate-900">Qualifying orders</p>
              {data.bookings.length === 0 ? <p className="text-xs text-slate-500">None yet</p> : null}
              {data.bookings.map((b) => (
                <div key={b._id} className="mb-2 rounded-xl border border-slate-200 p-3 text-xs text-slate-600">
                  <p className="font-bold text-slate-800">#{String(b._id).slice(-6).toUpperCase()} · {b.serviceName || 'Service'} · {inr(b.basePrice)}</p>
                  <p>{b.status} · {b.paymentMethod} · {b.paymentStatus}</p>
                  <p>Completed by {formatRoleText(b.completedBy?.role || 'unknown')}{b.paymentMethod === 'CASH' ? ` · cash confirmed by ${formatRoleText(b.cashConfirmedBy?.role || 'unknown')}` : ''}</p>
                </div>
              ))}
            </div>

            {data.transactions.length ? (
              <div>
                <p className="mb-1 font-bold text-slate-900">Wallet entries</p>
                {data.transactions.map((t) => (
                  <p key={t._id} className="text-xs text-slate-600">
                    {when(t.createdAt)} · {t.type === 'CREDIT' ? '+' : '−'}{inr(t.amount)} · {t.description}
                  </p>
                ))}
              </div>
            ) : null}

            <div>
              <p className="mb-1 font-bold text-slate-900">History</p>
              {r.history.map((h) => (
                <p key={h._id} className="text-xs text-slate-600">
                  {when(h.at)} · {STATUS_VIEW[h.to]?.[0] || h.to} · {h.reason}{h.by?.fullName ? ` (${h.by.fullName})` : ''}
                </p>
              ))}
            </div>

            {actions.length ? (
              <div className="space-y-2 border-t border-slate-200 pt-4">
                <textarea rows={2} className={inputClass} placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex gap-2">
                  {actions.map(([action, label, color]) => (
                    <button key={action} type="button" disabled={busy} onClick={() => decide(action)} className={`flex-1 rounded-xl py-2.5 text-sm font-bold text-white disabled:opacity-50 ${color}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-slate-500">Approving clears the warnings or hold. Money is credited only for a completed and paid order.</p>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── List ────────────────────────────────────────────────────────────────────

const csvCell = (value) => {
  const text = String(value ?? '')
  // A leading quote stops spreadsheet apps from running a cell as a formula
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}

function downloadCsv(rows) {
  const header = ['Joined', 'Program', 'Status', 'Referrer', 'Referrer phone', 'New account', 'New phone', 'Referrer amount', 'New account amount', 'Flags']
  const lines = rows.map((r) => [
    new Date(r.createdAt).toISOString(),
    r.program,
    r.status,
    r.referrerId?.fullName,
    r.referrerId?.phone,
    r.refereeId?.fullName,
    r.refereeId?.phone,
    r.rulesSnapshot?.referrerAmount,
    r.rulesSnapshot?.refereeAmount,
    r.fraudFlags?.join(' '),
  ])
  const blob = new Blob([[header, ...lines].map((l) => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'referrals.csv'
  link.click()
  URL.revokeObjectURL(link.href)
}

function ReferralList({ reviewOnly, onChanged, notify }) {
  const [filters, setFilters] = useState({ program: '', status: '', search: '', from: '', to: '' })
  const [page, setPage] = useState(1)
  const [data, setData] = useState({ referrals: [], total: 0, pages: 1 })
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState(null)

  const params = reviewOnly ? { ...filters, status: 'UNDER_REVIEW' } : filters
  const query = JSON.stringify(params)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminReferralApi.list({ ...JSON.parse(query), page, limit: 20 })
      setData(res.data)
    } catch (e) {
      notify(e.message || 'Could not load referrals', true)
    } finally {
      setLoading(false)
    }
  }, [query, page, notify])

  useEffect(() => {
    const timer = setTimeout(load, 300) // wait for typing to pause
    return () => clearTimeout(timer)
  }, [load])

  const filter = (patch) => {
    setPage(1)
    setFilters((f) => ({ ...f, ...patch }))
  }

  const exportCsv = async () => {
    try {
      const res = await adminReferralApi.list({ ...params, page: 1, limit: 2000 })
      downloadCsv(res.data.referrals)
      if (res.data.total > res.data.referrals.length) notify(`Exported the newest ${res.data.referrals.length}. Narrow the dates for the rest.`)
    } catch (e) {
      notify(e.message || 'Export failed', true)
    }
  }

  const closeDetail = useCallback(() => setOpenId(null), [])
  const changed = () => {
    load()
    onChanged()
  }

  return (
    <div className="space-y-3">
      <GlassPanel className="flex flex-wrap items-end gap-3 p-4">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input className={`${inputClass} pl-9`} placeholder="Name, phone or code" value={filters.search} onChange={(e) => filter({ search: e.target.value })} />
        </div>
        <select className={`${inputClass} w-auto`} aria-label="Program" value={filters.program} onChange={(e) => filter({ program: e.target.value })}>
          <option value="">All programs</option>
          {Object.entries(PROGRAMS).map(([key, p]) => <option key={key} value={key}>{p.title}</option>)}
        </select>
        {!reviewOnly ? (
          <select className={`${inputClass} w-auto`} aria-label="Status" value={filters.status} onChange={(e) => filter({ status: e.target.value })}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_VIEW).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
          </select>
        ) : null}
        <input type="date" className={`${inputClass} w-auto`} aria-label="From date" value={filters.from} onChange={(e) => filter({ from: e.target.value })} />
        <input type="date" className={`${inputClass} w-auto`} aria-label="To date" value={filters.to} onChange={(e) => filter({ to: e.target.value })} />
        <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700">
          <Download className="h-4 w-4" /> CSV
        </button>
      </GlassPanel>

      <GlassPanel className="overflow-x-auto p-2">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th className="p-3">Referrer</th>
              <th className="p-3">New account</th>
              <th className="p-3">Program</th>
              <th className="p-3">Amounts</th>
              <th className="p-3">Status</th>
              <th className="p-3">Joined</th>
            </tr>
          </thead>
          <tbody>
            {data.referrals.map((r) => (
              <tr key={r._id} onClick={() => setOpenId(r._id)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50">
                <td className="p-3">
                  <button type="button" className="text-left font-bold text-slate-900 underline-offset-2 hover:underline">{r.referrerId?.fullName || 'Deleted'}</button>
                  <p className="text-xs text-slate-500">{r.referrerId?.phone}</p>
                </td>
                <td className="p-3">
                  <p className="font-bold text-slate-900">{r.refereeId?.fullName || 'Deleted'}</p>
                  <p className="text-xs text-slate-500">{r.refereeId?.phone}</p>
                </td>
                <td className="p-3 text-xs font-bold text-slate-600">{PROGRAMS[r.program].title}</td>
                <td className="p-3 text-xs">{inr(r.rulesSnapshot?.referrerAmount)} + {inr(r.rulesSnapshot?.refereeAmount)}</td>
                <td className="p-3"><StatusBadge status={r.status} /></td>
                <td className="p-3 text-xs text-slate-500">{when(r.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading ? <Loader2 className="mx-auto my-6 h-6 w-6 animate-spin text-brand" /> : null}
        {!loading && data.referrals.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">{reviewOnly ? 'Nothing is waiting for review.' : 'No referrals found.'}</p>
        ) : null}
      </GlassPanel>

      <div className="flex items-center justify-between text-sm text-slate-600">
        <span>{data.total} total</span>
        <div className="flex items-center gap-2">
          <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Previous</button>
          <span>{page} / {data.pages}</span>
          <button type="button" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)} className="rounded-lg border border-slate-200 px-3 py-1.5 font-bold disabled:opacity-40">Next</button>
        </div>
      </div>

      {openId ? <Detail id={openId} onClose={closeDetail} onChanged={changed} notify={notify} /> : null}
    </div>
  )
}

// ─── Page ────────────────────────────────────────────────────────────────────

const TABS = [
  ['overview', 'Overview'],
  ['settings', 'Amounts & Settings'],
  ['referrals', 'Referrals'],
  ['review', 'Review queue'],
]

export default function AdminReferralsPage() {
  const [tab, setTab] = useState('overview')
  const [stats, setStats] = useState(null)
  const [settings, setSettings] = useState(null)
  const [toast, setToast] = useState(null)

  const notify = useCallback((message, isError = false) => {
    setToast({ message, isError })
    setTimeout(() => setToast(null), 4000)
  }, [])

  const loadStats = useCallback(async () => {
    try {
      const res = await adminReferralApi.getStats()
      setStats(res.data)
    } catch (e) {
      notify(e.message || 'Could not load statistics', true)
    }
  }, [notify])

  const loadSettings = useCallback(async () => {
    try {
      const res = await adminReferralApi.getSettings()
      setSettings(res.data.settings)
    } catch (e) {
      notify(e.message || 'Could not load settings', true)
    }
  }, [notify])

  useEffect(() => {
    loadStats()
    loadSettings()
  }, [loadStats, loadSettings])

  return (
    <div className="space-y-5 pb-12">
      {toast ? (
        <p role="status" className={`fixed left-4 right-4 top-20 z-[60] mx-auto max-w-lg rounded-xl border px-4 py-3 text-sm font-bold shadow-xl ${toast.isError ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {toast.message}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-full border px-4 py-2 text-sm font-bold ${tab === key ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-white text-slate-700'}`}
            >
              {label}
              {key === 'review' && stats?.byStatus.UNDER_REVIEW ? ` (${stats.byStatus.UNDER_REVIEW})` : ''}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => { loadStats(); loadSettings() }} className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-600">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      {settings && !settings.enabled ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-800">
          The referral system is off. Set the amounts under Amounts &amp; Settings, then switch it on.
        </p>
      ) : null}

      {tab === 'overview' ? <Overview stats={stats} /> : null}
      {tab === 'settings' ? <Settings initial={settings} onSaved={(s) => { setSettings(s); loadStats() }} notify={notify} /> : null}
      {tab === 'referrals' ? <ReferralList key="all" onChanged={loadStats} notify={notify} /> : null}
      {tab === 'review' ? <ReferralList key="review" reviewOnly onChanged={loadStats} notify={notify} /> : null}
    </div>
  )
}
