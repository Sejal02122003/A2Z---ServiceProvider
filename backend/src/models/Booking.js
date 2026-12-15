import mongoose from 'mongoose'

const bookingSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    laborId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
    },
    subcategoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LabourSubcategory',
      required: function() {
        return !this.packageBooking?.isPackage && !this.multiServiceBooking?.isMultiService
      },
    },
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LabourService',
      required: function() {
        return !this.packageBooking?.isPackage && !this.multiServiceBooking?.isMultiService
      },
    },
    serviceName: {
      type: String,
      trim: true,
    },
    subServiceId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    subServiceName: {
      type: String,
      trim: true,
    },
    type: {
      type: String,
      enum: ['INSTANT', 'SCHEDULED'],
      required: true,
    },
    date: {
      type: String,
    },
    scheduledAt: {
      type: Date,
    },
    timeSlot: {
      type: String,
    },
    endTime: {
      type: String,
    },
    images: {
      type: [String],
      default: []
    },
    notes: { 
      type: String, 
      trim: true 
    },
    durationKind: {
      type: String,
      enum: ['few_hours', 'full_day', 'multi_day'],
      default: 'few_hours'
    },
    hours: {
      type: Number,
      default: 1,
      min: 0.5 // supports 30-min (0.5) bookings
    },
    totalDurationMins: {
      type: Number,
      default: 60,
    },
    formattedDuration: {
      type: String,
    },
    extraHours: {
      type: Number,
      default: 0
    },
    extraAmount: {
      type: Number,
      default: 0
    },
    maxHourDiscount: {
      type: Number,
      default: 0
    },
    zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Zone' },
    zoneName: { type: String, trim: true },
    address: {
      locationText: { type: String, required: true, trim: true },
      // Could add lat/lng for geospatial querying
      coordinates: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: { type: [Number], default: [0, 0] },
      },
    },
    basePrice: { type: Number, required: true },
    platformFee: { type: Number, required: true, default: 0 },
    providerPlatformFee: { type: Number, default: 0 },
    taxes: { type: Number, default: 0 },
    providerTaxes: { type: Number, default: 0 },
    userCommissionAmount: { type: Number, default: 0 },
    walletDiscount: {
      applied: { type: Boolean, default: false },
      amount: { type: Number, default: 0 },
      percentage: { type: Number, default: 0 },
      eligibleAmount: { type: Number, default: 0 },
      walletTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction' },
    },
    serviceCredit: {
      credited: { type: Boolean, default: false, index: true },
      amount: { type: Number, default: 0 },
      percentage: { type: Number, default: 15 },
      eligibleAmount: { type: Number, default: 0 },
      walletTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction' },
      creditedAt: { type: Date },
      reversed: { type: Boolean, default: false },
      reversedAt: { type: Date },
      reversalTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletTransaction' },
    },
    packageBooking: {
      isPackage: { type: Boolean, default: false, index: true },
      packageId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServicePackage' },
      categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourCategory' },
      subcategoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourSubcategory' },
      packageName: { type: String, trim: true },
      packageSlug: { type: String, trim: true },
      packagePrice: { type: Number, default: 0 },
      originalPrice: { type: Number, default: 0 },
      savings: { type: Number, default: 0 },
      inclusions: [
        {
          serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourService' },
          name: { type: String, trim: true },
          brand: { type: String, trim: true, default: '' },
          quantity: { type: Number, default: 1 },
          duration: { type: String, trim: true, default: '' },
          description: { type: String, trim: true },
        },
      ],
      snapshot: { type: mongoose.Schema.Types.Mixed },
    },
    multiServiceBooking: {
      isMultiService: { type: Boolean, default: false, index: true },
      items: [
        {
          serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourService', required: true },
          subServiceId: { type: mongoose.Schema.Types.ObjectId },
          serviceName: { type: String, required: true },
          subServiceName: { type: String },
          categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourCategory' },
          subcategoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourSubcategory' },
          categoryName: { type: String },
          subcategoryName: { type: String },
          iconUrl: { type: String },
          unitPrice: { type: Number, required: true },
          originalPrice: { type: Number, default: 0 },
          quantity: { type: Number, default: 1 },
          hours: { type: Number, default: 1 },
          estimatedDurationMins: { type: Number, default: 45 },
          totalDurationMins: { type: Number, default: 45 },
          formattedDuration: { type: String },
          itemTotal: { type: Number, required: true },
          assignedLabourId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          status: {
            type: String,
            enum: ['PENDING', 'ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED', 'CANCELLED', 'REJECTED'],
            default: 'PENDING',
          },
          startOtp: { type: String },
          completionOtp: { type: String },
          startedAt: { type: Date },
          completedAt: { type: Date },
          cancellationReason: { type: String },
          cancelledAt: { type: Date },
        },
      ],
    },
    totalAmount: { type: Number, required: true },
    commissionAmount: { type: Number, required: true, default: 0 },
    chargeConfigSnapshot: { type: mongoose.Schema.Types.Mixed },
    commissionPercentageSnapshot: { type: Number },
    minimumBalanceSnapshot: { type: Number },
    commissionReservationId: { type: mongoose.Schema.Types.ObjectId, ref: 'WalletReservation' },
    walletReservationStatus: {
      type: String,
      enum: ['NONE', 'RESERVED', 'SETTLED', 'RELEASED'],
      default: 'NONE',
    },
    laborShare: { type: Number, required: true },
    paymentMethod: {
      type: String,
      enum: ['ONLINE', 'CASH', 'WALLET'],
      required: true,
    },
    paymentStatus: {
      type: String,
      enum: ['PENDING', 'PAID', 'REFUNDED'],
      default: 'PENDING',
    },
    adminSettlementStatus: {
      type: String,
      enum: ['PENDING', 'SETTLED'],
      default: 'PENDING',
    },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'CREATED',
        'BROADCASTING',
        'ACCEPTED',
        'PARTIALLY_ACCEPTED',
        'ASSIGNED',
        'EN_ROUTE',
        'STARTED',
        'PARTIALLY_COMPLETED',
        'COMPLETED',
        'PARTIALLY_CANCELLED',
        'CANCELLED',
        'CANCELLATION_REQUESTED',
        'REFUNDED',
        'FAILED',
      ],
      default: 'CREATED',
      index: true,
    },
    cancellationRecordId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BookingCancellationRecord',
    },
    reBroadcastReason: { type: String, default: '' },
    reBroadcastAt: { type: Date },
    releasedProviders: [{
      vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      reason: { type: String, default: '' },
      releasedAt: { type: Date, default: Date.now },
    }],
    broadcastRadius: { type: Number },
    // When the latest broadcast cycle started (re-search restarts the 90s window; createdAt does not)
    broadcastStartedAt: { type: Date },
    // When the latest "soft offer" pass ran for a far-out SCHEDULED booking (early match attempts
    // before the normal near-time broadcast window). Lets the cron pace retries.
    lastSoftBroadcastAt: { type: Date },
    // Pre-job check-in with the assigned provider for SCHEDULED bookings, so a drop-out is caught
    // days ahead instead of at the final hour.
    reconfirmation: {
      status: {
        type: String,
        enum: ['NOT_REQUIRED', 'PENDING', 'CONFIRMED', 'EXPIRED'],
        default: 'NOT_REQUIRED',
      },
      requestedAt: { type: Date },
      deadlineAt: { type: Date },
      confirmedAt: { type: Date },
    },
    eligibleLabourCount: { type: Number, default: 0 },
    // Providers this booking was actually dispatched to in the latest broadcast cycle.
    // The "active broadcast" poll only shows the offer to these providers.
    broadcastedTo: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // Why each skill-matching provider did / did not receive this booking (written by the dispatcher)
    dispatchAudit: { type: mongoose.Schema.Types.Mixed },
    rejectedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    materialOptOutVendors: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    
    // Support for Bulk Bookings (Contractor)
    quantity: { type: Number, default: 1, min: 1 },
    acceptedLabourIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // Keep single acceptedLabourId for simple customer queries
    acceptedLabourId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    
    // Per-labourer assignments details for bulk
    assignments: [{
      labourId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourService' },
      serviceName: { type: String },         // snapshot of service name at booking time
      pricePerHour: { type: Number, default: 0 }, // snapshot of rate at booking time
      labourShare: { type: Number, default: 0 },   // calculated at acceptance time
      status: {
        type: String,
        enum: ['ACCEPTED', 'EN_ROUTE', 'STARTED', 'COMPLETED', 'REJECTED', 'CANCELLED'],
        default: 'ACCEPTED'
      },
      paymentStatus: {
        type: String,
        enum: ['PENDING', 'PAID'],
        default: 'PENDING'
      },
      startOtp: String,
      completionOtp: String,
      startWorkImage: String,
      endWorkImage: String,
      startedAt: Date,
      completedAt: Date,
      extraHours: { type: Number, default: 0 },
      extraAmount: { type: Number, default: 0 },
      cancellationReason: String,
      penaltyDeducted: { type: Number, default: 0 },
    }],
    
    // Contractor Specific Details
    contractorInfo: {
      companyName: String,
      gstNumber: String,
      projectName: String,
      siteContactNumber: String,
      services: [{
        serviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'LabourService' },
        quantity: Number,
        price: Number
      }]
    },
    
    // Cancellation & Bounce Penalty Meta
    cancelledBy: {
      type: String,
      enum: ['CUSTOMER', 'LABOUR', 'ADMIN', 'SYSTEM'],
    },
    cancelledAt: { type: Date },
    cancellationReason: { type: String, trim: true },
    penaltyDeducted: { type: Number, default: 0 },

    // Cancellation Penalty Billing & Policy Cycle Architecture
    cancellationBilling: {
      originalBookingAmount: { type: Number, default: 0 },
      previouslyPaidAmount: { type: Number, default: 0 },
      totalPenaltyCharged: { type: Number, default: 0 },
      totalPenaltyPaid: { type: Number, default: 0 },
      additionalAmountPayable: { type: Number, default: 0 },
      totalOutstandingAmount: { type: Number, default: 0 },
      penaltyLineItems: [
        {
          penaltyId: { type: String, trim: true },
          cycleNumber: { type: Number, default: 1 },
          cycleId: { type: String, trim: true },
          description: { type: String, default: 'Cancellation Penalty Fee' },
          amount: { type: Number, required: true },
          calculationType: { type: String, enum: ['FIXED', 'PERCENTAGE'] },
          configuredValue: { type: Number },
          paymentStatus: {
            type: String,
            enum: ['PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'],
            default: 'PENDING',
          },
          paymentReference: { type: String },
          razorpayOrderId: { type: String },
          razorpayPaymentId: { type: String },
          assessedAt: { type: Date, default: Date.now },
          paidAt: { type: Date },
        },
      ],
    },
    cancellationPolicyCycle: {
      currentCycleNumber: { type: Number, default: 1 },
      currentCycleId: { type: String },
      cycleStatus: { type: String, default: 'ACTIVE' },
      lastRestartedAt: { type: Date },
      restartExpiresAt: { type: Date },
      totalCyclesCount: { type: Number, default: 1 },
    },

    // Reschedule Tracking
    isRescheduled: { type: Boolean, default: false },
    rescheduledAt: { type: Date },
    rescheduledBy: {
      type: String,
      enum: ['CUSTOMER', 'ADMIN', 'CONTRACTOR'],
    },
    rescheduleReason: { type: String, trim: true },
    rescheduleCount: { type: Number, default: 0 },
    rescheduleHistory: [
      {
        rescheduledAt: { type: Date, default: Date.now },
        rescheduledBy: { type: String },
        oldScheduledAt: { type: Date },
        newScheduledAt: { type: Date },
        oldTimeSlot: { type: String },
        newTimeSlot: { type: String },
        reason: { type: String },
      },
    ],

    // Who marked the work complete and who confirmed the cash (CUSTOMER | PROVIDER | ADMIN)
    completedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      role: { type: String },
      at: { type: Date },
    },
    cashConfirmedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      role: { type: String },
      at: { type: Date },
    },
    // Set when an online payment was smaller than the bill at the time it was verified
    paymentShortfall: { type: Number, default: 0 },

    // Legacy fields (kept for backward compatibility or simple 1-to-1 bookings)
    startedAt: { type: Date },
    completedAt: { type: Date },
    startOtp: { type: String },
    completionOtp: { type: String },
    startWorkImage: { type: String },
    endWorkImage: { type: String },
  },
  { timestamps: true }
)

bookingSchema.index({ 'address.coordinates': '2dsphere' })

export const Booking = mongoose.model('Booking', bookingSchema)
