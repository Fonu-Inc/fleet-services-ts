import type {
  OnboardingApplicationRepository,
  StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';

/** Bumps `updatedAt`, which the draft lifetime runs from, when only a child table was written. */
export async function touchApplication(
  applications: OnboardingApplicationRepository,
  application: StoredOnboardingApplication,
): Promise<void> {
  await applications.touch(application.id, new Date());
}
