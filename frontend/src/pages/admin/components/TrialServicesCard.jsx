import { useState } from 'react'
import { Wrench } from 'lucide-react'

/** Admin chooses which services need a practical trial. Changes save immediately. */
export function TrialServicesCard({ categories, saving, onChange }) {
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()

  const visible = categories
    .map((c) => ({
      ...c,
      services: c.services.filter((s) => `${c.name} ${s.subcategoryName} ${s.name}`.toLowerCase().includes(q)),
    }))
    .filter((c) => c.services.length > 0)

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-50 text-cyan-600">
          <Wrench className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-slate-900">Services That Need a Trial</h2>
          <p className="text-xs text-slate-500">
            Providers book a trial slot only if they registered for a ticked service. Changes save immediately.
          </p>
        </div>
      </div>

      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        placeholder="Search category or service"
        className="mb-3 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm outline-none focus:border-cyan-500"
      />

      <div className="max-h-80 space-y-3 overflow-y-auto">
        {visible.length === 0 && <p className="text-xs text-slate-500">No services found.</p>}
        {visible.map((c) => {
          const allOn = c.services.every((s) => s.requiresTrial)
          return (
            <div key={c._id} className="rounded-xl border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900">{c.name}</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onChange(c.services.map((s) => s._id), !allOn)}
                  className="text-xs font-semibold text-cyan-700 hover:underline disabled:opacity-50"
                >
                  {allOn ? 'Untick all' : 'Tick all'}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {c.services.map((s) => (
                  <label key={s._id} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={s.requiresTrial}
                      disabled={saving}
                      onChange={(e) => onChange([s._id], e.target.checked)}
                      className="h-4 w-4 accent-cyan-600"
                    />
                    <span>
                      {s.name} <span className="text-slate-400">({s.subcategoryName})</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Picks which trial services a slot is for. Nothing ticked means the slot is open to all. */
export function SlotServicePicker({ categories, value, onChange }) {
  const options = categories.flatMap((c) =>
    c.services.filter((s) => s.requiresTrial || value.includes(s._id)).map((s) => ({ ...s, categoryName: c.name }))
  )

  const toggle = (id) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id])

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] font-bold text-slate-700">
          Services for this slot ({value.length === 0 ? 'all services' : `${value.length} selected`})
        </span>
        {value.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="text-[11px] font-semibold text-cyan-700 hover:underline">
            Open to all services
          </button>
        )}
      </div>
      <div className="max-h-32 space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2">
        {options.length === 0 && <p className="text-[11px] text-slate-500">No services need a trial.</p>}
        {options.map((s) => (
          <label key={s._id} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={value.includes(s._id)}
              onChange={() => toggle(s._id)}
              className="h-3.5 w-3.5 accent-cyan-600"
            />
            <span>
              {s.name} <span className="text-slate-400">({s.categoryName})</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  )
}
