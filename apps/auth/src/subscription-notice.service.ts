import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { AppConfigService } from '@shared/config';
import { emailButton, emailDetails, emailParagraph, MailerService, type MailAttachment } from '@shared/mailer';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
  type StoredOnboardingPayment,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { INVOICE_REPOSITORY, type InvoiceRepository, type InvoiceWithLines } from '@auth/onboarding/domain/invoice.repository';
import { invoicePdfAttachment } from '@auth/onboarding/infrastructure/documents/pdf-invoice.renderer';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import {
  FINAL_REMINDER_OFFSET,
  SMS_REMINDER_OFFSETS,
  type SubscriptionNoticeKind,
} from '@auth/onboarding/domain/subscription-lifecycle';
import { ENFORCEMENT_PAGE_TEMPLATE } from '@auth/onboarding/infrastructure/notifications/enforcement-notice.templates';
import { TenantNotificationPublisher } from './tenant-notification.publisher';
import { SupportContactProvider } from './support-contact.provider';
import {
  ENFORCEMENT_NOTICE_REPOSITORY,
  type EnforcementNoticeRepository,
} from './enforcement-notice.repository';
import type { NoticeOutcome } from './enforcement-notice.service';
import {
  SUBSCRIPTION_LIFECYCLE_REPOSITORY,
  type StoredTenantPriceChange,
  type SubscriptionLifecycleRepository,
} from './subscription-lifecycle.repository';
import { errorMessage, orFallback } from '@shared/errors';

type Mail = {
  tenantId: string;
  kind: SubscriptionNoticeKind;
  dedupKey: string;
  subject: string;
  headline: string;
  paragraphs: string[];
  details?: Array<[string, string]>;
  action?: string;
  attachments?: MailAttachment[];
};

export type LicenceReceipt = {
  tenantId: string;
  renewal: boolean;
  amountKobo: number;
  reference: string;
  paidOn: string;
  planName: string;
  deviceCount: number;
  periodStart: string;
  periodEnd: string;
  /** Attached as a PDF when present. */
  invoice?: InvoiceWithLines;
  /** End of the licence the invoice renewed, for the PDF's billing period. */
  renewedPeriodEnd?: string | null;
};

const naira = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' });
const ngn = (value: number) => naira.format(value);
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const latestPaid = (payments: StoredOnboardingPayment[]) =>
  payments.filter((p) => p.status === 'paid').sort((a, b) => (b.paidAt?.getTime() ?? 0) - (a.paidAt?.getTime() ?? 0))[0] ?? null;
const days = (count: number) => (count === 1 ? '1 day' : `${count} days`);

@Injectable()
export class SubscriptionNoticeService {
  private readonly logger = new Logger(SubscriptionNoticeService.name);

  constructor(
    @Inject(ENFORCEMENT_NOTICE_REPOSITORY) private readonly notices: EnforcementNoticeRepository,
    @Inject(SUBSCRIPTION_LIFECYCLE_REPOSITORY) private readonly lifecycle: SubscriptionLifecycleRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments: OnboardingPaymentRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Optional() @Inject(TenantNotificationPublisher) private readonly sms?: TenantNotificationPublisher,
    @Optional() @Inject(INVOICE_REPOSITORY) private readonly invoices?: InvoiceRepository,
    @Optional() @Inject(SupportContactProvider) private readonly support?: SupportContactProvider,
  ) {}

  async reminder(input: {
    tenantId: string;
    periodEnd: string;
    offset: number;
    daysLeft: number;
    autoRenew: boolean;
    /** Attached as a PDF on the final reminder. */
    invoice?: InvoiceWithLines | null;
  }) {
    const left = days(input.daysLeft);
    const final = input.offset === FINAL_REMINDER_OFFSET;
    const invoiceLine = final && input.invoice
      ? [`Renewal invoice ${escapeHtml(input.invoice.number)} is attached.`]
      : [];
    const outcome = await this.deliver({
      tenantId: input.tenantId,
      kind: 'renew_reminder',
      dedupKey: `renew_reminder:${input.tenantId}:${input.periodEnd}:${input.offset}`,
      subject: final ? `Final reminder: your FleetPro subscription ends in ${left}` : `Your FleetPro subscription ends in ${left}`,
      headline: final ? 'Final reminder: your subscription is ending' : 'Your subscription is ending soon',
      paragraphs: [
        `Your subscription ends on ${input.periodEnd} (${left} from today).`,
        input.autoRenew
          ? 'Auto-renew is on: on the end date we pay the renewal invoice from your wallet. Top up your wallet before then if the balance is low.'
          : 'Auto-renew is off. Pay the renewal invoice from Billing in the app before the end date to keep your devices tracking.',
        ...invoiceLine,
      ],
      action: 'Open billing',
      attachments: final && input.invoice ? await this.invoicePdf(input.invoice, input.periodEnd) : undefined,
    });
    if (SMS_REMINDER_OFFSETS.includes(input.offset)) {
      await this.smsOnce(
        input.tenantId,
        `renew_sms:${input.tenantId}:${input.periodEnd}:${input.offset}`,
        `FleetPro: your subscription ends on ${input.periodEnd} (${left}). Renew from Billing in the app to avoid interruption.`,
      );
    }
    return outcome;
  }

  autoRenewFailed(input: { tenantId: string; invoiceId: string; invoiceNumber: string; owedKobo: number; balanceKobo: number }) {
    const shortfall = Math.max(input.owedKobo - input.balanceKobo, 0);
    return this.deliver({
      tenantId: input.tenantId,
      kind: 'auto_renew_fail',
      dedupKey: `auto_renew_fail:${input.invoiceId}`,
      subject: 'Auto-renew could not renew your subscription',
      headline: 'Auto-renew failed',
      paragraphs: [
        `We tried to pay renewal invoice ${escapeHtml(input.invoiceNumber)} (${ngn(koboToNgn(input.owedKobo))}) from your wallet, but the balance of ${ngn(koboToNgn(input.balanceKobo))} is ${ngn(koboToNgn(shortfall))} short.`,
        'To renew, top up your wallet and pay the invoice from Billing, or pay it by card there.',
      ],
      action: 'Pay now',
    });
  }

  async licenceReceipt(receipt: LicenceReceipt) {
    return this.deliver({
      tenantId: receipt.tenantId,
      kind: 'licence_receipt',
      dedupKey: `licence_receipt:${receipt.tenantId}:${receipt.periodEnd}`,
      subject: receipt.renewal ? 'Payment received: your subscription is renewed' : 'Payment received: your subscription is active',
      headline: receipt.renewal ? 'Your subscription is renewed' : 'Your subscription is active',
      paragraphs: [
        'Thank you for your payment. This email is your receipt.',
        `Your subscription is valid from ${receipt.periodStart} to ${receipt.periodEnd}.`,
      ],
      details: [
        ['Amount paid', ngn(koboToNgn(receipt.amountKobo))],
        ['Reference', receipt.reference],
        ['Date', receipt.paidOn],
        ['Plan', receipt.planName],
        ['Devices', String(receipt.deviceCount)],
        ['Period', `${receipt.periodStart} to ${receipt.periodEnd}`],
      ],
      attachments: receipt.invoice ? await this.invoicePdf(receipt.invoice, receipt.renewedPeriodEnd ?? null) : undefined,
    });
  }

  /** A PDF that fails to render must not stop the mail. */
  private async invoicePdf(invoice: InvoiceWithLines, periodEnd: string | null): Promise<MailAttachment[] | undefined> {
    return orFallback(async () => {
      return [
        await invoicePdfAttachment({
          invoice,
          today: lagosDate(new Date()),
          periodEnd,
          support: await this.support?.get(),
        }),
      ];
    }, undefined, (error) => {
      this.logger.warn(`invoice_pdf_failed:${invoice.number}:${errorMessage(error)}`);
    });
  }

  /** Never throws: activation must not fail because of the receipt. */
  async licenceActivated(period: {
    tenantId: string;
    applicationId: string;
    planCode: string;
    deviceCount: number;
    periodStart: string;
    periodEnd: string;
  }): Promise<void> {
    await orFallback(async () => {
      const [planInvoice, plan] = await Promise.all([
        this.invoices?.findLatestPaidPlanInvoice(period.tenantId) ?? null,
        this.plans.findByCode(period.planCode),
      ]);
      // The application can hold other paid payments, such as devices, that carry no licence invoice.
      const payment = (planInvoice && latestPaid(await this.payments.findByInvoiceId(planInvoice.id)))
        ?? await this.payments.findPaidForApplication(period.applicationId);
      if (!payment) return;
      const invoice = planInvoice ?? (payment.invoiceId ? await this.invoices?.findById(payment.invoiceId) : null);
      await this.licenceReceipt({
        tenantId: period.tenantId,
        renewal: false,
        amountKobo: payment.amountKobo,
        reference: payment.reference,
        paidOn: lagosDate(payment.paidAt ?? payment.updatedAt),
        planName: plan?.name ?? period.planCode,
        deviceCount: period.deviceCount,
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        invoice: invoice ?? undefined,
      });
    }, undefined, (error) => {
      this.logger.warn(`licence_receipt_failed:${period.tenantId}:${errorMessage(error)}`);
    });
  }

  priceIncrease(change: StoredTenantPriceChange, planName: string) {
    return this.deliver({
      tenantId: change.tenantId,
      kind: 'price_increase',
      dedupKey: `price_increase:${change.id}:${change.newPerDeviceNgn}`,
      subject: 'Please review and accept your new subscription price',
      headline: 'Your subscription price is changing',
      paragraphs: [
        `The renewal price of ${escapeHtml(planName)} is going up from ${ngn(change.oldPerDeviceNgn)} to ${ngn(change.newPerDeviceNgn)}.`,
        `You keep your current price until you accept. Please review and accept the new price from Billing by ${change.deadline}. If it is not accepted by then, your account is paused until you accept.`,
      ],
      action: 'Review and accept',
    });
  }

  priceDemoted(change: StoredTenantPriceChange, planName: string) {
    return this.deliver({
      tenantId: change.tenantId,
      kind: 'price_demoted',
      dedupKey: `price_demoted:${change.id}`,
      subject: 'Your account is paused until you accept the new price',
      headline: 'Your account is paused',
      paragraphs: [
        `The new renewal price of ${escapeHtml(planName)} (${ngn(change.newPerDeviceNgn)}) was not accepted by ${change.deadline}, so your account is paused.`,
        'Your devices stop reporting and your vehicles and tracking links are on hold. Sign in and accept the new price from Billing to restore everything automatically.',
      ],
      action: 'Review and accept',
    });
  }

  private async deliver(mail: Mail): Promise<NoticeOutcome> {
    const contacts = await this.notices.contactsFor(mail.tenantId);
    if (contacts.emails.length === 0) return 'no_contact';
    const claim = await this.notices.claim({
      tenantId: mail.tenantId,
      kind: mail.kind,
      dedupKey: mail.dedupKey,
      unpaidSince: null,
      recipients: contacts.emails,
    });
    if (!claim) return 'duplicate';

    const billingUrl = new URL('/billing', this.config.app.tenantAppUrl).toString();
    const details = mail.details
      ? emailDetails(mail.details.map(([label, value]) => [label, escapeHtml(value)]))
      : '';
    const greeting = emailParagraph(`Hello ${escapeHtml(contacts.customerName)},`);
    let sent = 0;
    let error = '';
    for (const to of contacts.emails) {
      try {
        await this.mailer.send({
          to,
          subject: mail.subject,
          kind: `subscription_${mail.kind}`,
          template: ENFORCEMENT_PAGE_TEMPLATE,
          variables: {
            headline: mail.headline,
            paragraphs: greeting + mail.paragraphs.map(emailParagraph).join('\n'),
            itemsBlock: details,
            payBlock: mail.action ? emailButton(mail.action, billingUrl) : '',
            year: String(new Date().getFullYear()),
          },
          attachments: mail.attachments,
        });
        sent += 1;
      } catch (failure) {
        error = failure instanceof Error ? failure.message : 'unknown';
      }
    }
    if (sent === 0) {
      await this.notices.markFailed(claim.id, error);
      this.logger.warn(`subscription_notice_failed:${mail.dedupKey}:${error}`);
      return 'failed';
    }
    await this.notices.markSent(claim.id);
    return 'sent';
  }

  private async smsOnce(tenantId: string, dedupKey: string, message: string): Promise<void> {
    if (!this.sms) return;
    const phones = await this.lifecycle.phonesFor(tenantId);
    if (phones.length === 0) return;
    const claim = await this.notices.claim({ tenantId, kind: 'renew_sms', dedupKey, unpaidSince: null, recipients: phones });
    if (!claim) return;
    let sent = 0;
    let error = '';
    for (const to of phones) {
      try {
        await this.sms.publish(
          { tenantId: SYSTEM_TENANT_ID, recipient: to, channel: 'sms', notificationType: 'renew_sms', content: message },
          renewSmsEventId(dedupKey, to),
        );
        sent += 1;
      } catch (failure) {
        error = failure instanceof Error ? failure.message : 'unknown';
      }
    }
    if (sent === 0) await this.notices.markFailed(claim.id, error);
    else await this.notices.markSent(claim.id);
  }
}

export function renewSmsEventId(dedupKey: string, to: string): string {
  return createHash('sha256').update(`renew_sms:${dedupKey}:${to}`).digest('hex');
}
