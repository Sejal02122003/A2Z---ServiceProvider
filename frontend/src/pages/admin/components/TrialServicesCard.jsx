import { useMemo, useState } from 'react'
import { ChevronLeft, Wrench } from 'lucide-react'

/** Admin chooses which services need a practical trial. Changes save immediately. */
export function TrialServicesCard({ categories, saving, onChange }) {
  const [selectedId, setSelectedId] = useState(null)
  const [selectedSubcat, setSelectedSubcat] = useState(null)
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()

  const selected = categories.find((c) => c._id === selectedId) || null

  const subcategories = useMemo(() => {
    if (!selected) return []
    const byName = new Map()
    for (const s of selected.services) {
      if (!byName.has(s.subcategoryName)) byName.set(s.subcategoryName, [])
      byName.get(s.subcategoryName).push(s)
    }
    return [...byName.entries()].map(([name, services]) => ({ name, services }))
  }, [selected])

  const visibleCategories = useMemo(
    () => categories.filter((c) => c.name.toLowerCase().includes(q)),
    [categories, q]
  )

  const visibleSubcategories = useMemo(
    () => subcategories.filter((sc) => sc.name.toLowerCase().includes(q)),
    [subcategories, q]
  )

  const activeSubcat = selectedSubcat ? subcategories.find((sc) => sc.name === selectedSubcat) || null : null

  const visibleServices = useMemo(
    () => (activeSubcat ? activeSubcat.services.filter((s) => s.name.toLowerCase().includes(q)) : []),
    [activeSubcat, q]
  )

  const selectCategory = (id) => {
    setSelectedId(id)
    setSelectedSubcat(null)
    setSearch('')
  }

  const selectSubcat = (name) => {
    setSelectedSubcat(name)
    setSearch('')
  }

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

      {selected ? (
        <div className="mb-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => selectCategory(null)}
            className="flex items-center gap-1 text-xs font-semibold text-cyan-700 hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Categories
          </button>
          <span className="text-xs text-slate-300">/</span>
          {activeSubcat ? (
            <>
              <button
                type="button"
                onClick={() => selectSubcat(null)}
                className="text-xs font-semibold text-cyan-700 hover:underline"
              >
                {selected.name}
              </button>
              <span className="text-xs text-slate-300">/</span>
              <span className="text-sm font-bold text-slate-900">{activeSubcat.name}</span>
            </>
          ) : (
            <span className="text-sm font-bold text-slate-900">{selected.name}</span>
          )}
        </div>
      ) : null}

      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        placeholder={activeSubcat ? 'Search service' : selected ? 'Search sub category' : 'Search category'}
        className="mb-3 w-full rounded-xl border border-slate-200 px-3.5 py-2 text-sm outline-none focus:border-cyan-500"
      />

      {!selected && (
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {visibleCategories.length === 0 && <p className="text-xs text-slate-500">No categories found.</p>}
          {visibleCategories.map((c) => {
            const onCount = c.services.filter((s) => s.requiresTrial).length
            return (
              <button
                key={c._id}
                type="button"
                onClick={() => selectCategory(c._id)}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-left text-sm font-semibold text-slate-900 hover:border-cyan-300 hover:bg-cyan-50/50"
              >
                <span>{c.name}</span>
                <span className="text-xs font-medium text-slate-400">
                  {onCount}/{c.services.length} need trial
                </span>
              </button>
            )
          })}
        </div>
      )}

      {selected && !activeSubcat && (
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {visibleSubcategories.length === 0 && <p className="text-xs text-slate-500">No sub categories found.</p>}
          {visibleSubcategories.map((sc) => {
            const onCount = sc.services.filter((s) => s.requiresTrial).length
            return (
              <button
                key={sc.name}
                type="button"
                onClick={() => selectSubcat(sc.name)}
                className="flex w-full items-center justify-between rounded-xl border border-slate-200 px-3.5 py-2.5 text-left text-sm font-semibold text-slate-900 hover:border-cyan-300 hover:bg-cyan-50/50"
              >
                <span>{sc.name}</span>
                <span className="text-xs font-medium text-slate-400">
                  {onCount}/{sc.services.length} need trial
                </span>
              </button>
            )
          })}
        </div>
      )}

      {activeSubcat && (
        <div className="max-h-80 overflow-y-auto">
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                onChange(activeSubcat.services.map((s) => s._id), !activeSubcat.services.every((s) => s.requiresTrial))
              }
              className="text-xs font-semibold text-cyan-700 hover:underline disabled:opacity-50"
            >
              {activeSubcat.services.every((s) => s.requiresTrial) ? 'Untick all' : 'Tick all'}
            </button>
          </div>
          {visibleServices.length === 0 ? (
            <p className="text-xs text-slate-500">No services found.</p>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {visibleServices.map((s) => (
                <label key={s._id} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={s.requiresTrial}
                    disabled={saving}
                    onChange={(e) => onChange([s._id], e.target.checked)}
                    className="h-4 w-4 accent-cyan-600"
                  />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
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
