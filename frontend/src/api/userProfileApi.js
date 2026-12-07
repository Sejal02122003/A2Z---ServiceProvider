import { apiRequest } from './http.js'

/** PATCH /users/me — fullName, profileImageUrl, etc. */
export function patchCurrentUser(body) {
  return apiRequest('/users/me', { method: 'PATCH', body })
}

/** POST /users/me/app-guide-seen — provider finished/skipped the first-time app guide */
export function markAppGuideSeen() {
  return apiRequest('/users/me/app-guide-seen', { method: 'POST' })
}

/** DELETE /users/me — delete account */
export function deleteCurrentUser() {
  return apiRequest('/users/me', { method: 'DELETE' })
}
