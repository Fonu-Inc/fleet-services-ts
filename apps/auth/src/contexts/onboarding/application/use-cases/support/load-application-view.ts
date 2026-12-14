import type {
  OnboardingApplicationRepository,
  StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { toApplicationView } from '@auth/onboarding/domain/onboarding-application.support';

/** The application as the applicant sees it; every screen reads this one shape so none drifts. */
export async function loadApplicationView(
  applications: OnboardingApplicationRepository,
  application: StoredOnboardingApplication,
) {
  const [documents, vehicles, deviceRequests] = await Promise.all([
    applications.findDocumentsByApplicationId(application.id),
    applications.findVehiclesByApplicationId(application.id),
    applications.findDeviceRequestsByApplicationId(application.id),
  ]);

  return toApplicationView(application, documents, vehicles, deviceRequests);
}
