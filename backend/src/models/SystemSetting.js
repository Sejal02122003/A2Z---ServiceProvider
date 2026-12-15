import mongoose from 'mongoose'

export const DEFAULT_SUPPORT_CONTACT = {
  supportPhone: '+917610125193',
  emergencyPhone: '+917610125193',
  whatsappNumber: '+917610125193',
  supportEmail: 'rahulbairwa7610@gmail.com',
}

const platformFeeSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['fixed', 'percentage'],
      required: true,
      default: 'fixed',
    },
    value: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    isActive: { type: Boolean, default: true },
    applyToUser: { type: Boolean },
    applyToProvider: { type: Boolean },
  },
  { _id: false }
)

const gstSchema = new mongoose.Schema(
  {
    defaultPercentage: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },
    isActive: { type: Boolean, default: true },
    applyToUser: { type: Boolean },
    applyToProvider: { type: Boolean },
  },
  { _id: false }
)

const commissionSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['global', 'category', 'service'],
      required: true,
      default: 'global',
    },
    globalPercentage: {
      type: Number,
      min: 0,
      max: 100,
      default: 10,
    },
    // Allows overriding commission per category if needed in future, currently just global is managed here
    isActive: { type: Boolean, default: true },
    applyToUser: { type: Boolean },
    applyToProvider: { type: Boolean },
  },
  { _id: false }
)

const firstUserOfferPopupSchema = new mongoose.Schema(
  {
    isEnabled: { type: Boolean, default: true },
    badgeText: { type: String, trim: true, default: 'First-User Exclusive' },
    title: { type: String, trim: true, default: 'Welcome! Your First-Order Offers Are Unlocked' },
    subtitle: {
      type: String,
      trim: true,
      default: 'Enjoy your registration wallet bonus and exclusive discounted service deals from Admin.',
    },
    highlights: {
      type: [String],
      default: [
        'Instant checkout savings from your A2Z Welcome Wallet Bonus',
        'Special discounted prices unlocked on your first orders',
        'Valid across Salon, Cleaning, AC, Electrical & more',
      ],
    },
    bannerImageUrl: { type: String, trim: true, default: '' },
    ctaText: { type: String, trim: true, default: 'Book & Claim Offer' },
    secondaryCtaText: { type: String, trim: true, default: 'View Wallet' },
    showWelcomeBonus: { type: Boolean, default: true },
    showDiscountedServices: { type: Boolean, default: true },
    maxServicesToShow: { type: Number, min: 1, max: 12, default: 6 },
  },
  { _id: false }
)

const systemSettingSchema = new mongoose.Schema(
  {
    configKey: {
      type: String,
      unique: true,
      required: true,
      index: true,
      default: 'master_config',
    },
    platformFee: {
      type: platformFeeSchema,
      default: () => ({}),
    },
    gst: {
      type: gstSchema,
      default: () => ({}),
    },
    gstPercentage: {
      type: Number,
      min: 0,
      max: 100,
      default: 0,
    },

    commission: {
      type: commissionSchema,
      default: () => ({}),
    },
    paymentModes: {
      cashEnabled: { type: Boolean, default: true },
      onlineEnabled: { type: Boolean, default: true }
    },
    labourCashLimit: {
      type: Number,
      min: 0,
      default: 500,
    },
    cancellationPenalty: {
      type: Number,
      min: 0,
      default: 50,
    },
    // Admin-configurable minimum booking order value (0 or isActive=false disables)
    minimumBookingAmount: {
      isActive: { type: Boolean, default: false },
      amount: { type: Number, min: 0, default: 0 },
    },
    // Special Service Offer eligibility rule (apply only to customer's first N orders; admin editable)
    specialOffer: {
      isActive: { type: Boolean, default: true },
      maxEligibleOrders: { type: Number, min: 0, default: 3 },
    },
    // Admin-editable popup shown to first / eligible first-N-order users on signup & Home
    firstUserOfferPopup: {
      type: firstUserOfferPopupSchema,
      default: () => ({}),
    },
    // One-time Welcome Kit fee charged to every new service partner (admin controlled)
    welcomeKitFee: {
      type: Number,
      min: 0,
      default: 999,
    },
    globalBroadcastRadius: {
      type: Number,
      min: 1,
      default: 10,
    },
    // How far ahead of a SCHEDULED booking's start time the broadcast engine starts offering it
    // to providers. Bookings further out than this stay in CREATED until the cron brings them
    // within this window (admin-configurable instead of a hardcoded constant).
    broadcastLeadMinutes: {
      type: Number,
      min: 5,
      max: 1440,
      default: 65,
    },
    // How long a "soft offer" pass waits for a far-out SCHEDULED booking before giving up for now
    // (much longer than the urgent BROADCAST_TIMEOUT_MS, since nothing is time-critical yet).
    earlyOfferTimeoutMinutes: {
      type: Number,
      min: 1,
      max: 120,
      default: 10,
    },
    // How often the cron retries a soft offer pass for a still-unmatched far-out SCHEDULED booking.
    earlyOfferRetryIntervalHours: {
      type: Number,
      min: 1,
      max: 48,
      default: 6,
    },
    // How long before a SCHEDULED booking's start time to ask the assigned provider to reconfirm.
    reconfirmLeadHours: {
      type: Number,
      min: 1,
      max: 168,
      default: 24,
    },
    // How long the provider has to respond to a reconfirmation request before being released.
    reconfirmResponseWindowHours: {
      type: Number,
      min: 1,
      max: 48,
      default: 3,
    },
    timeSlots: {
      type: [String],
      default: ['08:00 AM', '10:00 AM', '12:00 PM', '02:00 PM', '04:00 PM', '06:00 PM'],
    },
    dailySubscriptionPrice: { type: Number, default: 19 },
    freeTrialDays: { type: Number, default: 3 },
    freeTrialMessage: { type: String, default: 'Welcome! Enjoy your free trial period.' },
    subscriptionStartHour: { type: Number, default: 8 }, // 8 AM
    subscriptionEndHour: { type: Number, default: 20 }, // 8 PM
    maxHourDiscountPercentage: { type: Number, default: 10 },
    isUserSubscriptionEnabled: { type: Boolean, default: false },
    simulatedOpportunitiesEnabled: { type: Boolean, default: true },
    branding: {
      logoUrl: { type: String, default: null },
      faviconUrl: { type: String, default: null },
    },
    // Contact details behind the app's support buttons (admin controlled)
    supportContact: {
      supportPhone: { type: String, trim: true, default: DEFAULT_SUPPORT_CONTACT.supportPhone },
      emergencyPhone: { type: String, trim: true, default: DEFAULT_SUPPORT_CONTACT.emergencyPhone },
      whatsappNumber: { type: String, trim: true, default: DEFAULT_SUPPORT_CONTACT.whatsappNumber },
      supportEmail: { type: String, trim: true, default: DEFAULT_SUPPORT_CONTACT.supportEmail },
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  { timestamps: true }
)

export const SystemSetting = mongoose.model('SystemSetting', systemSettingSchema)
