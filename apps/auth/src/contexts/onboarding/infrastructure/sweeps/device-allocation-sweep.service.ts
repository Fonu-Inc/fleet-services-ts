import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { emailLayout, emailMeta, emailParagraph, MailerService } from '@shared/mailer';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { ApplicationDeviceAllocationLedger } from '@auth/onboarding/infrastructure/persistence/application-device-allocation.ledger';
import { OnboardingDeviceInventoryService } from '@auth/onboarding/application/services/onboarding-device-inventory.service';

const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 2 * 60 * 1000;
const BATCH_SIZE = 50;
export const DEVICE_ALLOCATION_SWEEP_LOCK_ID = 8_246_113_070_024;

type SweepSummary = { attempted: number; notified: number };
const EMPTY_SWEEP: SweepSummary = { attempted: 0, notified: 0 };

/** Notifies the oldest waitlisted applicants about stock. It never assigns or bills. */
@Injectable()
export class DeviceAllocationSweepService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceAllocationSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(ApplicationDeviceAllocationLedger)
    private readonly ledger: ApplicationDeviceAllocationLedger,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory: OnboardingDeviceInventoryService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const run = () => sweepSafely(this.logger, 'device_allocation', () => this.run());
    this.firstRun = setTimeout(run, FIRST_SWEEP_DELAY_MS);
    this.timer = setInterval(run, SWEEP_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  async run(): Promise<SweepSummary> {
    if (this.running) return EMPTY_SWEEP;
    this.running = true;

    try {
      return await this.exclusively(() => this.sweep());
    } finally {
      this.running = false;
    }
  }

  private async exclusively(task: () => Promise<SweepSummary>): Promise<SweepSummary> {
    if (this.config.persistence.backend !== 'mikro-orm') return task();

    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, DEVICE_ALLOCATION_SWEEP_LOCK_ID, task);
    return result.acquired ? result.value : EMPTY_SWEEP;
  }

  private async sweep(): Promise<SweepSummary> {
    const summary = { ...EMPTY_SWEEP };
    const stock = await this.inventory.availability();
    if (!stock.tracked || stock.availableQuantity < 1) return summary;

    let remaining = stock.availableQuantity;
    for (const row of await this.ledger.listOwed(BATCH_SIZE)) {
      if (remaining < 1) break;
      const application = await this.applications.findById(row.applicationId);
      if (!application || application.status !== 'approved' || application.tenantId !== row.tenantId) {
        await this.ledger.record(row.applicationId, row.tenantId, 0, 0);
        continue;
      }

      const quantity = Math.min(row.owed, remaining);
      remaining -= quantity;
      if (quantity <= row.notifiedQuantity) continue;
      summary.attempted += 1;
      try {
        await this.mailer.send({
          to: (application.billingEmailVerifiedAt && application.billingEmail) || application.businessEmail,
          subject: 'Devices are back in stock for your TruckMoov application',
          kind: 'device_stock_available',
          template: STOCK_AVAILABLE_TEMPLATE,
          variables: { quantity: String(quantity), reference: application.reference },
        });
        await this.ledger.markStockNotified(row.applicationId, quantity);
        summary.notified += 1;
      } catch (error) {
        this.logger.warn(`device_stock_notice_failed:${row.applicationId}:${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
    return summary;
  }
}

export const STOCK_AVAILABLE_TEMPLATE = emailLayout({
  title: 'Devices are back in stock',
  preheader: 'Up to {{quantity}} of the devices you are waiting for are now in stock.',
  body: [
    emailParagraph('Up to {{quantity}} of the devices you are waiting for are now in stock.'),
    emailParagraph('No devices have been reserved, assigned, or charged. Contact TruckMoov support to check availability and arrange payment before assignment.'),
    emailMeta('Application reference: {{reference}}'),
  ].join('\n'),
});
