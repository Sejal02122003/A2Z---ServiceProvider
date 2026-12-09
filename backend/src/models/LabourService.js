import mongoose from 'mongoose'

const labourServiceSchema = new mongoose.Schema(
  {
    subcategoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LabourSubcategory',
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    basePrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    estimatedDurationMins: {
      type: Number,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    /** Providers offering this service must book a practical trial slot during registration. */
    requiresTrial: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
      index: true,
    },
    iconUrl: {
      type: String,
      trim: true,
    },
    chargeType: {
      type: String,
      enum: ['PER_HOUR', 'UNIT_WISE', 'NONE'],
      default: 'PER_HOUR',
    },
    unitName: {
      type: String,
      trim: true,
      default: '',
    },
    pricePerUnit: {
      type: Number,
      default: 0,
      min: 0,
    },
    hourlyPrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    minHours: {
      type: Number,
      default: 1,
      min: 0.5, // supports 30-min bookings
    },
    maxHours: {
      type: Number,
      default: 24,
      min: 1,
    },
    discountType: {
      type: String,
      enum: ['FIXED', 'PERCENTAGE'],
      default: 'PERCENTAGE',
    },
    discountValue: {
      type: Number,
      default: 0,
      min: 0,
    },
    offerBadge: {
      type: String,
      trim: true,
      default: '',
    },
    offerDescription: {
      type: String,
      trim: true,
      default: '',
    },
    isAllZones: {
      type: Boolean,
      default: true,
    },
    zones: [
      {
        zone: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Zone',
        },
        price: {
          type: Number,
          default: 0,
        }
      }
    ],
    subServices: [
      {
        name: {
          type: String,
          required: true,
          trim: true,
        },
        description: {
          type: String,
          trim: true,
          default: '',
        },
        price: {
          type: Number,
          required: true,
          default: 0,
          min: 0,
        },
        originalPrice: {
          type: Number,
          default: 0,
          min: 0,
        },
        estimatedDurationMins: {
          type: Number,
          default: null,
        },
        iconUrl: {
          type: String,
          trim: true,
          default: '',
        },
        isActive: {
          type: Boolean,
          default: true,
        },
        sortOrder: {
          type: Number,
          default: 0,
        },
      },
    ],
    inclusions: [
      {
        type: String,
        trim: true,
      },
    ],
    exclusions: [
      {
        type: String,
        trim: true,
      },
    ],
  },
  { timestamps: true }
)

// Ensure service names are unique within a subcategory
labourServiceSchema.index({ subcategoryId: 1, name: 1 }, { unique: true })
labourServiceSchema.index({ subcategoryId: 1, sortOrder: 1, name: 1 })

export const LabourService = mongoose.model('LabourService', labourServiceSchema)
