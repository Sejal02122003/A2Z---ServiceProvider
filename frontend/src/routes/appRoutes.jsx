import { Navigate, Route, useLocation } from 'react-router-dom'
import { RoleRoute } from '../components/auth/RoleRoute.jsx'
import { AppHomePage } from '../pages/app/AppHomePage.jsx'
import { AppBookingsPage } from '../pages/app/AppBookingsPage.jsx'
import { AppJobsPage } from '../pages/app/AppJobsPage.jsx'
import { AppSupportPage } from '../pages/app/AppSupportPage.jsx'
import { AppProfilePage } from '../pages/app/AppProfilePage.jsx'
import { AppEarningsPage } from '../pages/app/AppEarningsPage.jsx'

import { AppKycPage } from '../pages/app/AppKycPage.jsx'
import { LabourNotificationsPage } from '../pages/app/labour/LabourNotificationsPage.jsx'
import { IndividualBookingFlowPage } from '../pages/app/booking/IndividualBookingFlowPage.jsx'
import { MultiServiceCartPage } from '../pages/app/booking/MultiServiceCartPage.jsx'

import { AppIndividualSearchPage } from '../pages/app/AppIndividualSearchPage.jsx'
import { ServiceCatalog } from '../pages/app/ServiceCatalog.jsx'
import { Checkout } from '../pages/app/Checkout.jsx'
import { JobTracking } from '../pages/app/JobTracking.jsx'
import { MyBookings } from '../pages/app/MyBookings.jsx'
import { ActiveJob } from '../pages/app/ActiveJob.jsx'
import { LaborWallet } from '../pages/app/LaborWallet.jsx'
import UserWalletPage from '../pages/app/UserWalletPage.jsx'
import { useAuth } from '../hooks/useAuth.js'
import { AppSubCategoryServicePage } from '../pages/app/AppSubCategoryServicePage.jsx'
import { AppSubscriptionPage } from '../pages/app/AppSubscriptionPage.jsx'
import { AppPrivacyPolicyPage } from '../pages/app/AppPrivacyPolicyPage.jsx'
import { AppTermsConditionsPage } from '../pages/app/AppTermsConditionsPage.jsx'
import { AppFAQsPage } from '../pages/app/AppFAQsPage.jsx'
import { AppCancellationPolicyPage } from '../pages/app/AppCancellationPolicyPage.jsx'
import { AppRefundPolicyPage } from '../pages/app/AppRefundPolicyPage.jsx'
import { AppBillingPage } from '../pages/app/AppBillingPage.jsx'
import { VendorMaterialsPage } from '../pages/app/VendorMaterialsPage.jsx'
import { VendorTrialStatusPage } from '../pages/app/VendorTrialStatusPage.jsx'
import VendorRewardsPage from '../pages/app/VendorRewardsPage.jsx'
import LabourPenaltiesPage from '../pages/app/labour/LabourPenaltiesPage.jsx'
import { CustomerNotificationsPage } from '../pages/app/CustomerNotificationsPage.jsx'
import { ServicePackagesPage } from '../pages/app/ServicePackagesPage.jsx'
import { PackageDetailsPage } from '../pages/app/PackageDetailsPage.jsx'
import { PartnerOnboardingPage } from '../pages/app/PartnerOnboardingPage.jsx'
import { USER_ROLES } from '../constants/userRoles.js'
import ReferAndEarnPage from '../pages/app/ReferAndEarnPage.jsx'


function AppRoleWalletWrapper() {
  const location = useLocation()
  if (location.pathname.startsWith('/serviceprovider')) {
    return <LaborWallet />
  }
  return <UserWalletPage />
}

function AppRoleNotificationsWrapper() {
  const location = useLocation()
  if (location.pathname.startsWith('/serviceprovider')) {
    return <LabourNotificationsPage />
  }
  return <CustomerNotificationsPage />
}



export const appShellChildRoutes = (
  <>
    <Route index element={<AppHomePage />} />
    <Route path="discover/labours" element={<Navigate to="" replace />} />
    <Route
      path="booking/flow"
      
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]} allowGuest>
          <IndividualBookingFlowPage />
        </RoleRoute>
      }
    />
    <Route
      path="cart"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]} allowGuest>
          <MultiServiceCartPage />
        </RoleRoute>
      }
    />
    <Route
      path="booking/cart"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]} allowGuest>
          <MultiServiceCartPage />
        </RoleRoute>
      }
    />
    <Route
      path="bookings"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <AppBookingsPage />
        </RoleRoute>
      }
    />
    <Route
      path="search"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <AppIndividualSearchPage />
        </RoleRoute>
      }
    />
    {/* New: Service Catalog */}
    <Route
      path="services"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <ServiceCatalog />
        </RoleRoute>
      }
    />
    {/* Service Packages */}
    <Route
      path="packages"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <ServicePackagesPage />
        </RoleRoute>
      }
    />
    <Route
      path="packages/:idOrSlug"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <PackageDetailsPage />
        </RoleRoute>
      }
    />
    {/* New: Sub Category Service Page */}
    <Route
      path="sub-category/:id"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <AppSubCategoryServicePage />
        </RoleRoute>
      }
    />
    {/* New: Checkout */}
    <Route
      path="checkout"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]} allowGuest>
          <Checkout />
        </RoleRoute>
      }
    />
    {/* New: Job Tracking */}
    <Route
      path="tracking/:bookingId"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]}>
          <JobTracking />
        </RoleRoute>
      }
    />
    <Route
      path="billing"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]}>
          <AppBillingPage />
        </RoleRoute>
      }
    />
    <Route
      path="subscriptions"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR]}>
          <AppSubscriptionPage />
        </RoleRoute>
      }
    />
    <Route
      path="subscription"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR]}>
          <AppSubscriptionPage />
        </RoleRoute>
      }
    />
    <Route
      path="trial"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <VendorTrialStatusPage />
        </RoleRoute>
      }
    />
    <Route
      path="trial-status"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <VendorTrialStatusPage />
        </RoleRoute>
      }
    />

    {/* New: My Bookings (API-backed) */}
    <Route
      path="my-bookings"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <MyBookings />
        </RoleRoute>
      }
    />
    {/* New: Active Job (Labour) */}
    <Route
      path="active-job/:bookingId"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR]}>
          <ActiveJob />
        </RoleRoute>
      }
    />
    {/* Role-aware Wallet Route */}
    <Route
      path="wallet"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <AppRoleWalletWrapper />
        </RoleRoute>
      }
    />
    <Route
      path="labor-wallet"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <AppRoleWalletWrapper />
        </RoleRoute>
      }
    />
    <Route
      path="labour-wallet"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <AppRoleWalletWrapper />
        </RoleRoute>
      }
    />

    <Route
      path="jobs"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR]}>
          <AppJobsPage />
        </RoleRoute>
      }
    />
    <Route
      path="materials"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR, USER_ROLES.ADMIN]}>
          <VendorMaterialsPage />
        </RoleRoute>
      }
    />

    <Route path="privacy-policy" element={<AppPrivacyPolicyPage />} />
    <Route path="terms-conditions" element={<AppTermsConditionsPage />} />
    <Route path="faqs" element={<AppFAQsPage />} />
    <Route path="cancellation-policy" element={<AppCancellationPolicyPage />} />
    <Route path="refund-policy" element={<AppRefundPolicyPage />} />
    <Route path="support" element={<AppSupportPage />} />
    <Route path="profile" element={<AppProfilePage />} />
    <Route
      path="earnings"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR]}>
          <AppEarningsPage />
        </RoleRoute>
      }
    />
    <Route
      path="rewards"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <VendorRewardsPage />
        </RoleRoute>
      }
    />
    <Route
      path="refer"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <ReferAndEarnPage />
        </RoleRoute>
      }
    />
    <Route
      path="penalties"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <LabourPenaltiesPage />
        </RoleRoute>
      }
    />
    <Route
      path="labour/penalties"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <LabourPenaltiesPage />
        </RoleRoute>
      }
    />
    <Route
      path="kyc"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <AppKycPage />
        </RoleRoute>
      }
    />
    <Route
      path="notifications"
      element={
        <RoleRoute allow={[USER_ROLES.CUSTOMER, USER_ROLES.CONTRACTOR, USER_ROLES.LABOUR]}>
          <AppRoleNotificationsWrapper />
        </RoleRoute>
      }
    />
    <Route
      path="partner-onboarding"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <PartnerOnboardingPage />
        </RoleRoute>
      }
    />
    <Route
      path="onboarding"
      element={
        <RoleRoute allow={[USER_ROLES.LABOUR, USER_ROLES.CONTRACTOR]}>
          <PartnerOnboardingPage />
        </RoleRoute>
      }
    />
  </>
)

