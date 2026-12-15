import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { emailButton, emailLayout, emailParagraph, MailerService } from '@shared/mailer';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { jobAssignedSms, notificationCopy } from '@auth/installation/domain/installer-notification';
import { ManageInstallationOrdersUseCases } from '@auth/installation';
import { ConfirmApplicationPaymentUseCase } from '@auth/onboarding/application/use-cases/pay-for-application.use-cases';
import { TenantNotificationPublisher } from '../../../../tenant-notification.publisher';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../../payments';
import { DeviceStockOfferLinks } from './device-stock-offer-links';
import { DeviceStockPurchaseService } from './device-stock-purchase.service';
import { OnboardingStockHoldService } from './onboarding-stock-hold.service';
import { DeviceStockWaitlistRepository } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockAssignmentRepository } from '../../infrastructure/persistence/device-stock-assignment.repository';
import { DeviceStockNoticeRepository } from '../../infrastructure/persistence/device-stock-notice.repository';

import { DeviceSetupStockApprovalService } from './device-setup-stock-approval.service';
import { formatAddress } from '@auth/installation/domain/installation-address';
const EMAIL_LOCK = 8246113070040;
const emailSubject = 'Devices are available for your FleetPro request';
const html = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The periodic pass: releases and allocation, offer emails, installer notices, automatic assignment and payment rechecks. */
@Injectable()
export class DeviceStockSweepService {
  private readonly logger = new Logger(DeviceStockSweepService.name);
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(DeviceStockAssignmentRepository) private readonly assignments: DeviceStockAssignmentRepository,
    @Inject(DeviceStockNoticeRepository) private readonly outbox: DeviceStockNoticeRepository,
    @Inject(DeviceStockPurchaseService) private readonly purchases: DeviceStockPurchaseService,
    @Inject(DeviceStockOfferLinks) private readonly links: DeviceStockOfferLinks,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ManageInstallationOrdersUseCases) private readonly installations: ManageInstallationOrdersUseCases,
    @Inject(ConfirmApplicationPaymentUseCase) private readonly confirmOnboarding: ConfirmApplicationPaymentUseCase,
    @Optional() @Inject(TenantNotificationPublisher) private readonly notifications?: TenantNotificationPublisher,
    @Optional() @Inject(OnboardingStockHoldService) private readonly holdService?: OnboardingStockHoldService,
    @Optional() @Inject(DeviceSetupStockApprovalService) private readonly approvals?: DeviceSetupStockApprovalService,
  ) {}
  get enabled() { return this.repo.enabled; }
  async sweep() {
    if (!this.enabled) return;
    const orm = await getAuthOrm(this.config.db);
    await runIfLockFree(orm, EMAIL_LOCK, async () => {
      // Paid units first: waitlisted shortfalls and unclaimed paid orders take stock before any unpaid offer.
      await this.repo.releaseUnpaidApprovalHolds().catch(error => this.logger.warn(`stock_legacy_hold_release_retry:${String(error)}`));
      await this.holdService?.fillWaitlisted().catch(error => this.logger.warn(`stock_paid_fill_retry:${String(error)}`));
      for (const reference of await this.repo.unallocatedPaidReferences().catch(() => [] as string[])) {
        await this.confirmOnboarding.execute(reference, true).catch(error => this.logger.warn(`stock_paid_allocation_retry:${reference}:${String(error)}`));
      }
      await this.repo.atomic(tx => this.repo.allocate(tx)).catch(error => this.logger.warn(`stock_allocation_retry:${String(error)}`));
      await this.approvals?.settleCoveredWaitlist().catch(error => this.logger.warn(`stock_covered_settle_retry:${String(error)}`));
      await this.sendPending().catch(error => this.logger.warn(`stock_offer_email_retry:${String(error)}`));
      await this.sendInstallerNotices().catch(error => this.logger.warn(`stock_installation_notices_retry:${String(error)}`));
      await this.assignPending();
      await this.purchases.recordUninvoiced();
      if (this.gateway.isConfigured() && !this.gateway.demo) {
        for (const { reference } of await this.repo.abandonedCandidates()) {
          await orFallback(async () => {
            const verified = await this.gateway.verifyCharge(reference);
            if (verified.paid) await this.confirmOnboarding.execute(reference, true, verified);
            else if (verified.unpaidStatus === 'failed' || verified.unpaidStatus === 'abandoned' || verified.unpaidStatus === 'missing') {
              await this.confirmOnboarding.execute(reference, false, verified);
            }
          }, undefined, error => this.logger.warn(`stock_checkout_verification_failed:${reference}:${String(error)}`));
        }
      }
    });
  }
  async assignPending() {
    for (const id of await this.assignments.pendingAutomaticAssignments()) {
      await orFallback(async () => {
        const { tenantId, moved, failed } = await this.assignments.autoAssign(id);
        if (failed) this.logger.warn(`stock_auto_assignment_needs_review:${id}:${failed}`);
        // Binding to an installation unit is separate; scheduling binds it if no job exists yet.
        if (moved.length && (await this.repo.row(id)).application_id) await this.installations.autoBindUnits(tenantId, null, moved)
          .catch(e => this.logger.warn(`stock_offer_bind_failed:${id}:${String(e)}`));
      }, undefined, error => this.logger.warn(`stock_auto_assignment_retry:${id}:${String(error)}`));
    }
  }
  /** Stock jobs use two independent, retryable notification-service handoffs. */
  async sendInstallerNotices() {
    if (!this.notifications) return;
    const publisher = this.notifications;
    const notices = await this.outbox.stockJobNotices();
    for (const job of notices) {
      const facts = {
        jobNumber: job.order_number, scheduledDate: new Date(job.scheduled_date), timeSlot: job.time_slot,
        address: formatAddress(job.address_line, job.city, job.state),
      };
      const copy = notificationCopy('job_assigned', facts);
      await Promise.allSettled((['email', 'sms'] as const).map(async channel => {
        const column = channel === 'email' ? 'stock_email_notice_key' : 'stock_sms_notice_key';
        if (job[column] === job.notice_key) return;
        const recipient = channel === 'email' ? job.email : job.phone_number;
        await orFallback(async () => {
          const eventId = createHash('sha256').update(`stock-installation:${job.id}:${job.notice_key}:${channel}`).digest('hex');
          await publisher.publish({
            tenantId: SYSTEM_TENANT_ID, recipient, channel, notificationType: 'job_assigned',
            content: channel === 'email' ? `${copy.title}\n\n${copy.body}` : jobAssignedSms(facts),
          }, eventId);
          await this.outbox.markStockJobNotice(job.id, column, job.notice_key);
        }, undefined, error => this.logger.warn(`stock_installation_notice_retry:${job.id}:${channel}:${String(error)}`));
      }));
    }
  }
  async sendPending() {
    const queue = await this.outbox.dueStockEmails();
    for (const e of queue) {
      try {
        const r = await this.repo.row(e.request_id);
        const o = e.offer_id ? (await this.repo.offers(r.id)).find(o => o.id === e.offer_id) : null;
        if (r.opted_out_at || e.offer_id && o?.state !== 'held') continue;
        const model = `${r.manufacturer} ${r.model}`;
        const subject = o ? emailSubject : 'You joined the FleetPro device stock waitlist';
        const waiting = r.replaces_request_id ? (await this.repo.row(r.replaces_request_id)).waiting : r.waiting;
        const text = o ? `${model}: ${o.quantity} available for this offer. ${waiting} still waitlisted.`
          : `You are on the waitlist for ${model}. We will email you when there are units available to offer.`;
        const url = o ? (r.application_id ? this.links.link(r.id)
          : new URL(this.links.tenantOfferPath(r.id, r.replaces_request_id ?? r.id), this.config.app.tenantAppUrl).toString()) : null;
        await this.mailer.send({
          to: r.email, subject, kind: o ? 'device_stock_offer' : 'device_stock_waitlist_joined',
          template: emailLayout({
            title: html(subject), preheader: html(text),
            body: emailParagraph(html(text)) + (url ? emailButton('Review offer and pay', html(url)) : '')
          })
        });
        await this.outbox.markStockEmailSent(e.id);
      } catch (err) {
        await this.outbox.markStockEmailFailed(e.id, err instanceof Error ? err.message : 'Delivery failed');
      }
    }
  }
}
