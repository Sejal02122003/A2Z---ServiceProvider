import { configureStore } from '@reduxjs/toolkit'
import { authReducer } from './slices/authSlice.js'
import { activeBookingReducer } from './slices/activeBookingSlice.js'
import { baseApi } from './api/baseApi.js'
import './api/workforceApi.js'

export const store = configureStore({
  reducer: {
    auth: authReducer,
    activeBooking: activeBookingReducer,
    [baseApi.reducerPath]: baseApi.reducer,
  },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
})

// Safety net: whenever the session ends by ANY route (manual logout, expired JWT -> 401,
// failed /auth/me), detach this device's push token so a logged-out device stops getting
// booking pushes/sound. Forced logouts call clearSession() directly and never went through
// useAuth().logout(), which left the token on the account.
let hadToken = Boolean(store.getState().auth.token)
store.subscribe(() => {
  const hasToken = Boolean(store.getState().auth.token)
  if (hadToken && !hasToken) {
    import('../services/pushNotificationService.js')
      .then((m) => m.unregisterFCMToken())
      .catch(() => {})
  }
  hadToken = hasToken
})

