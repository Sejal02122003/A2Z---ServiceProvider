function loadRazorpay() {
  return new Promise((resolve) => {
    if (window.Razorpay) { resolve(true); return }
    const script = document.createElement('script')
    script.src = 'https://checkout.razorpay.com/v1/checkout.js'
    script.onload = () => resolve(true)
    script.onerror = () => resolve(false)
    document.body.appendChild(script)
  })
}

/**
 * Opens Razorpay checkout for a server-created order.
 * Resolves with the proof the server must verify, or null if the user closed checkout.
 */
export async function payWithRazorpay({ order, keyId, description, user }) {
  if (!order) throw new Error('Could not create payment order')
  if (!(await loadRazorpay())) {
    throw new Error('Payment gateway failed to load. Please check your internet connection.')
  }

  return new Promise((resolve, reject) => {
    let failure = ''
    const rzp = new window.Razorpay({
      key: keyId || import.meta.env.VITE_RAZORPAY_KEY_ID,
      amount: order.amount,
      currency: order.currency || 'INR',
      order_id: order.id,
      name: 'A2Z Service Provider',
      description,
      prefill: {
        name: user?.fullName || '',
        email: user?.email || '',
        contact: user?.phone ? String(user.phone).replace(/\D/g, '').slice(-10) : '',
      },
      handler: (response) =>
        resolve({
          razorpayOrderId: response.razorpay_order_id,
          razorpayPaymentId: response.razorpay_payment_id,
          razorpaySignature: response.razorpay_signature,
        }),
      // A failed attempt can be retried inside checkout, so report it only once checkout closes
      modal: {
        backdropclose: false,
        escape: false,
        handleback: true,
        confirm_close: true,
        ondismiss: () => (failure ? reject(new Error(failure)) : resolve(null)),
      },
      send_sms_hash: true,
      theme: { color: '#015F6C' },
    })
    rzp.on('payment.failed', (r) => { failure = r.error?.description || 'Payment failed. Please try again.' })
    rzp.open()
  })
}
