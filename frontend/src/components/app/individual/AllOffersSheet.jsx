import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  AppBottomSheetBackdrop,
  AppBottomSheetChrome,
  AppBottomSheetPanel,
} from '../../app-ui/feedback/AppBottomSheet.jsx'
import { appSpring } from '../appMotion.js'
import { getCategoryImageUrl, onCategoryImgError } from '../../../lib/labourCategoryDisplay.js'
import { ServiceOfferBadge } from '../services/ServiceOfferBadge.jsx'

/** Popup listing every service that currently has an offer. */
export function AllOffersSheet({ open, onClose, offers, onSelectService }) {
  const reduce = useReducedMotion()

  const sheet = (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="all-offers"
          className="fixed inset-0 z-[200] flex items-end justify-center sm:items-center sm:p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="presentation"
        >
          <AppBottomSheetBackdrop onClose={onClose} />
          <motion.div
            className="relative z-10 flex max-h-[min(88dvh,720px)] w-full max-w-md flex-col"
            initial={reduce ? false : { y: 48 }}
            animate={{ y: 0 }}
            exit={reduce ? undefined : { y: 32 }}
            transition={reduce ? { duration: 0.2 } : appSpring}
          >
            <AppBottomSheetPanel className="flex max-h-[min(88dvh,720px)] flex-col rounded-t-[1.75rem] sm:rounded-3xl">
              <AppBottomSheetChrome
                onClose={onClose}
                title={<h2 className="text-base font-black tracking-tight text-slate-900">All offers</h2>}
                subtitle={
                  <p className="mt-0.5 text-xs font-medium text-slate-500">
                    {offers.length} offer{offers.length === 1 ? '' : 's'} available
                  </p>
                }
              />
              <ul className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                {offers.map((item) => {
                  const { offer, parentCat } = item
                  const imgUrl = item.iconUrl
                    ? getCategoryImageUrl({ name: item.name, imageUrl: item.iconUrl })
                    : getCategoryImageUrl(parentCat)

                  return (
                    <li
                      key={String(item._id)}
                      className="flex gap-3 rounded-2xl border border-amber-200/60 bg-white p-2.5 shadow-sm"
                    >
                      <img
                        src={imgUrl}
                        alt=""
                        className="h-20 w-20 shrink-0 rounded-xl bg-slate-100 object-cover"
                        loading="lazy"
                        onError={onCategoryImgError}
                      />
                      <div className="min-w-0 flex-1">
                        <ServiceOfferBadge label={offer.offerBadge} variant="compact" />
                        <h3 className="mt-1 line-clamp-1 text-sm font-extrabold text-slate-900">{item.name}</h3>
                        <p className="truncate text-[11px] text-slate-500">{parentCat.name}</p>
                        <div className="mt-1 flex items-end justify-between gap-2">
                          <div>
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-xs text-slate-400 line-through">{offer.displayOriginalPrice}</span>
                              <span className="text-sm font-black text-blue-600">{offer.displayPrice}</span>
                            </div>
                            <p className="text-[10px] font-bold text-emerald-600">
                              Save {offer.displaySavings}
                              {offer.unitLabel}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onClose()
                              onSelectService?.(parentCat, item)
                            }}
                            className="shrink-0 rounded-xl bg-brand px-3.5 py-1.5 text-xs font-bold text-white shadow-sm active:scale-95"
                          >
                            Book
                          </button>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </AppBottomSheetPanel>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )

  if (typeof document === 'undefined') return null
  return createPortal(sheet, document.body)
}
