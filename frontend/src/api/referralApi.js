import { apiRequest } from './http.js'

export const referralApi = {
  validateCode: (code, portal) =>
    apiRequest(`/referrals/validate/${encodeURIComponent(code)}?portal=${portal}`, { skipAuth: true }),
  getMySummary: () => apiRequest('/referrals/me'),
  getMyReferrals: () => apiRequest('/referrals/me/list'),
  applyCode: (code) => apiRequest('/referrals/apply', { method: 'POST', body: { code } }),
}

export const adminReferralApi = {
  getSettings: () => apiRequest('/admin/referrals/settings'),
  updateSettings: (settings) => apiRequest('/admin/referrals/settings', { method: 'PUT', body: settings }),
  getStats: () => apiRequest('/admin/referrals/stats'),
  list: (params = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null))
    return apiRequest(`/admin/referrals?${query}`)
  },
  getOne: (id) => apiRequest(`/admin/referrals/${id}`),
  /** action: 'approve' | 'reject' | 'reverse' */
  decide: (id, action, reason) => apiRequest(`/admin/referrals/${id}/${action}`, { method: 'POST', body: { reason } }),
  setReferrerBlocked: (userId, blocked) =>
    apiRequest(`/admin/referrals/users/${userId}`, { method: 'PATCH', body: { blocked } }),
}
