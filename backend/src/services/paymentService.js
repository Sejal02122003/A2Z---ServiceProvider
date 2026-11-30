import Razorpay from 'razorpay'
import crypto from 'crypto'

let razorpayInstance = null

// Mock orders pass verification without any money moving, so they exist only outside production
const mockPaymentsAllowed = () => process.env.NODE_ENV !== 'production'

const gatewayUnavailable = () => {
  const err = new Error('Online payment is temporarily unavailable. Please try again or pay by cash.')
  err.statusCode = 503
  err.code = 'PAYMENT_GATEWAY_UNAVAILABLE'
  return err
}

const getRazorpayInstance = () => {
  if (!razorpayInstance) {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      console.warn('Razorpay keys not found in environment. Using mock mode.')
      return null
    }
    razorpayInstance = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    })
  }
  return razorpayInstance
}

export const createOrder = async (amount, currency = 'INR', receipt = 'receipt#1') => {
  const instance = getRazorpayInstance()
  const amountPaise = Math.max(100, Math.round(Number(amount) * 100))
  
  if (!instance) {
    if (!mockPaymentsAllowed()) throw gatewayUnavailable()
    // Mock successful order creation for development if keys are missing
    return {
      id: `order_mock_${Date.now()}`,
      amount: amountPaise,
      currency,
      receipt,
      status: 'created',
      mock: true
    }
  }

  const options = {
    amount: amountPaise, // amount in the smallest currency unit
    currency,
    receipt,
  }

  try {
    return await instance.orders.create(options)
  } catch (err) {
    if (!mockPaymentsAllowed()) {
      console.error('[Razorpay API Error]:', err?.error?.description || err?.message || err)
      throw gatewayUnavailable()
    }
    console.warn('[Razorpay API Error, falling back to mock order]:', err?.message || err)
    return {
      id: `order_mock_${Date.now()}`,
      amount: amountPaise,
      currency,
      receipt,
      status: 'created',
      mock: true
    }
  }
}

export const verifyPaymentSignature = (orderId, paymentId, signature) => {
  if (orderId && String(orderId).startsWith('order_mock_')) return mockPaymentsAllowed()
  const secret = process.env.RAZORPAY_KEY_SECRET
  if (!secret) return mockPaymentsAllowed()

  try {
    const shasum = crypto.createHmac('sha256', secret)
    shasum.update(`${orderId}|${paymentId}`)
    const digest = shasum.digest('hex')

    return digest === signature
  } catch {
    return false
  }
}
