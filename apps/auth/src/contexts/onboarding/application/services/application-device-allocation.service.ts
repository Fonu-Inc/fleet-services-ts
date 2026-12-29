import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { ManageInstallationOrdersUseCases } from '@auth/installation';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { requestedDeviceCount } from '@auth/onboarding/domain/onboarding-application.support';
import { ActivityLogService } from '../../../../activity-log.service';
import { FleetFactsService } from '../../../../fleet-facts.service';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';
import { OnboardingDeviceInventoryService } from './onboarding-device-inventory.service';
import { ApplicationDeviceAllocationLedger } from '../../infrastructure/persistence/application-device-allocation.ledger';
import { owedDevices, shouldRaiseShortfallAlert } from './application-device-allocation.logic';
import { SignupDeviceOrders } from '../../../device-orders/application/signup-device-orders';

const SYSTEM_ACTOR_ID = 'system';

export { owedDevices };

export type DeviceAllocationSummary = { requested: number; allocated: number; owed: number };

/**
 * Gives an approved tenant the devices its application asked for, out of the
 * platform's own stock. Never throws: an approval stands whatever happens here.
 */
@Injectable()
export class ApplicationDeviceAllocationService {
  private readonly logger = new Logger(ApplicationDeviceAllocationService.name);

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory: OnboardingDeviceInventoryService,
    @Inject(ActivityLogService) private readonly activityLog: ActivityLogService,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
    @Inject(ManageInstallationOrdersUseCases)
    private readonly installations: ManageInstallationOrdersUseCases,
    @Inject(ApplicationDeviceAllocationLedger)
    private readonly ledger: ApplicationDeviceAllocationLedger,
    @Optional() @Inject(SignupDeviceOrders) private readonly payFirst?: SignupDeviceOrders,
  ) {}

  async summary(application: StoredOnboardingApplication): Promise<DeviceAllocationSummary> {
    const requests = await this.applications.findDeviceRequestsByApplicationId(application.id);
    const requested = requestedDeviceCount(requests);
    const allocated = application.tenantId ? await this.inventory.heldBy(application.tenantId) : 0;
    return { requested, allocated, owed: owedDevices(requested, allocated) };
  }

  /** Devices still owed afterwards, or null when nothing could be attempted. */
  async allocate(application: StoredOnboardingApplication, target: number): Promise<number | null> {
    return orFallback(() => this.run(application, target), null, (error) =>
      this.logger.warn(`device_allocation_failed:${application.id}:${errorMessage(error)}`),
    );
  }

  private async run(application: StoredOnboardingApplication, target: number): Promise<number | null> {
    const tenantId = application.tenantId;
    if (!tenantId) return null;
    // Pay first: nothing moves to a customer before payment, so approval takes no stock.
    if (this.payFirst?.enabled) {
      this.logger.log(`device_allocation_skipped_pay_first:${application.id}`);
      return null;
    }
    const requests = await this.applications.findDeviceRequestsByApplicationId(application.id);
    const requested = requestedDeviceCount(requests);
    if (requested < 1) return null;

    const allocationTarget = Math.min(target, requested);
    const result = allocationTarget > 0
      ? await this.fleet.allocateDevicesFromStock(
          tenantId,
          allocationTarget,
          `Initial allocation for application ${application.reference}`,
        )
      : null;

    const deviceIds = result?.ok ? result.deviceIds : [];
    if (result && !result.ok) {
      this.logger.warn(`device_allocation_refused:${application.id}:${result.status}:${result.message}`);
    }
    // Count healthy units actually held, including any Fleet moved before a timeout.
    const supplied = await this.inventory.checkoutQuantity(tenantId, allocationTarget);
    const shortfall = owedDevices(requested, supplied);

    void this.recordAssigned(application, tenantId, deviceIds, requested, shortfall);

    if (deviceIds.length > 0) {
      await this.attempt('auto_bind_units', () => this.installations.autoBindUnits(tenantId, null, deviceIds));
    }

    await this.attempt('ledger', () => this.ledger.record(application.id, tenantId, requested, shortfall, supplied));

    if (shortfall > 0) {
      await this.attempt('shortfall_alert', async () => {
        const alerted = await this.ledger.alertedOwed(application.id).catch(() => null);
        if (!shouldRaiseShortfallAlert(alerted, shortfall)) return;
        await this.raiseShortfall(application, requested, shortfall);
        await this.ledger.markAlerted(application.id, shortfall);
      });
    }
    return shortfall;
  }

  /** Off the caller's path: one chain-locked append per device would hold an approval for seconds. */
  private async recordAssigned(
    application: StoredOnboardingApplication,
    tenantId: string,
    deviceIds: string[],
    requested: number,
    shortfall: number,
  ): Promise<void> {
    // Sequential: every write takes the same chain advisory lock, so parallel calls only hold extra connections.
    for (const deviceId of deviceIds) {
      await this.attempt(`audit:${deviceId}`, () =>
        this.activityLog.record({
          tenantId: SYSTEM_TENANT_ID,
          actorId: SYSTEM_ACTOR_ID,
          service: 'auth',
          action: 'system.device.assigned',
          entityType: 'device',
          entityId: deviceId,
          summary: 'Device automatically allocated to tenant on application approval',
          metadata: {
            tenantId,
            applicationId: application.id,
            reference: application.reference,
            deviceIds,
            requested,
            shortfall,
            automatic: true,
          },
        }),
      );
    }
  }

  private async attempt(step: string, action: () => Promise<unknown>): Promise<void> {
    await orFallback(action, undefined, (error) =>
      this.logger.warn(`device_allocation_${step}_failed:${errorMessage(error)}`),
    );
  }

  private raiseShortfall(
    application: StoredOnboardingApplication,
    requested: number,
    shortfall: number,
  ): Promise<void> {
    return this.alerts.raise({
      alertType: 'installation_issues',
      severity: 'high',
      subject: `Device stock short for ${application.organizationName}`,
      body: `Application ${application.reference} asked for ${requested} devices and ${shortfall} are still owed after automatic allocation from platform stock. Arrange separate payment for the remaining devices before assigning them.`,
      context: { applicationId: application.id, reference: application.reference, tenantId: application.tenantId, requested, shortfall },
    });
  }
}
