import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, signNotification, type EventBus } from '@shared/eventbus';
import { errorMessage, orFallback } from '@shared/errors';
import { MailerService, SUPPORT_EMAIL, SUPPORT_EMAIL_PLACEHOLDER } from '@shared/mailer';

export type TenantNotification = {
  tenantId: string;
  /** An address or number; for push the user id. */
  recipient: string;
  channel: 'email' | 'sms' | 'whatsapp' | 'push';
  /** For push, the message as JSON: title, body, kind, id, collapseKey, category, deliveryId. */
  content: string;
  notificationType: string;
  /** "html" when content is a subject line, a blank line, then an HTML body. */
  contentType?: 'html';
  /** WhatsApp only: sent as an image with content as its caption. */
  imageUrl?: string;
};

/**
 * Tells one person something about their own organisation.
 *
 * Distinct from a platform alert: the recipient is known here, because it is
 * the person the thing happened to. Platform alerts have no recipient at the
 * point they are raised — the settings decide.
 */
@Injectable()
export class TenantNotificationPublisher {
  private readonly logger = new Logger(TenantNotificationPublisher.name);

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(MailerService) private readonly mailer?: MailerService,
  ) {}

  async notify(notification: TenantNotification): Promise<void> {
    await orFallback(() => this.publish(notification), undefined, (error) => {
      this.logger.warn(
        `tenant_notification_failed:${notification.tenantId}:${errorMessage(error)}`,
      );
    });
  }

  /** Surfaces broker errors to callers that persist and retry the dispatch. */
  async publish(notification: TenantNotification, eventId?: string): Promise<void> {
    const secret = this.config.eventSigningSecret;
    if (!secret) throw new Error('EVENT_SIGNING_SECRET is not set');
    const envelope = {
      id: eventId ?? randomUUID(),
      type: 'notification.send',
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: notification.tenantId,
      data: {
        recipient: notification.recipient,
        channel: notification.channel,
        content: await this.withSupportEmail(notification.content),
        notification_type: notification.notificationType,
        ...(notification.contentType && { content_type: notification.contentType }),
        ...(notification.imageUrl && { image_url: notification.imageUrl }),
      },
    };
    const subject = `tm.${notification.tenantId}.notification.send`;
    const signed = signNotification(secret, envelope);
    if (eventId) await this.bus.publish(subject, signed, { requireAck: true });
    else await this.bus.publish(subject, signed);
  }

  private async withSupportEmail(content: string): Promise<string> {
    if (!content.includes(SUPPORT_EMAIL_PLACEHOLDER)) return content;
    return content.replaceAll(SUPPORT_EMAIL_PLACEHOLDER, (await this.mailer?.supportEmail()) ?? SUPPORT_EMAIL);
  }
}
