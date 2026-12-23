import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { orderAddress } from '@auth/installation/domain/installation-address';
import {
  AVAILABILITY_REMINDER_COPY,
  jobAssignedSms,
  notificationCopy,
  preferencesOf,
  ticketChangeKey,
  ticketUpdateCopy,
  typeToggle,
  type InstallerNotificationType,
  type JobNotificationType,
  type NotificationCopy,
  type NotifiedDevice,
  type TicketChange,
} from '@auth/installation/domain/installer-notification';
import {
  INSTALLER_NOTIFICATION_REPOSITORY,
  type InstallerNotificationRepository,
} from '@auth/installation/domain/installer-notification.repository';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { TenantNotificationPublisher, type TenantNotification } from '../../../../tenant-notification.publisher';
import { ticketDisplayId, type StoredSupportTicket } from '@auth/support/domain/support-ticket.repository';

export type InstallerNotice = {
  type: JobNotificationType;
  order: StoredInstallationOrder;
  /** Makes the notice unique per order and type: a timestamp or an event id. */
  stamp: string;
  device?: NotifiedDevice;
  reason?: string;
  customer?: string;
  rating?: number;
};

/** Keyed by installer too: a rejected offer handed on in the same instant still reaches the next one. */
export function assignedNotice(order: StoredInstallationOrder, now: Date): InstallerNotice {
  return { type: 'job_assigned', order, stamp: `${order.installerId}:${(order.assignedAt ?? now).toISOString()}` };
}

export function installerSmsEventId(dedupeKey: string): string {
  return createHash('sha256').update(`installer_sms:${dedupeKey}`).digest('hex');
}

export function installerPushEventId(dedupeKey: string): string {
  return createHash('sha256').update(`installer_push:${dedupeKey}`).digest('hex');
}

/** What tapping the push opens in the installer app. */
type PushTarget = { kind: 'job' | 'job_offer' | 'job_withdrawn' | 'ticket' | 'availability'; id: string };

function jobPush(notice: InstallerNotice): PushTarget {
  const id = notice.order.id;
  if (notice.type === 'job_withdrawn') return { kind: 'job_withdrawn', id };
  return { kind: notice.type === 'job_assigned' && notice.order.status === 'assigned' ? 'job_offer' : 'job', id };
}

type Message = { inboxOnly?: boolean; push: PushTarget; type: InstallerNotificationType; copy: NotificationCopy; orderId: string | null; dedupeKey: string; sms?: string };

/** The email copy. Job assignments also get a short SMS below. */
function outbound(installer: StoredInstaller, copy: NotificationCopy): Pick<TenantNotification, 'channel' | 'recipient' | 'content'> {
  return { channel: 'email', recipient: installer.email, content: `${copy.title}\n\n${copy.body}` };
}

/**
 * The inbox row, the push and the email for one notice, as the installer's toggles allow:
 * nothing unless the type's toggle is on, the row shown only with inPlatformAlerts,
 * the push only with pushAlerts, the email only with emailAlerts. A job assignment additionally goes by SMS
 * when emailAlerts is on. Sent under the system tenant.
 */
@Injectable()
export class InstallerNotifier {
  private readonly logger = new Logger(InstallerNotifier.name);

  constructor(
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLER_NOTIFICATION_REPOSITORY) private readonly notifications: InstallerNotificationRepository,
    @Inject(TenantNotificationPublisher) private readonly publisher: TenantNotificationPublisher,
  ) {}

  /** Best effort: a failure is logged and never reaches the action that raised it. */
  async notify(notice: InstallerNotice, now: Date = new Date()): Promise<void> {
    await this.quietly(`${notice.type}:${notice.order.id}`, () => this.deliver(notice, now));
  }

  /** Throws on failure, so a redelivered event can try again; the dedupe key keeps it to one row. */
  async deliver(notice: InstallerNotice, now: Date = new Date()): Promise<void> {
    const { order } = notice;
    const installer = order.installerId ? await this.installers.findById(order.installerId) : null;
    if (!installer) return;

    const copy = notificationCopy(notice.type, {
      jobNumber: order.orderNumber,
      scheduledDate: order.scheduledDate,
      timeSlot: order.timeSlot,
      device: notice.device,
      reason: notice.reason,
      customer: notice.customer,
      rating: notice.rating,
      address: orderAddress(order),
    });
    const dedupeKey = `${notice.type}:${order.id}:${notice.stamp}`;
    const sms = notice.type === 'job_assigned'
      ? jobAssignedSms({ jobNumber: order.orderNumber, scheduledDate: order.scheduledDate, timeSlot: order.timeSlot, address: orderAddress(order) })
      : undefined;
    await this.send(installer, { type: notice.type, push: jobPush(notice), copy, sms, orderId: order.id, dedupeKey,
      inboxOnly: Boolean(order.stockOfferId && notice.type === 'job_assigned') }, now);
  }

  /** Once a Lagos day: their hours are over and they are still online. Push and inbox only. */
  async remindStillOnline(installer: StoredInstaller, day: string, now: Date): Promise<void> {
    const dedupeKey = `availability_reminder:${installer.id}:${day}`;
    await this.quietly(dedupeKey, () =>
      this.send(installer, {
        type: 'availability_reminder', push: { kind: 'availability', id: '' }, copy: AVAILABILITY_REMINDER_COPY,
        orderId: null, dedupeKey, inboxOnly: true,
      }, now));
  }

  /** Tells the installer who raised the ticket that an admin moved it or replied. Best effort; other tickets are ignored. */
  async notifyTicket(ticket: StoredSupportTicket, change: TicketChange, now: Date = new Date()): Promise<void> {
    if (ticket.reporterType !== 'installer' || !ticket.reporterId) return;
    const reporterId = ticket.reporterId;
    await this.quietly(`support_ticket_updated:${ticket.id}`, async () => {
      const installer = await this.installers.findById(reporterId);
      if (!installer) return;
      const copy = ticketUpdateCopy(ticketDisplayId(ticket.ticketNumber), change);
      const dedupeKey = `support_ticket_updated:${ticketChangeKey(ticket.id, change)}`;
      await this.send(installer, { type: 'support_ticket_updated', push: { kind: 'ticket', id: ticket.id }, copy, orderId: null, dedupeKey }, now);
    });
  }

  /** The row is written either way, hidden without inPlatformAlerts, so its dedupe key also guards the push and the email. */
  private async send(installer: StoredInstaller, message: Message, now: Date): Promise<void> {
    const preferences = preferencesOf(installer.notificationPreferences);
    if (!preferences[typeToggle(message.type)]) return;
    if (!(await this.addRow(installer, message, !preferences.inPlatformAlerts, now))) return;
    if (preferences.pushAlerts) await this.push(installer, message);
    if (message.inboxOnly || !preferences.emailAlerts || !installer.email) return;

    await this.publisher.notify({ tenantId: SYSTEM_TENANT_ID, notificationType: message.type, ...outbound(installer, message.copy) });

    // Only auto-assignment also goes by SMS, best-effort so it never undoes the row or the email.
    if (message.type !== 'job_assigned' || !installer.phoneNumber) return;
    const phoneNumber = installer.phoneNumber;
    await orFallback(
      () =>
        this.publisher.publish(
          {
            tenantId: SYSTEM_TENANT_ID,
            recipient: phoneNumber,
            channel: 'sms',
            notificationType: message.type,
            content: message.sms ?? `${message.copy.title}. ${message.copy.body}`,
          },
          installerSmsEventId(message.dedupeKey),
        ),
      undefined,
      (error) => this.logger.warn(`installer_sms_failed:${message.dedupeKey}:${errorMessage(error)}`),
    );
  }

  private async push(installer: StoredInstaller, { push, type, copy, dedupeKey }: Message): Promise<void> {
    if (!installer.userId) return;
    const recipient = installer.userId;
    const eventId = installerPushEventId(dedupeKey);
    const content = JSON.stringify({ ...copy, ...push, collapseKey: dedupeKey, category: push.kind, deliveryId: eventId });
    await orFallback(
      () => this.publisher.publish({ tenantId: SYSTEM_TENANT_ID, recipient, channel: 'push', notificationType: type, content }, eventId),
      undefined,
      (error) => this.logger.warn(`installer_push_failed:${dedupeKey}:${errorMessage(error)}`),
    );
  }

  /** False when the same notice was already written. */
  private addRow(installer: StoredInstaller, message: Message, hidden: boolean, now: Date): Promise<boolean> {
    return this.notifications.add({
      id: randomUUID(),
      installerId: installer.id,
      type: message.type,
      ...message.copy,
      orderId: message.orderId,
      dedupeKey: message.dedupeKey,
      createdAt: now,
      readAt: hidden ? now : null,
      hidden,
    });
  }

  private async quietly(subject: string, work: () => Promise<void>): Promise<void> {
    await orFallback(work, undefined, (error) =>
      this.logger.warn(`installer_notification_failed:${subject}:${errorMessage(error)}`),
    );
  }
}
