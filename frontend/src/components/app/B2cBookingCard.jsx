import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSelector } from 'react-redux'
import { Calendar, CreditCard, MapPin, User, Loader2, Plus, Minus, Clock, CheckCircle, Star, FileText } from 'lucide-react'
import { GlassPanel } from '../ui/GlassPanel.jsx'
import { bookingsApi } from '../../api/bookingsApi.js'
import {
  getLabourBookingShare,
  getProviderEffectiveBookingStatus,
  getProviderCancellationReason,
} from '../../lib/bookingLabourShare.js'
import { CancelBookingModal } from './booking/CancelBookingModal.jsx'
import { RescheduleBookingModal } from './booking/RescheduleBookingModal.jsx'
import { BookingReviewModal } from './booking/BookingReviewModal.jsx'

const STATUS_STYLES = {
  CREATED: 'bg-amber-100 text-amber-800 border-amber-200',
  BROADCASTING: 'bg-amber-100 text-amber-800 border-amber-200',
  ACCEPTED: 'bg-blue-100 text-blue-800 border-blue-200',
  PARTIALLY_ACCEPTED: 'bg-teal-100 text-teal-800 border-teal-200',
  EN_ROUTE: 'bg-purple-100 text-purple-800 border-purple-200',
  STARTED: 'bg-blue-100 text-blue-800 border-blue-200',
  PARTIALLY_COMPLETED: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  PAYMENT_PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  COMPLETED: 'bg-slate-100 text-slate-800 border-slate-200',
  PARTIALLY_CANCELLED: 'bg-rose-100 text-rose-800 border-rose-200',
  CANCELLED: 'bg-rose-100 text-rose-800 border-rose-200',
}

export function B2cBookingCard({ booking, isLabour, onBookingUpdated }) {
  const navigate = useNavigate()
  const authUser = useSelector((state) => state.auth.user)
  const rawStatus = (booking.status || 'CREATED').toUpperCase()
  const status = isLabour ? getProviderEffectiveBookingStatus(booking, authUser?._id) : rawStatus
  // OTPs are only useful while the job is active; hide once finished or cancelled
  const isOtpHidden = (st) => ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(String(st || '').toUpperCase())
  const isPaid = (booking.paymentStatus || '').toUpperCase() === 'PAID'
  
  let displayStatus = status
  if (status === 'COMPLETED' && !isPaid) {
    displayStatus = 'PAYMENT_PENDING'
  }
  
  const subcategory = typeof booking.subcategoryId === 'object' ? booking.subcategoryId : null
  const isActive = (status !== 'COMPLETED' || !isPaid) && status !== 'CANCELLED'
  const visibleAssignments = !isLabour && status !== 'CANCELLED'
    ? (booking.assignments || []).filter((a) => a.status !== 'CANCELLED')
    : (booking.assignments || [])

  const [extraHours, setExtraHours] = useState({})
  const [loadingTime, setLoadingTime] = useState(null)
  const [confirmModalData, setConfirmModalData] = useState(null)
  const [successModalOpen, setSuccessModalOpen] = useState(false)
  const [cancelModalOpen, setCancelModalOpen] = useState(false)
  const [rescheduleModalOpen, setRescheduleModalOpen] = useState(false)
  const [reviewModalOpen, setReviewModalOpen] = useState(false)

  const handleAddExtraTimeClick = (e, targetLabourId) => {
    e.stopPropagation()
    const hours = extraHours[targetLabourId] || 0
    if (hours <= 0) return
    setConfirmModalData({ targetLabourId, hours })
  }

  const confirmAddExtraTime = async () => {
    if (!confirmModalData) return
    const { targetLabourId, hours } = confirmModalData
    setConfirmModalData(null)
    setLoadingTime(targetLabourId)
    try {
      await bookingsApi.addExtraTime(booking._id, {
        extraHours: hours,
        assignmentId: targetLabourId !== 'main' ? targetLabourId : undefined
      })
      setExtraHours(prev => ({ ...prev, [targetLabourId]: 0 }))
      if (status === 'COMPLETED' && !isPaid) {
        navigate(`/user/booking/flow?bookingId=${booking._id}&step=billing`)
      } else {
        setSuccessModalOpen(true)
      }
    } catch (err) {
      console.error(err)
      alert('Failed to add extra time')
    } finally {
      setLoadingTime(null)
    }
  }

  return (
    <>
    <GlassPanel
      className="cursor-pointer overflow-hidden p-0 transition-all hover:shadow-lg border-slate-200/60"
      onClick={() => {
        if (isActive) {
          if (isLabour) {
            navigate(`/serviceprovider/active-job/${booking._id}`)
          } else if (status === 'COMPLETED' && !isPaid) {
             navigate(`/user/booking/flow?bookingId=${booking._id}&step=billing`)
          } else {
             navigate(`/user/tracking/${booking._id}`)
          }
        }
      }}
    >
      <div className="flex flex-col">
        {/* Header Section */}
        <div className="flex items-start justify-between p-4 pb-3 border-b border-slate-100/80 bg-white/50">
          <div className="min-w-0 flex-1 pr-3">
            <div className="flex items-center gap-2 mb-1.5 flex-wrap">
              <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider shadow-sm ${STATUS_STYLES[displayStatus] || 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                {displayStatus.replace('_', ' ')}
              </span>
              {booking.multiServiceBooking?.isMultiService && (
                <span className="rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[9px] font-bold text-blue-700 uppercase">
                  ✨ Multi-Service ({booking.multiServiceBooking.items?.length || 1})
                </span>
              )}
              {booking.packageBooking?.isPackage && (
                <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[9px] font-bold text-indigo-700 uppercase">
                  📦 {booking.packageBooking.snapshot?.badge || 'Package'}
                </span>
              )}
              {booking.type && !isPaid && (
                <>
                  <span className="text-[10px] font-bold text-slate-400">•</span>
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{booking.type}</span>
                </>
              )}
              {!isLabour &&
                ['CREATED', 'BROADCASTING', 'FAILED'].includes(status) &&
                ((booking.cancellationRecordId?.reBroadcasted &&
                  booking.cancellationRecordId?.cancellationStatus === 'CANCELLED') ||
                  Boolean(booking.reBroadcastReason)) && (
                  <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[9px] font-bold text-amber-800">
                    Provider cancelled • Finding replacement
                  </span>
                )}
              {booking.isRescheduled && (
                <span className="rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[9px] font-bold text-sky-700 uppercase">
                  📅 Rescheduled
                </span>
              )}
            </div>
            <p className="break-words text-base font-extrabold text-slate-900 leading-snug">
              {booking.multiServiceBooking?.isMultiService && booking.multiServiceBooking.items?.length > 0
                ? booking.multiServiceBooking.items.map(it => it.subServiceName ? `${it.serviceName} (${it.subServiceName})` : it.serviceName).join(', ')
                : booking.packageBooking?.isPackage
                ? booking.packageBooking.packageName
                : booking.contractorInfo?.services?.length > 0
                ? booking.contractorInfo.services.map(s => s.serviceId?.name || s.name || 'Service').join(', ')
                : (booking.serviceId?.name || subcategory?.name || 'Service Booking')}
            </p>
            {booking.multiServiceBooking?.isMultiService && booking.multiServiceBooking.items?.length > 0 ? (
              <div className="flex flex-wrap gap-1 mt-1.5">
                {booking.multiServiceBooking.items.map((it, idx) => (
                  <span
                    key={idx}
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                      it.status === 'COMPLETED'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : it.status === 'CANCELLED'
                        ? 'bg-rose-50 text-rose-600 border border-rose-200'
                        : it.status === 'ACCEPTED' || it.status === 'STARTED'
                        ? 'bg-blue-50 text-blue-700 border border-blue-200'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <span>{it.subServiceName || it.serviceName}</span>
                    {(it.quantity || 1) > 1 && <span className="font-black text-blue-700">×{it.quantity}</span>}
                    {(it.formattedDuration || it.totalDurationMins) && (
                      <span className="text-[9px] text-teal-700 font-semibold opacity-90">
                        (~{it.formattedDuration || `${it.totalDurationMins}m`})
                      </span>
                    )}
                    <span className="text-[9px] opacity-75">({it.status})</span>
                  </span>
                ))}
              </div>
            ) : booking.packageBooking?.isPackage && booking.packageBooking.inclusions?.length > 0 ? (
              <div className="mt-1 space-y-0.5">
                {(booking.packageBooking.snapshot?.description || booking.packageBooking.snapshot?.shortDescription) && (
                  <p className="text-xs text-slate-600 line-clamp-1 font-medium">
                    {booking.packageBooking.snapshot?.description || booking.packageBooking.snapshot?.shortDescription}
                  </p>
                )}
                <p className="truncate text-[11px] text-indigo-700 font-semibold">
                  Includes ({booking.packageBooking.inclusions.length}): {booking.packageBooking.inclusions.map(i => `${i.name}${i.quantity > 1 ? ` (x${i.quantity})` : ''}`).join(', ')}
                </p>
              </div>
            ) : (!booking.contractorInfo?.services || booking.contractorInfo.services.length === 0) && subcategory?.name && (
                <p className="truncate text-xs text-slate-500 font-medium mt-1">
                  {subcategory.name}
                </p>
            )}
          </div>
          <div className="flex flex-col items-end shrink-0 pl-2">
            <div className="text-right">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                {isLabour ? 'Your Share' : 'Amount'}
              </p>
              <span className="text-lg font-black text-brand">
                ₹{isLabour
                  ? Math.round(getLabourBookingShare(booking, authUser?._id)).toLocaleString('en-IN')
                  : (
                      Number(booking.totalAmount) ||
                      Number(booking.basePrice) ||
                      Number(booking.serviceId?.basePrice) ||
                      Number(booking.serviceId?.hourlyPrice) ||
                      0
                    ).toLocaleString('en-IN')}
              </span>
            </div>
          </div>
        </div>

        {/* Details Section */}
        <div className="flex flex-col gap-3 p-4 bg-slate-50/50">
          <div className="flex items-center gap-3 text-sm text-slate-700">
            <div className="flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-sm border border-slate-100 shrink-0">
              <Calendar className="h-4 w-4 text-brand" />
            </div>
            <span className="font-semibold truncate">
              {booking.type === 'SCHEDULED' && booking.scheduledAt
                ? `${new Date(booking.scheduledAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} at ${booking.timeSlot || ''}`
                : booking.createdAt 
                  ? new Date(booking.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                  : '—'}
            </span>
          </div>
          
          {/* Service Timing & Quantity */}
          {(booking.formattedDuration || booking.totalDurationMins || booking.hours || (booking.quantity && booking.quantity > 1)) && (
            <div className="flex items-center gap-3 text-sm text-slate-700">
              <div className="flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-sm border border-slate-100 shrink-0">
                <Clock className="h-4 w-4 text-brand" />
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-slate-800">
                  Est. Timing: {booking.formattedDuration || (booking.totalDurationMins ? `${booking.totalDurationMins} mins` : `${booking.hours || 1} hr`)}
                </span>
                {(booking.quantity > 1 || (booking.multiServiceBooking?.items?.length > 0)) && (
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 border border-slate-200">
                    Qty: {booking.quantity || booking.multiServiceBooking?.items?.reduce((acc, it) => acc + (it.quantity || 1), 0)}
                  </span>
                )}
              </div>
            </div>
          )}

          {booking.address?.locationText && (
            <div className="flex items-start gap-3 text-sm text-slate-700">
              <div className="flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-sm border border-slate-100 shrink-0 mt-0.5">
                <MapPin className="h-4 w-4 text-brand" />
              </div>
              <span className="line-clamp-2 leading-snug mt-1 font-medium text-slate-600">{booking.address.locationText}</span>
            </div>
          )}

          {(booking.notes || booking.userInstructions) && (
            <div className="flex items-start gap-3 text-sm text-slate-700 mt-0.5">
              <div className="flex items-center justify-center w-7 h-7 rounded-full bg-amber-50 text-amber-700 border border-amber-200/80 shrink-0 mt-0.5">
                <FileText className="h-4 w-4 text-amber-600" />
              </div>
              <div className="flex flex-col min-w-0 flex-1">
                <span className="text-[10px] uppercase font-bold text-amber-800 tracking-wider">User Instructions</span>
                <span className="font-medium text-xs leading-relaxed text-slate-800 whitespace-pre-line break-words">
                  {booking.notes || booking.userInstructions}
                </span>
              </div>
            </div>
          )}

          {isLabour ? (
            booking.userId && (
              <div className="flex items-center gap-3 text-sm text-slate-700 mt-2 pt-3 border-t border-slate-100/80">
                <div className="flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-sm border border-slate-100 shrink-0">
                  <User className="h-4 w-4 text-brand" />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Customer</span>
                  <span className="font-bold leading-tight text-slate-800">
                    {`${booking.userId?.fullName || 'Guest'} ${booking.userId?.phone ? `• ${booking.userId.phone}` : ''}`}
                  </span>
                </div>
              </div>
            )
          ) : (
            (booking.quantity > 1 || (booking.contractorInfo?.services && booking.contractorInfo.services.length > 0) || visibleAssignments.length > 0) ? (
              <div className="mt-2 pt-3 border-t border-slate-100/80 space-y-3">
                {Array.from({ length: Math.max(booking.quantity || 1, visibleAssignments.length) }).map((_, idx) => {
                  const assignment = visibleAssignments[idx];
                  const profNum = (booking.quantity > 1 || visibleAssignments.length > 1) ? ` ${idx + 1}` : '';
                  return (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3 text-sm text-slate-700">
                        <div className="flex items-center justify-center w-7 h-7 rounded-full bg-slate-100 shadow-sm border border-slate-200 shrink-0">
                          <User className="h-4 w-4 text-slate-400" />
                        </div>
                        <div className="flex flex-col">
                          <span className="text-[10px] uppercase font-bold text-slate-400">Professional{profNum}</span>
                          <span className={`font-bold leading-tight ${assignment ? 'text-slate-800' : 'text-slate-400'}`}>
                            {assignment 
                              ? `${assignment.labourId?.fullName || assignment.labourId?.name || 'Assigned'} ${assignment.labourId?.phone ? `• ${assignment.labourId.phone}` : ''}`
                              : 'Pending Acceptance'}
                          </span>
                        </div>
                      </div>
                      {(!isLabour) && assignment && !isOtpHidden(assignment.status) && (assignment.startOtp || assignment.completionOtp) && (
                        <div className="flex gap-2 w-full mt-2">
                          {assignment.startOtp && (
                            <div className="flex flex-col items-center px-2 py-1.5 bg-blue-50/50 border border-blue-100/50 rounded-lg flex-1">
                              <span className="text-[9px] font-bold text-blue-500/80 uppercase tracking-wider mb-0.5">Start OTP</span>
                              <span className="text-sm font-black text-blue-700 leading-none">{assignment.startOtp}</span>
                            </div>
                          )}
                          {assignment.completionOtp && (
                            <div className="flex flex-col items-center px-2 py-1.5 bg-purple-50/50 border border-purple-100/50 rounded-lg flex-1">
                              <span className="text-[9px] font-bold text-purple-500/80 uppercase tracking-wider mb-0.5">End OTP</span>
                              <span className="text-sm font-black text-purple-700 leading-none">{assignment.completionOtp}</span>
                            </div>
                          )}
                        </div>
                      )}
                      {!isLabour && ['ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED'].includes(status) && !isPaid && assignment && (
                        <div className="w-full mt-2 flex items-center justify-between bg-white rounded-lg p-2 border border-slate-100" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center gap-2">
                            <Clock className="w-4 h-4 text-slate-400" />
                            <span className="text-xs font-semibold text-slate-600">Extra Time</span>
                            {assignment.extraHours > 0 && <span className="text-[10px] font-bold text-brand bg-brand/10 px-1.5 py-0.5 rounded">+{assignment.extraHours}h added</span>}
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg overflow-hidden">
                              <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-200 transition" onClick={() => setExtraHours(prev => ({ ...prev, [assignment.labourId?._id]: Math.max(0, (prev[assignment.labourId?._id] || 0) - 1) }))}>
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-6 text-center text-xs font-bold text-slate-800">{extraHours[assignment.labourId?._id] || 0}h</span>
                              <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-200 transition" onClick={() => setExtraHours(prev => ({ ...prev, [assignment.labourId?._id]: (prev[assignment.labourId?._id] || 0) + 1 }))}>
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                            {(extraHours[assignment.labourId?._id] || 0) > 0 && (
                              <button 
                                type="button"
                                disabled={loadingTime === assignment.labourId?._id}
                                onClick={(e) => handleAddExtraTimeClick(e, assignment.labourId?._id)}
                                className="flex items-center justify-center bg-brand text-white text-[10px] font-bold px-3 py-1.5 rounded-lg hover:bg-brand-600 transition disabled:opacity-50"
                              >
                                {loadingTime === assignment.labourId?._id ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Add'}
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                    </div>
                  );
                })}
              </div>
            ) : booking.laborId ? (
            <>
              <div className="flex items-center gap-3 text-sm text-slate-700 mt-2 pt-3 border-t border-slate-100/80">
                <div className="flex items-center justify-center w-7 h-7 rounded-full bg-white shadow-sm border border-slate-100 shrink-0">
                  <User className="h-4 w-4 text-brand" />
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] uppercase font-bold text-slate-400">Professional</span>
                  <span className="font-bold leading-tight text-slate-800">
                    {`${booking.laborId?.fullName || booking.laborId?.name || 'Assigned'} ${booking.laborId?.phone ? `• ${booking.laborId.phone}` : ''}`}
                  </span>
                </div>
              </div>
              
              {!isLabour && ['ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED'].includes(status) && !isPaid && (
                <div className="w-full mt-2 flex items-center justify-between bg-white rounded-lg p-2 border border-slate-100" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-slate-400" />
                    <span className="text-xs font-semibold text-slate-600">Extra Time</span>
                    {booking.extraHours > 0 && <span className="text-[10px] font-bold text-brand bg-brand/10 px-1.5 py-0.5 rounded">+{booking.extraHours}h added</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg overflow-hidden">
                      <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-200 transition" onClick={() => setExtraHours(prev => ({ ...prev, 'main': Math.max(0, (prev['main'] || 0) - 1) }))}>
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-6 text-center text-xs font-bold text-slate-800">{extraHours['main'] || 0}h</span>
                      <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-200 transition" onClick={() => setExtraHours(prev => ({ ...prev, 'main': (prev['main'] || 0) + 1 }))}>
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    {(extraHours['main'] || 0) > 0 && (
                      <button 
                        type="button"
                        disabled={loadingTime === 'main'}
                        onClick={(e) => handleAddExtraTimeClick(e, 'main')}
                        className="flex items-center justify-center bg-brand text-white text-[10px] font-bold px-3 py-1.5 rounded-lg hover:bg-brand-600 transition disabled:opacity-50"
                      >
                        {loadingTime === 'main' ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Add'}
                      </button>
                    )}
                  </div>
                </div>
              )}

            </>
            ) : null
          )}
        </div>

        {/* Footer Section */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 pt-3 border-t border-slate-100/80 bg-white">
          {booking.paymentMethod ? (
              <div className="flex items-center gap-2">
                <div className="flex items-center justify-center w-6 h-6 rounded bg-slate-50 border border-slate-100 shrink-0">
                  <CreditCard className="h-3 w-3 text-slate-400" />
                </div>
                <div className="flex flex-col">
                  <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Payment</span>
                  <div className="flex items-center gap-1.5 text-xs mt-0.5">
                    <span className="font-extrabold text-slate-700">{booking.paymentMethod}</span>
                    <span className="text-[10px] text-slate-300">•</span>
                    <span className={`font-bold ${booking.paymentStatus === 'COMPLETED' ? 'text-blue-600' : 'text-amber-600'}`}>
                      {booking.paymentStatus}
                    </span>
                  </div>
                </div>
              </div>
          ) : <div />}
          
          {!isOtpHidden(status) && (!booking.assignments || booking.assignments.length === 0) && (booking.quantity === 1 || !booking.quantity) && (!booking.contractorInfo?.services || booking.contractorInfo.services.length === 0) && (booking.startOtp || booking.completionOtp) && !isLabour && (
            <div className="flex gap-2">
              {booking.startOtp && (
                <div className="flex flex-col items-center px-3 py-1.5 bg-blue-50/50 border border-blue-100/50 rounded-lg">
                  <span className="text-[9px] font-bold text-blue-500/80 uppercase tracking-wider mb-0.5">Start OTP</span>
                  <span className="text-sm font-black text-blue-700 leading-none">{booking.startOtp}</span>
                </div>
              )}
              {booking.completionOtp && (
                <div className="flex flex-col items-center px-3 py-1.5 bg-purple-50/50 border border-purple-100/50 rounded-lg">
                  <span className="text-[9px] font-bold text-purple-500/80 uppercase tracking-wider mb-0.5">End OTP</span>
                  <span className="text-sm font-black text-purple-700 leading-none">{booking.completionOtp}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Cancellation Reason note if already cancelled */}
        {status === 'CANCELLED' && (isLabour || booking.cancellationReason || booking.cancelledBy) && (
          <div className="px-4 pb-3 bg-white text-xs font-medium text-rose-600 flex items-center gap-1.5 border-t border-rose-100/60 pt-2 flex-wrap">
            {(booking.cancelledBy || isLabour) && (
              <span className="font-bold text-rose-800">
                Cancelled by {booking.cancelledBy === 'CUSTOMER' ? 'Customer' : (booking.cancelledBy === 'LABOUR' || isLabour) ? 'Service Provider' : booking.cancelledBy}:
              </span>
            )}
            <span className="truncate">
              {isLabour ? getProviderCancellationReason(booking, authUser?._id) : (booking.cancellationReason || 'Cancelled')}
            </span>
          </div>
        )}

        {/* Action Row for Customer Reschedule & Cancel */}
        {!isLabour && ['CREATED', 'BROADCASTING', 'ACCEPTED', 'ASSIGNED', 'PARTIALLY_ACCEPTED'].includes(status) && (
          <div className="flex items-center justify-end gap-2 px-4 pb-3 pt-1 bg-white border-t border-slate-100/60">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setRescheduleModalOpen(true)
              }}
              className="rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 hover:border-blue-300 transition shadow-sm flex items-center gap-1.5"
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>Reschedule</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setCancelModalOpen(true)
              }}
              className="rounded-xl border border-rose-200 bg-rose-50/60 px-3.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 hover:border-rose-300 transition shadow-sm"
            >
              Cancel Booking
            </button>
          </div>
        )}

        {/* Action Row for Customer Completed Review */}
        {!isLabour && status === 'COMPLETED' && isPaid && (
          <div className="flex items-center justify-end gap-2 px-4 pb-3 pt-2 bg-white border-t border-slate-100/60">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setReviewModalOpen(true)
              }}
              className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-1.5 text-xs font-extrabold text-amber-800 hover:bg-amber-100 hover:border-amber-300 transition shadow-xs flex items-center gap-1.5"
            >
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
              <span>Review Partner</span>
            </button>
          </div>
        )}
      </div>
    </GlassPanel>

    {/* Cancel Booking Modal */}
    <CancelBookingModal
      open={cancelModalOpen}
      booking={booking}
      onClose={() => setCancelModalOpen(false)}
      onSuccess={(updatedBooking, cancellationData) => {
        if (onBookingUpdated) {
          onBookingUpdated(updatedBooking, cancellationData)
        }
      }}
    />

    {/* Reschedule Booking Modal */}
    <RescheduleBookingModal
      open={rescheduleModalOpen}
      booking={booking}
      onClose={() => setRescheduleModalOpen(false)}
      onSuccess={(updatedBooking) => {
        setRescheduleModalOpen(false)
        if (onBookingUpdated) {
          onBookingUpdated(updatedBooking)
        }
      }}
    />

    {/* Review Partner Modal */}
    <BookingReviewModal
      open={reviewModalOpen}
      bookingId={booking._id}
      workerName={
        booking?.laborId?.fullName ||
        booking?.laborId?.name ||
        booking?.assignments?.[0]?.labourId?.fullName ||
        ''
      }
      workerAvatar={
        booking?.laborId?.profileImageUrl ||
        booking?.assignments?.[0]?.labourId?.profileImageUrl
      }
      serviceName={booking?.serviceId?.name || booking?.subcategoryId?.name}
      revieweeId={booking?.laborId?._id || booking?.assignments?.[0]?.labourId?._id}
      onClose={() => setReviewModalOpen(false)}
      onSubmitted={() => setReviewModalOpen(false)}
    />

    {/* Confirmation Modal */}
    {confirmModalData && (
      <div 
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
        onClick={(e) => {
          e.stopPropagation()
          setConfirmModalData(null)
        }}
      >
        <div 
          className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl ring-1 ring-slate-900/5"
          onClick={(e) => e.stopPropagation()}
        >
          <h3 className="text-lg font-bold text-slate-900">Confirm Extra Time</h3>
          <p className="mt-2 text-sm text-slate-500">
            Are you sure you want to add <span className="font-bold text-brand">{confirmModalData.hours} extra hour{confirmModalData.hours > 1 ? 's' : ''}</span>? This will increase your final bill.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 justify-end">
            <button
              onClick={(e) => {
                e.stopPropagation()
                setConfirmModalData(null)
              }}
              className="rounded-lg px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-100 transition"
            >
              Cancel
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                confirmAddExtraTime()
              }}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-brand-600 transition"
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Success Modal */}
    {successModalOpen && (
      <div 
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
        onClick={(e) => {
          e.stopPropagation()
          setSuccessModalOpen(false)
          window.location.reload()
        }}
      >
        <div 
          className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl ring-1 ring-slate-900/5 flex flex-col items-center text-center"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 mb-4">
            <CheckCircle className="h-6 w-6 text-emerald-600" />
          </div>
          <h3 className="text-lg font-bold text-slate-900">Time Added</h3>
          <p className="mt-2 text-sm text-slate-500">
            Extra time has been successfully added to this booking.
          </p>
          <div className="mt-6 w-full">
            <button
              onClick={(e) => {
                e.stopPropagation()
                setSuccessModalOpen(false)
                window.location.reload()
              }}
              className="w-full rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-emerald-700 transition"
            >
              Okay
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  )
}
