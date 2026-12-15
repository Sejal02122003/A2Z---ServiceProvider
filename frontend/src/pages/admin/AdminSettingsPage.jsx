import { useCallback, useEffect, useState, useRef } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { Settings, Percent, IndianRupee, Wallet, Receipt, AlertTriangle, CheckCircle2, Loader2, Clock, Image as ImageIcon, Trash2, Radio, Search, ShieldCheck, Phone, Gift, Plus, Eye } from 'lucide-react'
import { adminSettingsApi } from '../../api/adminSettingsApi.js'
import { walletsApi } from '../../api/walletsApi.js'
import { fetchAdminLabourCategoryTree, updateAdminLabourCategoryGst } from '../../api/adminLabourCategoriesApi.js'
import { assetUrlFromUpload, uploadMedia } from '../../api/uploadApi.js'
import { UPLOAD_FOLDERS } from '../../constants/uploadFolders.js'
import { FirstUserOffersModal } from '../../components/app/FirstUserOffersModal.jsx'
import { DEFAULT_FIRST_USER_POPUP_CONTENT } from '../../lib/firstUserOfferStorage.js'
import { ApiError } from '../../api/http.js'
import { GlassPanel } from '../../components/ui/GlassPanel.jsx'
import { AppPrimaryButton } from '../../components/app/AppPrimaryButton.jsx'
import { AppModal } from '../../components/app-ui/feedback/AppModal.jsx'
import { AppButton } from '../../components/app-ui/buttons/AppButton.jsx'
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx'

const inputClass =
  'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20'

const labelClass = 'text-xs font-bold uppercase tracking-wider text-slate-500'

function SettingsSection({ icon: Icon, title, description, children, accent = 'brand' }) {
  return (
    <GlassPanel className="overflow-hidden p-0">
      <div className="border-b border-slate-100 bg-gradient-to-r from-slate-50/80 to-white px-5 py-4">
        <div className="flex items-center gap-3">
          <span className={`flex h-10 w-10 items-center justify-center rounded-xl bg-${accent}/10 text-${accent}`}>
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500">{description}</p>
          </div>
        </div>
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </GlassPanel>
  )
}

function RoleApplicabilityToggles({
  title = 'Apply To',
  userChecked,
  onToggleUser,
  userHint = 'Added to customer checkout bill & invoice',
  providerChecked,
  onToggleProvider,
  providerHint = 'Deducted from service provider earnings',
}) {
  const rows = [
    { key: 'user', label: 'User (Customer)', hint: userHint, checked: userChecked, onToggle: onToggleUser },
    { key: 'provider', label: 'Service Provider', hint: providerHint, checked: providerChecked, onToggle: onToggleProvider },
  ]
  return (
    <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{title}</p>
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-3">
          <div className="min-w-0 cursor-pointer" onClick={() => row.onToggle(!row.checked)}>
            <p className="text-sm font-semibold text-slate-800">{row.label}</p>
            <p className="text-[11px] text-slate-500">{row.hint}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={row.checked}
            onClick={() => row.onToggle(!row.checked)}
            className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${row.checked ? 'bg-brand' : 'bg-slate-200'}`}
          >
            <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${row.checked ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>
      ))}
    </div>
  )
}

function Toast({ message, variant = 'success' }) {
  if (!message) return null
  const styles = variant === 'error'
    ? 'border-rose-200 bg-rose-50 text-rose-900'
    : 'border-blue-200 bg-blue-50 text-blue-900'
  const Icon = variant === 'error' ? AlertTriangle : CheckCircle2
  return (
    <motion.div
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className={`fixed left-4 right-4 top-20 z-50 mx-auto flex max-w-lg items-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold shadow-lg ${styles}`}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      {message}
    </motion.div>
  )
}

export function AdminSettingsPage() {
  const reduce = useReducedMotion()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState('')
  const [toast, setToast] = useState({ message: '', variant: 'success' })

  const [rawSettings, setRawSettings] = useState(null)
  const fileInputRef = useRef(null)
  const [uploadType, setUploadType] = useState('logo')
  const [brandingLogo, setBrandingLogo] = useState(null)
  const [brandingFavicon, setBrandingFavicon] = useState(null)
  const [deleteConfirmType, setDeleteConfirmType] = useState(null)

  // Platform Fee
  const [feeType, setFeeType] = useState('percentage')
  const [feeValue, setFeeValue] = useState('')
  const [feeActive, setFeeActive] = useState(true)
  const [feeApplyToUser, setFeeApplyToUser] = useState(true)
  const [feeApplyToProvider, setFeeApplyToProvider] = useState(false)

  // GST Global Settings
  const [gstDefaultPercentage, setGstDefaultPercentage] = useState('0')
  const [gstApplyToUser, setGstApplyToUser] = useState(true)
  const [gstApplyToProvider, setGstApplyToProvider] = useState(false)

  // Commission
  const [commissionType, setCommissionType] = useState('global')
  const [commissionPercent, setCommissionPercent] = useState('')
  const [commissionActive, setCommissionActive] = useState(true)
  const [commissionApplyToUser, setCommissionApplyToUser] = useState(false)
  const [commissionApplyToProvider, setCommissionApplyToProvider] = useState(true)

  // Sync Fee & GST UI when rawSettings loads
  useEffect(() => {
    if (!rawSettings) return
    const s = rawSettings.platformFee
    if (s) {
      setFeeType(s.type || 'percentage')
      setFeeValue(String(s.value ?? ''))
      setFeeActive(s.isActive !== false)
      setFeeApplyToUser(s.applyToUser !== undefined ? Boolean(s.applyToUser) : s.isActive !== false)
      setFeeApplyToProvider(Boolean(s.applyToProvider))
    } else {
      setFeeType('percentage')
      setFeeValue('')
      setFeeActive(true)
      setFeeApplyToUser(true)
      setFeeApplyToProvider(false)
    }

    const g = rawSettings.gst
    if (g) {
      setGstDefaultPercentage(String(g.defaultPercentage ?? rawSettings.gstPercentage ?? 0))
      setGstApplyToUser(g.applyToUser !== undefined ? Boolean(g.applyToUser) : g.isActive !== false)
      setGstApplyToProvider(Boolean(g.applyToProvider))
    } else {
      setGstDefaultPercentage(String(rawSettings.gstPercentage ?? 0))
      setGstApplyToUser(true)
      setGstApplyToProvider(false)
    }
  }, [rawSettings])

  // Sync Commission UI when booking type changes
  useEffect(() => {
    if (!rawSettings) return
    const s = rawSettings.commission
    if (s) {
      setCommissionType(s.type || 'global')
      setCommissionPercent(String(s.globalPercentage ?? ''))
      setCommissionActive(s.isActive !== false)
      setCommissionApplyToUser(Boolean(s.applyToUser))
      setCommissionApplyToProvider(s.applyToProvider !== undefined ? Boolean(s.applyToProvider) : s.isActive !== false)
    } else {
      setCommissionType('global')
      setCommissionPercent('')
      setCommissionActive(true)
      setCommissionApplyToUser(false)
      setCommissionApplyToProvider(true)
    }
  }, [rawSettings])

  // GST
  const [gstPercentage, setGstPercentage] = useState('')

  // Categories for GST
  const [categories, setCategories] = useState([])
  const [selectedGstCategory, setSelectedGstCategory] = useState('')
  const [isGstActive, setIsGstActive] = useState(true)
  const [gstSearch, setGstSearch] = useState('')

  // Payment Modes
  const [cashEnabled, setCashEnabled] = useState(true)
  const [onlineEnabled, setOnlineEnabled] = useState(true)


  // Cancellation Penalty
  const [cancellationPenalty, setCancellationPenalty] = useState('')

  // Welcome Kit fee (one price for every new service partner)
  const [welcomeKitFee, setWelcomeKitFee] = useState('')

  // Minimum Booking Amount
  const [minBookingActive, setMinBookingActive] = useState(false)
  const [minBookingAmount, setMinBookingAmount] = useState('0')

  // Special Offer First-N-Orders Limit
  const [specialOfferActive, setSpecialOfferActive] = useState(true)
  const [specialOfferMaxOrders, setSpecialOfferMaxOrders] = useState('3')

  // First-User Offers Popup Content
  const [offerPopup, setOfferPopup] = useState({ ...DEFAULT_FIRST_USER_POPUP_CONTENT })
  const [newHighlightInput, setNewHighlightInput] = useState('')
  const [uploadingPopupBanner, setUploadingPopupBanner] = useState(false)
  const [previewPopupOpen, setPreviewPopupOpen] = useState(false)
  const popupBannerInputRef = useRef(null)

  // Support & emergency contact details shown in the app
  const [supportContact, setSupportContact] = useState({
    supportPhone: '',
    emergencyPhone: '',
    whatsappNumber: '',
    supportEmail: '',
  })

  // Simulated Opportunities Toggle
  const [simulatedOpportunitiesEnabled, setSimulatedOpportunitiesEnabled] = useState(true)

  // Subscription Settings
  const [isUserSubscriptionEnabled, setIsUserSubscriptionEnabled] = useState(true)
  const [dailySubscriptionPrice, setDailySubscriptionPrice] = useState('')
  const [freeTrialDays, setFreeTrialDays] = useState('')
  const [freeTrialMessage, setFreeTrialMessage] = useState('')
  const [subscriptionStartHour, setSubscriptionStartHour] = useState('')
  const [subscriptionEndHour, setSubscriptionEndHour] = useState('')

  // Max-Hour Discount
  const [maxHourDiscountPercentage, setMaxHourDiscountPercentage] = useState('')

  // Wallet Deduction & Welcome Bonus Settings
  const [walletSettings, setWalletSettings] = useState({
    enabled: true,
    walletDiscountPercentage: 5,
    welcomeBonusEnabled: true,
    welcomeBonusAmount: 1000,
    updatedAt: null,
    updatedBy: null,
  })



  const showToast = useCallback((message, variant = 'success') => {
    setToast({ message, variant })
    setTimeout(() => setToast({ message: '', variant: 'success' }), 3500)
  }, [])

  useEffect(() => {
    let cancelled = false
    walletsApi.getAdminWalletSettings()
      .then((res) => {
        if (cancelled) return
        const ws = res.data?.settings || res.data
        if (ws) {
          setWalletSettings({
            enabled: ws.enabled !== false,
            walletDiscountPercentage: ws.walletDiscountPercentage ?? 5,
            welcomeBonusEnabled: ws.welcomeBonusEnabled !== false,
            welcomeBonusAmount: ws.welcomeBonusAmount ?? 1000,
            updatedAt: ws.updatedAt,
            updatedBy: ws.updatedBy,
          })
        }
      })
      .catch((err) => console.error('Failed to load wallet settings in AdminSettingsPage:', err))

    adminSettingsApi.getSettings()
      .then((res) => {
        if (cancelled) return
        const s = res.data?.settings || {}
        setRawSettings(s)
        
        if (s.branding) {
          setBrandingLogo(s.branding.logoUrl)
          setBrandingFavicon(s.branding.faviconUrl)
        }
        
        // Payment Modes
        if (s.paymentModes) {
          if (s.paymentModes.cashEnabled != null) setCashEnabled(s.paymentModes.cashEnabled)
          if (s.paymentModes.onlineEnabled != null) setOnlineEnabled(s.paymentModes.onlineEnabled)
        }
        
        // GST Categories
        fetchAdminLabourCategoryTree().then(res => {
          if (!cancelled && res.data?.categories) {
            setCategories(res.data.categories)
          }
        }).catch(console.error)

        // Support Contact
        if (s.supportContact) {
          setSupportContact((prev) => ({ ...prev, ...s.supportContact }))
        }

        // Cancellation Penalty
        setWelcomeKitFee(String(s.welcomeKitFee ?? 999))
        if (s.cancellationPenalty != null) {
          setCancellationPenalty(String(s.cancellationPenalty))
        }

        // Minimum Booking Amount
        if (s.minimumBookingAmount && typeof s.minimumBookingAmount === 'object') {
          setMinBookingActive(Boolean(s.minimumBookingAmount.isActive))
          setMinBookingAmount(String(s.minimumBookingAmount.amount ?? 0))
        } else if (s.minimumBookingAmount != null) {
          const legacyAmt = Number(s.minimumBookingAmount) || 0
          setMinBookingActive(legacyAmt > 0)
          setMinBookingAmount(String(legacyAmt))
        }

        // Special Offer Limit
        if (s.specialOffer && typeof s.specialOffer === 'object') {
          setSpecialOfferActive(s.specialOffer.isActive !== false)
          setSpecialOfferMaxOrders(String(s.specialOffer.maxEligibleOrders ?? 3))
        }

        // First-User Offers Popup Content
        if (s.firstUserOfferPopup && typeof s.firstUserOfferPopup === 'object') {
          setOfferPopup((prev) => ({
            ...prev,
            ...s.firstUserOfferPopup,
            highlights: Array.isArray(s.firstUserOfferPopup.highlights)
              ? s.firstUserOfferPopup.highlights
              : prev.highlights,
          }))
        }

        // Simulated Opportunities
        if (s.simulatedOpportunitiesEnabled != null) {
          setSimulatedOpportunitiesEnabled(Boolean(s.simulatedOpportunitiesEnabled))
        }

        // Subscription Settings
        if (s.isUserSubscriptionEnabled != null) setIsUserSubscriptionEnabled(s.isUserSubscriptionEnabled)
        if (s.dailySubscriptionPrice != null) setDailySubscriptionPrice(String(s.dailySubscriptionPrice))
        if (s.freeTrialDays != null) setFreeTrialDays(String(s.freeTrialDays))
        if (s.freeTrialMessage != null) setFreeTrialMessage(String(s.freeTrialMessage))
        if (s.subscriptionStartHour != null) setSubscriptionStartHour(String(s.subscriptionStartHour))
        if (s.subscriptionEndHour != null) setSubscriptionEndHour(String(s.subscriptionEndHour))
        
        // Max-Hour Discount
        if (s.maxHourDiscountPercentage != null) setMaxHourDiscountPercentage(String(s.maxHourDiscountPercentage))

      })
      .catch((err) => {
        if (!cancelled) showToast(err instanceof ApiError ? err.message : 'Failed to load settings', 'error')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [showToast])

  const handleSave = async (section, apiFn, payload) => {
    setSaving(section)
    try {
      await apiFn(payload)
      showToast(`${section} updated successfully`)
    } catch (err) {
      showToast(err instanceof ApiError ? err.errors?.[0]?.message || err.message : `Failed to update ${section}`, 'error')
    } finally {
      setSaving('')
    }
  }

  const handleBrandingFileChange = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      setSaving(`Branding ${uploadType}`)
      const formData = new FormData()
      formData.append('file', file)
      formData.append('type', uploadType)
      
      const res = await adminSettingsApi.uploadBranding(formData)
      if (uploadType === 'logo') {
        setBrandingLogo(res.data.branding.logoUrl)
      } else {
        setBrandingFavicon(res.data.branding.faviconUrl)
        let link = document.querySelector("link[rel~='icon']")
        if (!link) {
          link = document.createElement('link')
          link.rel = 'icon'
          document.head.appendChild(link)
        }
        link.removeAttribute('type')
        link.href = res.data.branding.faviconUrl
      }
      showToast(`${uploadType} uploaded successfully`)
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : `Failed to upload ${uploadType}`, 'error')
    } finally {
      setSaving('')
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    }
  }

  const handleDeleteBranding = async (type) => {
    setSaving(`Deleting ${type}`)
    try {
      await adminSettingsApi.deleteBranding(type)
      if (type === 'logo') {
        setBrandingLogo(null)
      } else {
        setBrandingFavicon(null)
        let link = document.querySelector("link[rel~='icon']")
        if (link) {
          link.href = '/favicon.svg' // Revert to default
        }
      }
      showToast(`${type} deleted successfully`)
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : `Failed to delete ${type}`, 'error')
    } finally {
      setSaving('')
      setDeleteConfirmType(null)
    }
  }

  useEffect(() => {
    if (!loading && window.location.hash === '#first-user-offer-popup') {
      const el = document.getElementById('first-user-offer-popup')
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [loading])

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-brand" />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Toast message={toast.message} variant={toast.variant} />

      <AppModal
        open={!!deleteConfirmType}
        onClose={() => setDeleteConfirmType(null)}
        title="Delete Branding"
        description={`Are you sure you want to delete the uploaded ${deleteConfirmType}?`}
        footer={
          <div className="flex justify-end gap-3">
            <AppButton variant="secondary" onClick={() => setDeleteConfirmType(null)}>Cancel</AppButton>
            <AppButton 
              variant="danger" 
              loading={saving.startsWith('Deleting')}
              onClick={() => handleDeleteBranding(deleteConfirmType)}
            >
              Delete
            </AppButton>
          </div>
        }
      >
        <p className="text-sm text-slate-600">
          This action cannot be undone. The system will revert to using the default {deleteConfirmType}.
        </p>
      </AppModal>

      <input 
        type="file" 
        accept="image/*" 
        className="hidden" 
        ref={fileInputRef}
        onChange={handleBrandingFileChange}
      />

      <motion.div
        initial={reduce ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
      >
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand to-blue-800 text-white shadow-lg ring-4 ring-brand/10">
            <Settings className="h-6 w-6" aria-hidden />
          </span>
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Platform Settings</h1>
            <p className="text-sm text-slate-500">Configure fees, commission, wallet limits, GST, and penalties</p>
          </div>
        </div>
      </motion.div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Branding */}
        <SettingsSection
          icon={ImageIcon}
          title="Branding"
          description="Update application logo and favicon"
        >
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 pb-6 gap-4">
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 overflow-hidden relative">
                  {brandingLogo ? (
                    <img src={brandingLogo} alt="Logo" className="h-full w-full object-contain p-2" />
                  ) : (
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">No Logo</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-800">Logo</p>
                  <p className="text-xs text-slate-500 mt-0.5 max-w-[200px]">Appears on auth and layout headers</p>
                </div>
              </div>
              <div className="flex gap-2 w-full sm:w-auto shrink-0">
                <AppPrimaryButton 
                  type="button" 
                  className="w-full sm:w-auto px-6 py-2.5 text-sm"
                  loading={saving === 'Branding logo'} 
                  onClick={() => { setUploadType('logo'); fileInputRef.current?.click(); }}
                >
                  Upload Logo
                </AppPrimaryButton>
                {brandingLogo && (
                  <button
                    type="button"
                    title="Delete Logo"
                    disabled={!!saving}
                    onClick={() => setDeleteConfirmType('logo')}
                    className="flex shrink-0 items-center justify-center rounded-xl border border-red-200 bg-red-50 px-3 text-red-600 transition hover:bg-red-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 overflow-hidden relative">
                  {brandingFavicon ? (
                    <img src={brandingFavicon} alt="Favicon" className="h-full w-full object-contain p-2" />
                  ) : (
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider text-center">No<br/>Favicon</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-800">Favicon</p>
                  <p className="text-xs text-slate-500 mt-0.5 max-w-[200px]">Appears in the browser tab</p>
                </div>
              </div>
              <div className="flex gap-2 w-full sm:w-auto shrink-0">
                <AppPrimaryButton 
                  type="button" 
                  className="w-full sm:w-auto px-6 py-2.5 text-sm"
                  loading={saving === 'Branding favicon'} 
                  onClick={() => { setUploadType('favicon'); fileInputRef.current?.click(); }}
                >
                  Upload Favicon
                </AppPrimaryButton>
                {brandingFavicon && (
                  <button
                    type="button"
                    title="Delete Favicon"
                    disabled={!!saving}
                    onClick={() => setDeleteConfirmType('favicon')}
                    className="flex shrink-0 items-center justify-center rounded-xl border border-red-200 bg-red-50 px-3 text-red-600 transition hover:bg-red-100 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </SettingsSection>

        {/* Support & Emergency Contacts */}
        <SettingsSection
          icon={Phone}
          title="Support & Emergency Contacts"
          description="Numbers and email behind the support buttons in the app"
        >
          {[
            { key: 'supportPhone', label: 'Call Support Number', type: 'tel', placeholder: 'e.g. +919876543210' },
            { key: 'emergencyPhone', label: 'Emergency Number', type: 'tel', placeholder: 'e.g. +919876543210 or 112' },
            { key: 'whatsappNumber', label: 'WhatsApp Number', type: 'tel', placeholder: 'e.g. +919876543210' },
            { key: 'supportEmail', label: 'Support Email', type: 'email', placeholder: 'e.g. support@example.com' },
          ].map((field) => (
            <div key={field.key}>
              <label className={labelClass} htmlFor={field.key}>{field.label}</label>
              <input
                id={field.key}
                className={inputClass + ' mt-1.5'}
                type={field.type}
                placeholder={field.placeholder}
                value={supportContact[field.key]}
                onChange={(e) => setSupportContact((prev) => ({ ...prev, [field.key]: e.target.value }))}
              />
            </div>
          ))}
          <AppPrimaryButton
            type="button"
            loading={saving === 'Support Contacts'}
            disabled={Object.values(supportContact).some((v) => !String(v).trim())}
            onClick={() => handleSave('Support Contacts', adminSettingsApi.updateSupportContact, supportContact)}
          >
            Save Support Contacts
          </AppPrimaryButton>
        </SettingsSection>

        {/* Platform Fee */}
        <SettingsSection
          icon={Percent}
          title="Platform Fee"
          description="Configure platform fee and toggle whether it applies to User bill or Service Provider earnings"
        >

          <div>
            <label className={labelClass}>Fee Type</label>
            <SearchableSelect
              className="mt-1.5"
              value={feeType}
              onChange={(val) => setFeeType(val)}
              options={[
                { label: 'Percentage (%)', value: 'percentage' },
                { label: 'Fixed (₹)', value: 'fixed' }
              ]}
            />
          </div>
          <div>
            <label className={labelClass}>Value</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              placeholder={feeType === 'percentage' ? 'e.g. 5' : 'e.g. 50'}
              value={feeValue}
              onChange={(e) => setFeeValue(e.target.value)}
            />
          </div>
          <RoleApplicabilityToggles
            title="Apply Platform Fee To"
            userChecked={feeApplyToUser}
            onToggleUser={setFeeApplyToUser}
            userHint="Added to customer's booking bill & invoice"
            providerChecked={feeApplyToProvider}
            onToggleProvider={setFeeApplyToProvider}
            providerHint="Deducted from service provider's job earnings"
          />
          <AppPrimaryButton
            type="button"
            loading={saving === 'Platform Fee'}
            onClick={() => handleSave('Platform Fee', adminSettingsApi.updatePlatformFees, {
              type: feeType,
              value: Number(feeValue),
              applyToUser: feeApplyToUser,
              applyToProvider: feeApplyToProvider,
              isActive: feeApplyToUser || feeApplyToProvider,
            })}
          >
            Save Platform Fee
          </AppPrimaryButton>
        </SettingsSection>

        {/* Commission */}
        <SettingsSection
          icon={IndianRupee}
          title="Commission"
          description="Percentage commission and whether it applies to User bill, Service Provider earnings, or both"
        >

          <div>
            <label className={labelClass}>Commission Percentage</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              max={100}
              placeholder="e.g. 10"
              value={commissionPercent}
              onChange={(e) => setCommissionPercent(e.target.value)}
            />
          </div>
          <RoleApplicabilityToggles
            title="Apply Commission To"
            userChecked={commissionApplyToUser}
            onToggleUser={setCommissionApplyToUser}
            userHint="Added as a service commission charge to customer's bill"
            providerChecked={commissionApplyToProvider}
            onToggleProvider={setCommissionApplyToProvider}
            providerHint="Deducted from service provider's payout & wallet holds"
          />
          <AppPrimaryButton
            type="button"
            loading={saving === 'Commission'}
            onClick={() => handleSave('Commission', adminSettingsApi.updateCommission, {
              type: commissionType,
              globalPercentage: Number(commissionPercent),
              applyToUser: commissionApplyToUser,
              applyToProvider: commissionApplyToProvider,
              isActive: commissionApplyToUser || commissionApplyToProvider,
            })}
          >
            Save Commission
          </AppPrimaryButton>
        </SettingsSection>

        {/* Dynamic Minimum Wallet Balance & Booking Eligibility */}
        <SettingsSection
          icon={ShieldCheck}
          title="Wallet Eligibility Settings"
          description="Dynamic minimum provider balance & booking commission reservation"
        >
          <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-sm font-extrabold text-blue-950">Dynamic Minimum Wallet Balance & Commission Hold</p>
                <p className="mt-1 text-xs text-blue-800 leading-relaxed max-w-xl">
                  Configure default minimum wallet balance (₹300), booking commission percentage (25%), atomic commission holds at booking acceptance, and view live provider eligibility audits.
                </p>
              </div>
              <Link
                to="/admin/wallet-eligibility"
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-blue-600/20 hover:bg-blue-700 transition shrink-0"
              >
                <ShieldCheck className="h-4 w-4" />
                Open Wallet Eligibility Hub &rarr;
              </Link>
            </div>
          </div>
        </SettingsSection>

        {/* GST */}
        <SettingsSection
          icon={Receipt}
          title="GST Settings & Category Rates"
          description="Master User / Service Provider GST switches plus per-category GST percentages"
        >
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-slate-800">
                  Global GST Applicability
                </p>
                <p className="text-[11px] text-slate-500">
                  Master switches control whether GST is applied to Users and/or Service Providers
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-700">
                User: {gstApplyToUser ? 'ON' : 'OFF'} • Provider: {gstApplyToProvider ? 'ON' : 'OFF'}
              </span>
            </div>

            <div>
              <label className={labelClass}>Default / Fallback GST (%)</label>
              <input
                className={inputClass + ' mt-1.5'}
                type="number"
                min={0}
                max={100}
                placeholder="e.g. 18 (used if a category has no GST rate set)"
                value={gstDefaultPercentage}
                onChange={(e) => setGstDefaultPercentage(e.target.value)}
              />
            </div>

            <RoleApplicabilityToggles
              title="Apply GST To"
              userChecked={gstApplyToUser}
              onToggleUser={setGstApplyToUser}
              userHint="Added to customer's booking bill & invoice"
              providerChecked={gstApplyToProvider}
              onToggleProvider={setGstApplyToProvider}
              providerHint="Deducted from service provider's job earnings"
            />

            <AppPrimaryButton
              type="button"
              loading={saving === 'Global GST'}
              onClick={() => handleSave('Global GST', adminSettingsApi.updateGstPercentage, {
                defaultPercentage: Number(gstDefaultPercentage || 0),
                gstPercentage: Number(gstDefaultPercentage || 0),
                applyToUser: gstApplyToUser,
                applyToProvider: gstApplyToProvider,
                isActive: gstApplyToUser || gstApplyToProvider,
              })}
            >
              Save Global GST Settings
            </AppPrimaryButton>
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-4">
            <p className="text-xs font-black uppercase tracking-wider text-slate-800">
              Category-wise GST Rate
            </p>
            <div>
              <label className={labelClass}>Select Category</label>
              <SearchableSelect
                className="mt-1.5"
                value={selectedGstCategory}
                placeholder="-- Choose Category --"
                options={categories.map(cat => ({ label: cat.name, value: cat._id }))}
                onChange={(val) => {
                   setSelectedGstCategory(val)
                   const cat = categories.find(c => c._id === val)
                   if (cat) {
                     setGstPercentage(String(cat.gstPercentage || 0))
                     setIsGstActive(cat.isGstActive !== false)
                   } else {
                     setGstPercentage('')
                     setIsGstActive(true)
                   }
                }}
              />
            </div>
            <div>
              <label className={labelClass}>Category GST (%)</label>
              <input
                className={inputClass + ' mt-1.5'}
                type="number"
                min={0}
                max={100}
                placeholder="e.g. 18"
                value={gstPercentage}
                onChange={(e) => setGstPercentage(e.target.value)}
                disabled={!selectedGstCategory}
              />
            </div>
            <div className="flex items-center gap-3 mt-1.5">
              <button
                type="button"
                role="switch"
                aria-checked={isGstActive}
                disabled={!selectedGstCategory}
                onClick={() => setIsGstActive(!isGstActive)}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${isGstActive ? 'bg-brand' : 'bg-slate-200'} ${!selectedGstCategory ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${isGstActive ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
              <label className={`text-sm font-medium text-slate-700 ${!selectedGstCategory ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`} onClick={() => { if(selectedGstCategory) setIsGstActive(!isGstActive) }}>Category GST Active</label>
            </div>
            <AppPrimaryButton
              type="button"
              loading={saving === 'GST'}
              disabled={!selectedGstCategory}
              onClick={() => {
                handleSave('GST', (payload) => updateAdminLabourCategoryGst(selectedGstCategory, payload), {
                  gstPercentage: Number(gstPercentage),
                  isGstActive: isGstActive,
                }).then(() => {
                  // Update local state so it stays correctly configured when switching
                  setCategories(prev => prev.map(c => c._id === selectedGstCategory ? { ...c, gstPercentage: Number(gstPercentage), isGstActive } : c))
                })
              }}
            >
              Save Category GST
            </AppPrimaryButton>
          </div>

          {/* Category GST Breakdown Overview */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-slate-800">
                  Category GST Rates Overview
                </p>
                <p className="text-[11px] text-slate-500">
                  Live tax percentage applied to each service category
                </p>
              </div>
              <span className="text-[10px] font-extrabold text-brand bg-brand/10 border border-brand/20 px-2 py-0.5 rounded-full">
                {categories.length} Categories
              </span>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={gstSearch}
                onChange={(e) => setGstSearch(e.target.value)}
                placeholder="Search category GST..."
                className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs outline-none focus:border-brand"
              />
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1 divide-y divide-slate-100">
              {categories
                .filter(c => (c.name || '').toLowerCase().includes(gstSearch.toLowerCase()))
                .map((cat) => {
                  const isSelected = selectedGstCategory === cat._id
                  const hasGst = cat.isGstActive !== false && Number(cat.gstPercentage || 0) > 0
                  return (
                    <div
                      key={cat._id}
                      className={`flex items-center justify-between p-2.5 rounded-xl transition cursor-pointer ${
                        isSelected
                          ? 'bg-brand/10 border border-brand/30 shadow-2xs'
                          : 'bg-white hover:bg-slate-50 border border-slate-100'
                      }`}
                      onClick={() => {
                        setSelectedGstCategory(cat._id)
                        setGstPercentage(String(cat.gstPercentage || 0))
                        setIsGstActive(cat.isGstActive !== false)
                      }}
                    >
                      <div className="min-w-0 flex-1 pr-2">
                        <p className="text-xs font-bold text-slate-900 truncate">{cat.name}</p>
                        <p className="text-[10px] text-slate-400 font-mono truncate">{cat.slug || cat._id}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-black border ${
                            hasGst
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : cat.isGstActive === false
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          <Receipt className="h-3 w-3" />
                          {hasGst
                            ? `${cat.gstPercentage}% GST`
                            : cat.isGstActive === false
                            ? 'Disabled'
                            : '0% (Exempt)'}
                        </span>
                        <button
                          type="button"
                          className="text-[10px] font-bold text-blue-600 hover:text-blue-800 px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200"
                        >
                          {isSelected ? 'Editing' : 'Select'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              {categories.filter(c => (c.name || '').toLowerCase().includes(gstSearch.toLowerCase())).length === 0 && (
                <p className="text-xs text-center text-slate-400 py-3">No matching categories found</p>
              )}
            </div>
          </div>
        </SettingsSection>

        {/* Payment Modes */}
        <SettingsSection
          icon={Wallet}
          title="Payment Modes"
          description="Enable or disable available payment modes for customers"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={cashEnabled}
                onClick={() => setCashEnabled(!cashEnabled)}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${cashEnabled ? 'bg-brand' : 'bg-slate-200'}`}
              >
                <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${cashEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
              <label className="text-sm font-medium text-slate-700 cursor-pointer" onClick={() => setCashEnabled(!cashEnabled)}>Cash Payments</label>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={onlineEnabled}
                onClick={() => setOnlineEnabled(!onlineEnabled)}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${onlineEnabled ? 'bg-brand' : 'bg-slate-200'}`}
              >
                <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${onlineEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
              <label className="text-sm font-medium text-slate-700 cursor-pointer" onClick={() => setOnlineEnabled(!onlineEnabled)}>Online Payments</label>
            </div>
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'payment'}
            onClick={() => handleSave('Payment Modes', adminSettingsApi.updatePaymentModes, { cashEnabled, onlineEnabled })}
          >
            Save Payment Modes
          </AppPrimaryButton>
        </SettingsSection>

        {/* Welcome Kit Fee */}
        <SettingsSection
          icon={IndianRupee}
          title="Welcome Kit Fee"
          description="One-time fee every new service partner pays for the Welcome Kit. Partners who already paid keep the amount they paid."
        >
          <div>
            <label className={labelClass}>Welcome Kit Fee (₹)</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              placeholder="e.g. 999"
              value={welcomeKitFee}
              onChange={(e) => setWelcomeKitFee(e.target.value)}
            />
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'Welcome Kit Fee'}
            disabled={welcomeKitFee === '' || Number(welcomeKitFee) < 0}
            onClick={() => handleSave('Welcome Kit Fee', adminSettingsApi.updateWelcomeKitFee, {
              welcomeKitFee: Number(welcomeKitFee),
            })}
          >
            Save Welcome Kit Fee
          </AppPrimaryButton>
        </SettingsSection>

        {/* Cancellation Penalty */}
        <SettingsSection
          icon={AlertTriangle}
          title="Cancellation Penalty"
          description="Fixed penalty charged for booking cancellations (applies to customer and provider cancellations)"
          accent="amber-600"
        >
          <div>
            <label className={labelClass}>Penalty Amount (₹)</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              placeholder="e.g. 50"
              value={cancellationPenalty}
              onChange={(e) => setCancellationPenalty(e.target.value)}
            />
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'Penalty'}
            onClick={() => handleSave('Penalty', adminSettingsApi.updateCancellationPenalty, {
              cancellationPenalty: Number(cancellationPenalty),
            })}
          >
            Save Penalty
          </AppPrimaryButton>
        </SettingsSection>

        {/* Simulated Opportunity Alerts Global Toggle */}
        <SettingsSection
          icon={Radio}
          title="Simulated Opportunity Alerts"
          description="Global toggle for simulated booking alerts to engage vendors"
          accent="amber-600"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-3 rounded-2xl bg-slate-50 border border-slate-200/80">
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={simulatedOpportunitiesEnabled}
                onClick={() => setSimulatedOpportunitiesEnabled(!simulatedOpportunitiesEnabled)}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${simulatedOpportunitiesEnabled ? 'bg-brand' : 'bg-slate-200'}`}
              >
                <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${simulatedOpportunitiesEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
              <div>
                <label className="text-sm font-bold text-slate-800 cursor-pointer" onClick={() => setSimulatedOpportunitiesEnabled(!simulatedOpportunitiesEnabled)}>
                  Simulated Opportunity Alerts
                </label>
                <p className="text-xs font-semibold text-slate-500">
                  {simulatedOpportunitiesEnabled ? 'Status: ON 🟢 — Alerts can be sent to vendors.' : 'Status: OFF 🔴 — Alerts are currently disabled.'}
                </p>
              </div>
            </div>
            <Link
              to="/admin/simulated-opportunities"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-extrabold text-slate-700 shadow-xs hover:bg-slate-100 transition shrink-0"
            >
              <Radio className="h-3.5 w-3.5 text-amber-600" />
              Manage & Send Alerts
            </Link>
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'Simulated'}
            onClick={() => handleSave('Simulated Opportunities', adminSettingsApi.updateSimulatedOpportunitiesToggle, {
              simulatedOpportunitiesEnabled,
            })}
          >
            Save Alert Setting
          </AppPrimaryButton>
        </SettingsSection>

        {/* Dynamic Subscription */}
        <SettingsSection
          icon={Clock}
          title="Daily Subscription"
          description="Configure the daily ₹19 model and active window"
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={isUserSubscriptionEnabled}
              onClick={() => setIsUserSubscriptionEnabled(!isUserSubscriptionEnabled)}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${isUserSubscriptionEnabled ? 'bg-brand' : 'bg-slate-200'}`}
            >
              <span aria-hidden="true" className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${isUserSubscriptionEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
            <label className="text-sm font-medium text-slate-700 cursor-pointer" onClick={() => setIsUserSubscriptionEnabled(!isUserSubscriptionEnabled)}>Enable Daily Subscriptions</label>
          </div>
          <div>
            <label className={labelClass}>Daily Price (₹)</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              placeholder="e.g. 19"
              value={dailySubscriptionPrice}
              onChange={(e) => setDailySubscriptionPrice(e.target.value)}
            />
          </div>
          <div>
            <label className={labelClass}>Free Trial (Days)</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0}
              placeholder="e.g. 3"
              value={freeTrialDays}
              onChange={(e) => setFreeTrialDays(e.target.value)}
            />
          </div>
          <div>
            <label className={labelClass}>Free Trial Message</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="text"
              placeholder="e.g. Welcome! Enjoy your free trial period."
              value={freeTrialMessage}
              onChange={(e) => setFreeTrialMessage(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Start Hour (0-23)</label>
              <input
                className={inputClass + ' mt-1.5'}
                type="number"
                min={0} max={23}
                placeholder="e.g. 8"
                value={subscriptionStartHour}
                onChange={(e) => setSubscriptionStartHour(e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>End Hour (0-23)</label>
              <input
                className={inputClass + ' mt-1.5'}
                type="number"
                min={0} max={23}
                placeholder="e.g. 20"
                value={subscriptionEndHour}
                onChange={(e) => setSubscriptionEndHour(e.target.value)}
              />
            </div>
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'Subscription'}
            onClick={() => {
              handleSave('Subscription Toggle', adminSettingsApi.updateUserSubscriptionToggle, {
                isUserSubscriptionEnabled
              })
              handleSave('Subscription Settings', adminSettingsApi.updateDynamicSubscriptionSettings, {
                dailySubscriptionPrice: Number(dailySubscriptionPrice),
                freeTrialDays: Number(freeTrialDays),
                freeTrialMessage,
                subscriptionStartHour: Number(subscriptionStartHour),
                subscriptionEndHour: Number(subscriptionEndHour),
              })
            }}
          >
            Save Subscription Settings
          </AppPrimaryButton>
        </SettingsSection>

        {/* Max Hour Discount */}
        <SettingsSection
          icon={Percent}
          title="Max-Hour Discount"
          description="Discount applied automatically when a customer books for 8+ hours"
          accent="emerald-600"
        >
          <div>
            <label className={labelClass}>Discount Percentage (%)</label>
            <input
              className={inputClass + ' mt-1.5'}
              type="number"
              min={0} max={100}
              placeholder="e.g. 10"
              value={maxHourDiscountPercentage}
              onChange={(e) => setMaxHourDiscountPercentage(e.target.value)}
            />
          </div>
          <AppPrimaryButton
            type="button"
            loading={saving === 'Discount'}
            onClick={() => handleSave('Discount', adminSettingsApi.updateMaxHourDiscount, {
              maxHourDiscountPercentage: Number(maxHourDiscountPercentage),
            })}
          >
            Save Discount
          </AppPrimaryButton>
        </SettingsSection>

        {/* Minimum Booking Amount */}
        <SettingsSection
          icon={IndianRupee}
          title="Minimum Booking Amount"
          description="Set a minimum order total required for customers to place any booking"
          accent="rose-600"
        >
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
            <div className="min-w-0 cursor-pointer" onClick={() => setMinBookingActive((v) => !v)}>
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-slate-800">Enforce Minimum Booking Amount</p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                    minBookingActive && Number(minBookingAmount) > 0
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {minBookingActive && Number(minBookingAmount) > 0
                    ? `Active: ₹${Number(minBookingAmount).toLocaleString('en-IN')}`
                    : 'Off'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">
                When ON, bookings totaling below this amount are blocked with a clear notice to the customer.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={minBookingActive}
              onClick={() => setMinBookingActive((v) => !v)}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${minBookingActive ? 'bg-brand' : 'bg-slate-200'}`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${minBookingActive ? 'translate-x-5' : 'translate-x-0'}`}
              />
            </button>
          </div>

          <div>
            <label className={labelClass} htmlFor="min-booking-amount-input">
              Fixed Minimum Booking Amount (₹)
            </label>
            <div className="relative mt-1.5">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 font-bold text-slate-400">
                ₹
              </div>
              <input
                id="min-booking-amount-input"
                className={inputClass + ' pl-8 font-mono font-bold'}
                type="number"
                min={0}
                step={1}
                placeholder="e.g. 299 (0 to disable)"
                value={minBookingAmount}
                onChange={(e) => setMinBookingAmount(e.target.value)}
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[0, 99, 199, 299, 499, 999].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setMinBookingAmount(String(preset))
                    setMinBookingActive(preset > 0)
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                    Number(minBookingAmount) === preset && (preset === 0 ? !minBookingActive : minBookingActive)
                      ? 'border-brand bg-brand text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-brand/40'
                  }`}
                >
                  {preset === 0 ? 'Off (₹0)' : `₹${preset}`}
                </button>
              ))}
            </div>
          </div>

          <AppPrimaryButton
            type="button"
            loading={saving === 'Minimum Booking Amount'}
            onClick={() => {
              const numAmt = Math.max(0, Number(minBookingAmount) || 0)
              if (minBookingActive && numAmt <= 0) {
                showToast('Enter a minimum booking amount greater than ₹0 or turn the toggle OFF', 'error')
                return
              }
              const nextActive = minBookingActive && numAmt > 0
              setMinBookingAmount(String(numAmt))
              setMinBookingActive(nextActive)
              handleSave('Minimum Booking Amount', adminSettingsApi.updateMinimumBookingAmount, {
                amount: numAmt,
                isActive: nextActive,
              })
            }}
          >
            Save Minimum Booking Amount
          </AppPrimaryButton>
        </SettingsSection>

        {/* Special Offer Eligibility (First-N Orders) */}
        <SettingsSection
          icon={Percent}
          title="Special Offer Eligibility (First N Orders)"
          description="Limit promotional service offers to a customer's first N orders"
          accent="amber-600"
        >
          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
            <div className="min-w-0 cursor-pointer" onClick={() => setSpecialOfferActive((v) => !v)}>
              <div className="flex items-center gap-2">
                <p className="text-sm font-bold text-slate-800">Limit Offers to First Orders Only</p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                    specialOfferActive
                      ? Number(specialOfferMaxOrders) === 0
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  {specialOfferActive
                    ? Number(specialOfferMaxOrders) === 0
                      ? 'Paused (0 Orders)'
                      : `First ${Number(specialOfferMaxOrders) || 0} Orders`
                    : 'Unlimited Orders'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">
                When ON, only a customer&apos;s first N valid orders get special service discounts; later orders use regular rates.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={specialOfferActive}
              onClick={() => setSpecialOfferActive((v) => !v)}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${specialOfferActive ? 'bg-brand' : 'bg-slate-200'}`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${specialOfferActive ? 'translate-x-5' : 'translate-x-0'}`}
              />
            </button>
          </div>

          <div>
            <label className={labelClass} htmlFor="special-offer-max-orders">
              Eligible Orders Per User (First N Orders)
            </label>
            <input
              id="special-offer-max-orders"
              className={inputClass + ' mt-1.5 font-mono font-bold'}
              type="number"
              min={0}
              step={1}
              placeholder="e.g. 3"
              value={specialOfferMaxOrders}
              onChange={(e) => setSpecialOfferMaxOrders(e.target.value)}
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[1, 2, 3, 5, 10].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setSpecialOfferMaxOrders(String(preset))
                    setSpecialOfferActive(true)
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                    specialOfferActive && Number(specialOfferMaxOrders) === preset
                      ? 'border-brand bg-brand text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-brand/40'
                  }`}
                >
                  First {preset} {preset === 1 ? 'Order' : 'Orders'}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSpecialOfferActive(false)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                  !specialOfferActive
                    ? 'border-emerald-600 bg-emerald-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-emerald-400'
                }`}
              >
                Unlimited
              </button>
            </div>
          </div>

          <AppPrimaryButton
            type="button"
            loading={saving === 'Special Offer Limit'}
            onClick={() => {
              const numOrders = Math.max(0, Math.floor(Number(specialOfferMaxOrders) || 0))
              setSpecialOfferMaxOrders(String(numOrders))
              handleSave('Special Offer Limit', adminSettingsApi.updateSpecialOfferSettings, {
                isActive: specialOfferActive,
                maxEligibleOrders: numOrders,
              })
            }}
          >
            Save Special Offer Limit
          </AppPrimaryButton>
        </SettingsSection>

        {/* First-User Offers Popup Content */}
        <div id="first-user-offer-popup" className="scroll-mt-24">
          <SettingsSection
            icon={Gift}
            title="First-User Offers Popup Content"
            description="Manage the popup shown to new users on signup/first login and eligible first-N-order users on Home"
            accent="amber-600"
          >
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
              <div
                className="min-w-0 cursor-pointer"
                onClick={() => setOfferPopup((p) => ({ ...p, isEnabled: !p.isEnabled }))}
              >
                <div className="flex items-center gap-2">
                  <p className="text-sm font-bold text-slate-800">Enable First-User Offers Popup</p>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                      offerPopup.isEnabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {offerPopup.isEnabled ? 'Active' : 'Disabled'}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Shows Admin&apos;s Welcome Bonus &amp; discounted service deals in a popup for eligible users.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={offerPopup.isEnabled}
                onClick={() => setOfferPopup((p) => ({ ...p, isEnabled: !p.isEnabled }))}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-brand focus:ring-offset-2 ${offerPopup.isEnabled ? 'bg-brand' : 'bg-slate-200'}`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${offerPopup.isEnabled ? 'translate-x-5' : 'translate-x-0'}`}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="offer-popup-badge">
                  Popup Badge Text
                </label>
                <input
                  id="offer-popup-badge"
                  className={inputClass + ' mt-1.5'}
                  type="text"
                  placeholder="First-User Exclusive"
                  value={offerPopup.badgeText}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, badgeText: e.target.value }))}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="offer-popup-title">
                  Popup Heading / Title
                </label>
                <input
                  id="offer-popup-title"
                  className={inputClass + ' mt-1.5'}
                  type="text"
                  placeholder="Welcome! Your First-Order Offers Are Unlocked"
                  value={offerPopup.title}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, title: e.target.value }))}
                />
              </div>
            </div>

            <div>
              <label className={labelClass} htmlFor="offer-popup-subtitle">
                Popup Subtitle / Message
              </label>
              <textarea
                id="offer-popup-subtitle"
                rows={2}
                className={inputClass + ' mt-1.5 resize-none'}
                placeholder="Enjoy your registration wallet bonus and exclusive discounted service deals from Admin."
                value={offerPopup.subtitle}
                onChange={(e) => setOfferPopup((p) => ({ ...p, subtitle: e.target.value }))}
              />
            </div>

            {/* Banner Image Upload / URL */}
            <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Optional Popup Banner Image
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Shown inside the popup header instead of the default gift badge
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    ref={popupBannerInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0]
                      if (!file) return
                      setUploadingPopupBanner(true)
                      try {
                        const res = await uploadMedia(file, UPLOAD_FOLDERS.GENERAL_MEDIA)
                        const url = assetUrlFromUpload(res)
                        if (url) {
                          setOfferPopup((p) => ({ ...p, bannerImageUrl: url }))
                          showToast('Popup banner image uploaded')
                        }
                      } catch (err) {
                        showToast(err instanceof ApiError ? err.message : 'Failed to upload banner image', 'error')
                      } finally {
                        setUploadingPopupBanner(false)
                        if (popupBannerInputRef.current) popupBannerInputRef.current.value = ''
                      }
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingPopupBanner}
                    onClick={() => popupBannerInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {uploadingPopupBanner ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />}
                    <span>{uploadingPopupBanner ? 'Uploading...' : 'Upload Image'}</span>
                  </button>
                  {offerPopup.bannerImageUrl ? (
                    <button
                      type="button"
                      onClick={() => setOfferPopup((p) => ({ ...p, bannerImageUrl: '' }))}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
              <input
                type="url"
                placeholder="Or paste image URL (https://...)"
                value={offerPopup.bannerImageUrl}
                onChange={(e) => setOfferPopup((p) => ({ ...p, bannerImageUrl: e.target.value }))}
                className={inputClass}
              />
              {offerPopup.bannerImageUrl ? (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <img
                    src={offerPopup.bannerImageUrl}
                    alt="Offer popup banner preview"
                    className="h-32 w-full object-cover"
                  />
                </div>
              ) : null}
            </div>

            {/* Offer Highlights List */}
            <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Offer Highlights List
                </p>
                <span className="text-[11px] font-semibold text-slate-500">
                  {(offerPopup.highlights || []).length} point{(offerPopup.highlights || []).length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="space-y-2">
                {(offerPopup.highlights || []).map((line, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={line}
                      onChange={(e) => {
                        const next = [...(offerPopup.highlights || [])]
                        next[idx] = e.target.value
                        setOfferPopup((p) => ({ ...p, highlights: next }))
                      }}
                      className={inputClass + ' py-2'}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setOfferPopup((p) => ({
                          ...p,
                          highlights: (p.highlights || []).filter((_, i) => i !== idx),
                        }))
                      }}
                      className="shrink-0 rounded-xl border border-rose-200 bg-white p-2.5 text-rose-600 hover:bg-rose-50"
                      aria-label="Remove highlight"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  value={newHighlightInput}
                  onChange={(e) => setNewHighlightInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newHighlightInput.trim()) {
                      e.preventDefault()
                      setOfferPopup((p) => ({
                        ...p,
                        highlights: [...(p.highlights || []), newHighlightInput.trim()],
                      }))
                      setNewHighlightInput('')
                    }
                  }}
                  placeholder="Add new highlight line (e.g. Zero extra fee on first booking)"
                  className={inputClass + ' py-2'}
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newHighlightInput.trim()) return
                    setOfferPopup((p) => ({
                      ...p,
                      highlights: [...(p.highlights || []), newHighlightInput.trim()],
                    }))
                    setNewHighlightInput('')
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-brand px-3.5 py-2.5 text-xs font-bold text-white hover:bg-brand-600"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </div>

            {/* Included Offer Sections + CTA Text */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 cursor-pointer">
                <div>
                  <p className="text-xs font-bold text-slate-800">Show Welcome Wallet Bonus</p>
                  <p className="text-[11px] text-slate-500">Show ₹{(walletSettings.welcomeBonusAmount ?? 1000).toLocaleString('en-IN')} bonus card</p>
                </div>
                <input
                  type="checkbox"
                  checked={offerPopup.showWelcomeBonus !== false}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, showWelcomeBonus: e.target.checked }))}
                  className="h-4 w-4 accent-brand rounded"
                />
              </label>

              <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 cursor-pointer">
                <div>
                  <p className="text-xs font-bold text-slate-800">Show Discounted Services</p>
                  <p className="text-[11px] text-slate-500">Show active service offers in popup</p>
                </div>
                <input
                  type="checkbox"
                  checked={offerPopup.showDiscountedServices !== false}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, showDiscountedServices: e.target.checked }))}
                  className="h-4 w-4 accent-brand rounded"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className={labelClass} htmlFor="offer-popup-cta">
                  Primary Button Text
                </label>
                <input
                  id="offer-popup-cta"
                  className={inputClass + ' mt-1.5'}
                  type="text"
                  placeholder="Book & Claim Offer"
                  value={offerPopup.ctaText}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, ctaText: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="offer-popup-secondary-cta">
                  Wallet Button Text
                </label>
                <input
                  id="offer-popup-secondary-cta"
                  className={inputClass + ' mt-1.5'}
                  type="text"
                  placeholder="View Wallet"
                  value={offerPopup.secondaryCtaText}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, secondaryCtaText: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="offer-popup-max-services">
                  Max Services Shown
                </label>
                <input
                  id="offer-popup-max-services"
                  className={inputClass + ' mt-1.5 font-mono font-bold'}
                  type="number"
                  min={1}
                  max={12}
                  value={offerPopup.maxServicesToShow}
                  onChange={(e) => setOfferPopup((p) => ({ ...p, maxServicesToShow: e.target.value }))}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <div className="flex-1 min-w-[200px]">
                <AppPrimaryButton
                  type="button"
                  loading={saving === 'First-User Offers Popup'}
                  onClick={() => {
                    const cleanHighlights = (offerPopup.highlights || []).map((h) => String(h || '').trim()).filter(Boolean)
                    const maxServices = Math.max(1, Math.min(12, Math.floor(Number(offerPopup.maxServicesToShow) || 6)))
                    setOfferPopup((p) => ({ ...p, highlights: cleanHighlights, maxServicesToShow: maxServices }))
                    handleSave('First-User Offers Popup', adminSettingsApi.updateFirstUserOfferPopup, {
                      ...offerPopup,
                      highlights: cleanHighlights,
                      maxServicesToShow: maxServices,
                    })
                  }}
                >
                  Save Offer Popup Content
                </AppPrimaryButton>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPopupOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-extrabold text-amber-900 hover:bg-amber-100 transition"
              >
                <Eye className="h-4 w-4" />
                Preview Popup
              </button>
            </div>
          </SettingsSection>
        </div>

        {/* Dynamic Wallet Deduction & Welcome Bonus Settings Section */}
        <SettingsSection
          icon={Wallet}
          title="Customer Wallet & Welcome Bonus Settings"
          description="Control the customer registration welcome bonus and the share of the booking price payable from the wallet."
          accent="brand"
        >
          {/* 1. Welcome Bonus on Registration */}
          <div className="p-3.5 bg-gradient-to-r from-amber-50/60 to-white border border-amber-200/80 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-amber-900">
                  Customer Registration Welcome Bonus
                </p>
                <p className="text-[11px] text-slate-500">
                  Automatically credited to newly registered customer accounts on sign-up.
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={walletSettings.welcomeBonusEnabled}
                  onChange={(e) => setWalletSettings({ ...walletSettings, welcomeBonusEnabled: e.target.checked })}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500"></div>
              </label>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className={labelClass}>Welcome Bonus Amount (₹)</label>
                <span className="text-[11px] font-semibold text-slate-400">Permitted: ₹500 - ₹1,500</span>
              </div>
              <div className="relative mt-1.5">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400 font-bold">
                  ₹
                </div>
                <input
                  className={inputClass + ' pl-7 font-mono font-bold'}
                  type="number"
                  min={500}
                  max={1500}
                  step={1}
                  placeholder="1000"
                  value={walletSettings.welcomeBonusAmount}
                  onChange={(e) => setWalletSettings({ ...walletSettings, welcomeBonusAmount: e.target.value === '' ? '' : Number(e.target.value) })}
                />
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {[500, 750, 1000, 1250, 1500].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setWalletSettings({ ...walletSettings, welcomeBonusAmount: preset })}
                    className={`px-2.5 py-1 text-xs font-bold rounded-lg border transition ${
                      Number(walletSettings.welcomeBonusAmount) === preset
                        ? 'bg-amber-500 text-white border-amber-500'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-amber-400'
                    }`}
                  >
                    ₹{preset.toLocaleString('en-IN')}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2. Checkout Usage Toggle */}
          <div className="flex items-center justify-between p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
            <div>
              <p className="text-xs font-bold text-slate-800">Enable Wallet Balance Usage at Checkout</p>
              <p className="text-[11px] text-slate-500">Allow customers to redeem their wallet funds towards booking bills.</p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={walletSettings.enabled}
                onChange={(e) => setWalletSettings({ ...walletSettings, enabled: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
            </label>
          </div>

          {/* 3. Max Wallet Deduction Limit */}
          <div>
            <div className="flex items-center justify-between">
              <label className={labelClass}>Booking Price Payable From Wallet (%)</label>
              <span className="text-[11px] font-semibold text-slate-400">Accepts 0 - 100%</span>
            </div>
            <div className="relative mt-1.5">
              <input
                className={inputClass}
                type="number"
                min={0}
                max={100}
                step={1}
                placeholder="5"
                value={walletSettings.walletDiscountPercentage}
                onChange={(e) => setWalletSettings({ ...walletSettings, walletDiscountPercentage: e.target.value === '' ? '' : Number(e.target.value) })}
              />
              <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-400 font-bold">
                %
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {[0, 5, 10, 20, 50, 100].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setWalletSettings({ ...walletSettings, walletDiscountPercentage: preset })}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg border transition ${
                    Number(walletSettings.walletDiscountPercentage) === preset
                      ? 'bg-brand text-white border-brand'
                      : 'bg-white text-slate-600 border-slate-200 hover:border-brand/40'
                  }`}
                >
                  {preset}%
                </button>
              ))}
            </div>
          </div>

          {walletSettings.updatedAt && (
            <p className="text-[11px] text-slate-400">
              Last saved: {new Date(walletSettings.updatedAt).toLocaleString('en-IN')}
              {walletSettings.updatedBy?.fullName ? ` by ${walletSettings.updatedBy.fullName}` : ''}
            </p>
          )}

          <div className="flex items-center justify-between pt-2">
            <AppPrimaryButton
              type="button"
              loading={saving === 'WalletDeduction'}
              onClick={async () => {
                const discountVal = Number(walletSettings.walletDiscountPercentage)
                if (isNaN(discountVal) || !isFinite(discountVal) || discountVal < 0 || discountVal > 100) {
                  showToast('Wallet deduction percentage must be between 0% and 100%', 'error')
                  return
                }

                const bonusVal = Number(walletSettings.welcomeBonusAmount)
                if (isNaN(bonusVal) || !Number.isInteger(bonusVal) || bonusVal < 500 || bonusVal > 1500) {
                  showToast('Welcome bonus amount must be between ₹500 and ₹1,500', 'error')
                  return
                }

                setSaving('WalletDeduction')
                try {
                  const res = await walletsApi.updateAdminWalletSettings({
                    enabled: Boolean(walletSettings.enabled),
                    walletDiscountPercentage: discountVal,
                    welcomeBonusEnabled: Boolean(walletSettings.welcomeBonusEnabled),
                    welcomeBonusAmount: bonusVal,
                  })
                  if (res.success) {
                    showToast('Wallet deduction & welcome bonus settings updated successfully!')
                    const updated = res.data?.settings || res.data
                    if (updated) {
                      setWalletSettings({
                        enabled: updated.enabled !== false,
                        walletDiscountPercentage: updated.walletDiscountPercentage ?? discountVal,
                        welcomeBonusEnabled: updated.welcomeBonusEnabled !== false,
                        welcomeBonusAmount: updated.welcomeBonusAmount ?? bonusVal,
                        updatedAt: updated.updatedAt,
                        updatedBy: updated.updatedBy,
                      })
                    }
                  }
                } catch (err) {
                  showToast(err.message || 'Failed to update wallet settings', 'error')
                } finally {
                  setSaving('')
                }
              }}
            >
              Save Wallet Settings
            </AppPrimaryButton>

            <Link
              to="/admin/wallet-rewards"
              className="text-xs font-bold text-brand hover:underline"
            >
              Open Full Wallet Hub & Simulator →
            </Link>
          </div>
        </SettingsSection>

      </div>

      <FirstUserOffersModal
        open={previewPopupOpen}
        onClose={() => setPreviewPopupOpen(false)}
        popupConfig={offerPopup}
        welcomeBonus={{
          enabled: walletSettings.enabled !== false && walletSettings.welcomeBonusEnabled !== false,
          amount: Number(walletSettings.welcomeBonusAmount ?? 1000),
          credited: true,
        }}
        specialOffer={{
          isLimitEnabled: specialOfferActive,
          maxEligibleOrders: Math.max(0, Math.floor(Number(specialOfferMaxOrders) || 0)),
          remainingOfferOrders: Math.max(0, Math.floor(Number(specialOfferMaxOrders) || 0)),
          currentOrderNumber: 1,
          isEligible: true,
        }}
        offeredServices={[
          {
            _id: 'preview-service-1',
            name: 'Sample Discounted Service',
            parentCat: { name: 'Featured Category' },
            offer: {
              offerBadge: '20% OFF',
              displayOriginalPrice: '₹499',
              displayPrice: '₹399',
              displaySavings: '₹100',
            },
          },
        ]}
        isPreview
      />
    </div>
  )
}
