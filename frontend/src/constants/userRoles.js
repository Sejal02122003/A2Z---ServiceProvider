/** Keep in sync with backend `src/constants/roles.js` */
export const USER_ROLES = {
  CUSTOMER: 'customer',
  LABOUR: 'labour',
  ADMIN: 'admin',
  SUB_ADMIN: 'sub_admin',
}

/** Same as backend `ROLE_LIST` */
export const ROLE_LIST = Object.values(USER_ROLES)

export const REGISTERABLE_ROLES = [
  USER_ROLES.CUSTOMER,
  USER_ROLES.LABOUR,
]

/** Mobile-first app roles */
export const APP_ROLES = [
  USER_ROLES.CUSTOMER,
  USER_ROLES.LABOUR,
]

export const ROLE_LABELS = {
  [USER_ROLES.CUSTOMER]: 'Customer',
  [USER_ROLES.LABOUR]: 'Service Provider',
  [USER_ROLES.ADMIN]: 'Administrator',
  [USER_ROLES.SUB_ADMIN]: 'Sub-Admin',
}

export const KYC_STATUS = {
  PENDING: 'pending',
  VERIFIED: 'verified',
  FAILED: 'failed',
}


/** Display text for a raw role value from the API (the stored value stays 'labour') */
export function formatRoleText(role) {
  return String(role).toLowerCase() === USER_ROLES.LABOUR ? ROLE_LABELS[USER_ROLES.LABOUR] : role
}
