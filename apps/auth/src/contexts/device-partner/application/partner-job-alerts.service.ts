import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { errorMessage } from '@shared/errors';
import { INSTALLER_POOL, type InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import type { PartnerJobAlert, PartnerJobAlertKind, PartnerJobAlerts } from '@auth/installation/domain/ports/partner-job-alerts.port';
import type { PartnerNotificationPreference } from '../domain/device-partner';
import { TenantNotificationPublisher } from '../../../tenant-notification.publisher';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { preferencesOf } from './partner-account.use-cases';

const PREFERENCE: Record<PartnerJobAlertKind, PartnerNotificationPreference> = {
  declined: 'offerResponses',
  no_installer: 'requiresAttention',
  problem: 'installationIssues',
};

const NOTIFICATION_TYPE: Record<PartnerJobAlertKind, string> = {
  declined: 'partner_offer_declined',
  no_installer: 'partner_job_no_installer',
  problem: 'partner_job_issue',
};

/** Phone alerts for the partner, on the installer push path, only for the topics the partner left on. */
@Injectable()
export class PartnerJobAlertsService implements PartnerJobAlerts {
  private readonly logger = new Logger(PartnerJobAlertsService.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(INSTALLER_POOL) private readonly pool: InstallerPool,
    @Inject(TenantNotificationPublisher) private readonly publisher: TenantNotificationPublisher,
  ) {}

  async send(alert: PartnerJobAlert): Promise<void> {
    const dedupeKey = `${alert.kind}:${alert.orderId}:${alert.stamp}`;
    try {
      const partnerId = await this.pool.partnerOfOrder(alert.orderId);
      const partner = partnerId ? await this.repo.partner('id', partnerId) : null;
      if (!partner?.userId || !preferencesOf(partner.profile.notificationPreferences)[PREFERENCE[alert.kind]]) return;
      const eventId = createHash('sha256').update(`partner_push:${dedupeKey}`).digest('hex');
      const content = JSON.stringify({
        title: alert.title, body: alert.body, kind: 'job', id: alert.orderId, collapseKey: dedupeKey, category: 'job', deliveryId: eventId,
      });
      await this.publisher.publish(
        { tenantId: SYSTEM_TENANT_ID, recipient: partner.userId, channel: 'push', notificationType: NOTIFICATION_TYPE[alert.kind], content },
        eventId,
      );
    } catch (error) {
      this.logger.warn(`partner_push_failed:${dedupeKey}:${errorMessage(error)}`);
    }
  }
}
