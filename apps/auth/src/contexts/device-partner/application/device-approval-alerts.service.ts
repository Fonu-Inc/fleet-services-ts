import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { PlatformAlertPublisher, type RaisedAlert } from '../../../platform-alert.publisher';
import { DevicePartnerRepository, type ModelAwaitingAlert } from '../infrastructure/device-partner.repository';

export const DEVICE_APPROVAL_ALERT_LOCK_ID = 8_246_113_070_051;
const TICK_MS = 60 * 1000;
/** After an alert, later requests wait this long and then go out together, so a burst is one or two emails. */
export const DEVICE_APPROVAL_ALERT_HOLD_MINUTES = 15;
const LISTED = 20;

/** One alert for every model waiting that admins have not been told about yet. */
export function deviceApprovalAlert(models: ModelAwaitingAlert[]): RaisedAlert {
  const n = models.length;
  const lines = models.slice(0, LISTED).map((m) => `- ${m.companyName}: ${m.manufacturer} ${m.model}${m.newVersion ? ` (new version v${m.newVersion})` : ""}`);
  if (n > LISTED) lines.push(`- and ${n - LISTED} more`);
  return {
    alertType: 'device_approvals',
    severity: 'medium',
    subject: n === 1 ? 'A device model is waiting for approval' : `${n} device models are waiting for approval`,
    body: `${n === 1 ? 'A device partner submitted a device model' : 'Device partners submitted device models'} for approval:\n${lines.join('\n')}\n\nReview them in Devices → Device Approval.`,
    context: { count: n, path: '/devices?tab=model-approval', modelIds: models.slice(0, LISTED).map((m) => m.id) },
  };
}

/** Tells platform staff, through the platform alert settings, that device models are waiting for approval. */
@Injectable()
export class DeviceApprovalAlertsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceApprovalAlertsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    this.timer = setInterval(() => void sweepSafely(this.logger, 'device_approval_alerts', () => this.run()), TICK_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<number> {
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, DEVICE_APPROVAL_ALERT_LOCK_ID, async () => {
      const models = await this.repo.claimModelsForApprovalAlert(DEVICE_APPROVAL_ALERT_HOLD_MINUTES);
      if (models.length) await this.alerts.raise(deviceApprovalAlert(models));
      return models.length;
    });
    return result.acquired ? result.value : 0;
  }
}
