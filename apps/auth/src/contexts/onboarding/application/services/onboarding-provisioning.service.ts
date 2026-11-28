import { Inject, Injectable } from '@nestjs/common';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { requestedDeviceCount } from '@auth/onboarding/domain/onboarding-application.support';
import { assertStageAdvance } from '@auth/onboarding/domain/onboarding-stage';
import { ApplicationPaymentNoticeService } from './application-payment-notice.service';
import { OnboardingDeviceInventoryService } from './onboarding-device-inventory.service';

@Injectable()
export class OnboardingProvisioningService {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory: OnboardingDeviceInventoryService,
    @Inject(ApplicationPaymentNoticeService)
    private readonly notices: ApplicationPaymentNoticeService,
  ) {}

  async stockCovers(application: StoredOnboardingApplication): Promise<boolean> {
    const requests = await this.applications.findDeviceRequestsByApplicationId(
      application.id,
    );
    const stock = await this.inventory.availability();
    if (!stock.tracked) return true;
    // New stock does not unlock or allocate unpaid waitlisted devices. Only
    // devices already allocated as part of initial onboarding can open checkout.
    return (await this.inventory.checkoutQuantity(application.tenantId, requestedDeviceCount(requests), application.id)) > 0;
  }

  /** Null when another caller already released the application, so the notice goes out once. */
  async openPayment(
    application: StoredOnboardingApplication,
    now: Date = new Date(),
  ): Promise<StoredOnboardingApplication | null> {
    const current = await this.applications.findById(application.id);
    if (!current || current.status !== 'approved' || current.stage !== 'provisioning') return null;
    if (!(await this.stockCovers(current))) return null;
    assertStageAdvance(current.stage, 'payment');
    const advanced = { ...current, stage: 'payment' as const, updatedAt: now };
    await this.applications.save(advanced);
    await this.notices.paymentOpened(advanced, now);
    return advanced;
  }
}
