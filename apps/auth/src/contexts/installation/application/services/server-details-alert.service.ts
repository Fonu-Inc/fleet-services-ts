import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage } from '@shared/errors';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog } from '@auth/installation/domain/ports/device-command-log.port';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';

/** Tells staff once per job that an installer cannot send the server setup because the ingest host is not set. */
@Injectable()
export class ServerDetailsAlert {
  private readonly logger = new Logger(ServerDetailsAlert.name);
  private readonly raised = new Set<string>();

  constructor(
    @Optional() @Inject(PlatformAlertPublisher) private readonly alerts?: PlatformAlertPublisher,
    @Optional() @Inject(DEVICE_COMMAND_LOG) private readonly log?: DeviceCommandLog,
  ) {}

  async raise(order: StoredInstallationOrder, now: Date = new Date()): Promise<boolean> {
    if (!this.alerts || this.raised.has(order.id)) return false;
    this.raised.add(order.id);
    try {
      if (this.log?.claimNotice && !(await this.log.claimNotice(`job:${order.id}`, order.id, 'server_details_alert', now))) return false;
      await this.alerts.raise({
        alertType: 'installation_issues',
        severity: 'high',
        subject: `${order.orderNumber}: TELEMETRY_INGEST_HOST is not set`,
        body: 'TELEMETRY_INGEST_HOST is not set, so installers cannot send the server setup command. Set it and restart the auth service.',
        context: { orderId: order.id, orderNumber: order.orderNumber },
      });
      await this.log?.settleNotice?.(`job:${order.id}`, 'server_details_alert', { sent: true }, now);
      return true;
    } catch (error) {
      this.raised.delete(order.id);
      this.logger.warn(`server_details_alert_failed:${order.orderNumber}:${errorMessage(error)}`);
      return false;
    }
  }
}
