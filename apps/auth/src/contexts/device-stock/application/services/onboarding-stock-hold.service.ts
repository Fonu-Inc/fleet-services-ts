import { BadRequestException, ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage, orFallback } from '@shared/errors';
import { emailButton, emailLayout, emailList, emailMeta, emailParagraph, MailerService } from '@shared/mailer';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
  type StoredOnboardingPayment,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import { accountChargeKobo } from '@auth/onboarding/domain/onboarding-order';
import { sendWithRotatedToken } from '@auth/onboarding/application/services/send-with-rotated-token';
import type { MailDelivery } from '@auth/onboarding/domain/ports/onboarding-decision-notifier.port';
import { TENANT_WALLET_REPOSITORY, type TenantWalletRepository } from '../../../../tenant-wallet.repository';
import { parseStockSelections, reviewOnboardingStock, type OriginalStockRequest } from '../../domain/onboarding-stock-alternatives';
import {
  dropNoticeDue,
  isPaidStockLine,
  proposeMix,
  shortfallRefundKobo,
  type PaidStockLine,
} from '../../domain/onboarding-stock-holds';
import {
  OnboardingStockHoldRepository,
  type AllocationResult,
  type HoldTx,
  type Shortfall,
} from '../../infrastructure/persistence/onboarding-stock-hold.repository';

const html = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const ngn = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const devices = (n: number) => `${n} device${n === 1 ? '' : 's'}`;

export type ShortfallChoice = { selections: unknown; remainder: unknown };

@Injectable()
export class OnboardingStockHoldService {
  private readonly logger = new Logger(OnboardingStockHoldService.name);

  constructor(
    @Inject(OnboardingStockHoldRepository) private readonly repo: OnboardingStockHoldRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments: OnboardingPaymentRepository,
    @Optional() @Inject(TENANT_WALLET_REPOSITORY) private readonly wallet?: TenantWalletRepository,
  ) {}

  get enabled() { return this.repo.enabled; }

  /** A pick that stock covers becomes a soft hold; one it does not cover holds nothing. */
  async recordPick(applicationId: string, requestId: string, modelId: string | null, quantity: number, covered: boolean) {
    if (!modelId || !covered) return this.repo.removeHold(requestId);
    return this.repo.upsertHold(requestId, applicationId, modelId, quantity);
  }

  /** Before an approved applicant changes a request: lines with stock offers are managed from the offer link instead. */
  async assertRequestEditable(requestId: string) {
    if (await this.repo.hasLiveOffers(requestId)) throw new ConflictException('These devices already have a stock offer. Manage them from the link in your offer email.');
  }

  /** After an approved applicant changes a request: the payment gate reads the waitlist row, so it follows the request. */
  async requestChanged(requestId: string, removed: boolean) {
    return removed ? this.repo.removeWaitlistRow(requestId) : this.repo.syncWaitlistRow(requestId);
  }

  async applicantView(applicationId: string) {
    const rows = await this.repo.applicationHolds(applicationId);
    const need = new Map<string, number>();
    for (const row of rows) if (row.heldAt) need.set(row.modelId, (need.get(row.modelId) ?? 0) + row.quantity);
    return rows.map((row) => {
      const needed = need.get(row.modelId) ?? 0;
      const status = !row.heldAt ? 'not_held' : row.available >= needed ? 'held' : 'reduced';
      return {
        requestId: row.requestId, modelId: row.modelId, manufacturer: row.manufacturer, model: row.model,
        quantity: row.quantity, heldAt: row.heldAt, available: row.available, status,
      };
    });
  }

  adminHolds() {
    return this.repo.unpaidHolds();
  }

  /** Paid lines recorded on the order, or null for orders placed before lines carried their request and model. */
  paidLines(payment: StoredOnboardingPayment): PaidStockLine[] | null {
    const lines = payment.orderSummary?.deviceLines;
    if (!lines?.length || !lines.every(isPaidStockLine)) return null;
    return lines as PaidStockLine[];
  }

  /** Pay first, get first. Notifications are best effort; the allocation stands without them. */
  async allocate(payment: StoredOnboardingPayment, lines: PaidStockLine[]): Promise<AllocationResult> {
    const result = await this.repo.allocatePaid(payment.applicationId, payment.reference, lines);
    if (!result.fresh) return result;
    if (result.shortfalls.length) await this.notifyShortfall(payment, result.shortfalls).catch((error) => this.warn('shortfall_notice', error));
    if (result.modelIds.length) await this.notifyDrops(result.modelIds, payment.applicationId).catch((error) => this.warn('drop_notice', error));
    return result;
  }

  hasOpenShortfall(applicationId: string) {
    return this.repo.hasOpenShortfall(applicationId);
  }

  /** Whether the stage may move on: no choice left open, and not a payment that is being refunded in full. */
  async readyToAdvance(applicationId: string, reference: string) {
    return !(await this.repo.hasOpenShortfall(applicationId)) && !(await this.repo.refundingEverything(reference));
  }

  private async shortfallRequests(applicationId: string, tx?: HoldTx) {
    const open = (await this.repo.applicationShortfalls(applicationId, tx)).filter((s) => s.status === 'open' && s.short > 0);
    if (!open.length) return { open, requests: [] as OriginalStockRequest[] };
    const rows = await this.repo.requestModels(open.map((s) => s.requestId), tx);
    const short = new Map(open.map((s) => [s.requestId, s.short]));
    return { open, requests: rows.map((r) => ({ ...r, quantity: short.get(r.requestId) ?? 0, held: 0, available: 0 })) };
  }

  async shortfallView(application: StoredOnboardingApplication) {
    const latest = await this.payments.findLatestForApplication(application.id);
    const all = (await this.repo.applicationShortfalls(application.id)).filter((s) => s.paymentReference === latest?.reference);
    if (!all.length) return null;
    const { open, requests } = await this.shortfallRequests(application.id);
    const review = requests.length ? reviewOnboardingStock(requests, await this.repo.freeStock(), []) : null;
    const payment = all[0] ? await this.payments.findByReference(all[0].paymentReference) : null;
    const openShort = open.reduce((n, s) => n + s.short, 0);
    return {
      paymentReference: all[0]!.paymentReference,
      shortfalls: all.map((s) => this.presentShortfall(s)),
      open: openShort > 0,
      lines: review?.lines ?? [],
      proposal: review ? proposeMix(review.lines) : [],
      refundKobo: payment ? shortfallRefundKobo(payment.amountKobo, payment.deviceCount, openShort, accountChargeKobo(payment.orderSummary)) : 0,
    };
  }

  private presentShortfall(s: Shortfall) {
    return {
      id: s.id, requestId: s.requestId, modelId: s.modelId, manufacturer: s.manufacturer, model: s.model,
      paid: s.paid, allocated: s.paid - s.short, short: s.short, status: s.status, refundKobo: s.refundKobo,
    };
  }

  /** Selected replacements are claimed now; whatever they leave goes to the waitlist or back to the wallet. */
  async resolve(application: StoredOnboardingApplication, choice: ShortfallChoice): Promise<string | null> {
    const selections = parseStockSelections(choice.selections ?? []);
    if (choice.remainder !== 'refund' && choice.remainder !== 'waitlist') throw new BadRequestException('Choose a refund or the waitlist for any devices left over');
    const remainder = choice.remainder;
    const reference = await this.repo.transaction(application.id, async (tx) => {
      const { open, requests } = await this.shortfallRequests(application.id, tx);
      if (!requests.length) throw new ConflictException('There is nothing left to choose for this payment.');
      const payment = await this.payments.findByReference(open[0]!.paymentReference);
      if (!payment || payment.status !== 'paid') throw new ConflictException('This payment is not settled.');
      const review = reviewOnboardingStock(requests, await this.repo.freeStock(tx), selections);
      const applied = review.lines.reduce((n, l) => n + l.replacements.reduce((m, r) => m + r.quantity, 0), 0);
      if (applied !== selections.reduce((n, s) => n + s.quantity, 0)) {
        throw new ConflictException('Stock changed. Review the options again.');
      }
      for (const line of review.lines) {
        const row = open.find((s) => s.requestId === line.requestId)!;
        const paid = review.mix.filter((m) => m.requestId === line.requestId);
        const claimed = await this.repo.fill(tx, application.id, row.paymentReference, paid);
        if (claimed.some((c) => c.got < c.line.quantity)) throw new ConflictException('Stock changed. Review the options again.');
        if (line.waiting < 1) await this.repo.setShortfall(tx, row.id, 0, 'resolved');
        else if (remainder === 'waitlist') {
          await this.repo.setShortfall(tx, row.id, line.waiting, 'waitlist');
          await this.repo.joinWaitlist(tx, row.requestId);
        } else {
          await this.repo.setShortfall(tx, row.id, line.waiting, 'refund_pending', shortfallRefundKobo(payment.amountKobo, payment.deviceCount, line.waiting, accountChargeKobo(payment.orderSummary)));
        }
      }
      return payment.reference;
    });
    await this.creditRefunds(application.id);
    return reference;
  }

  /** Waitlisted paid units take new stock before any unpaid offer; pending refunds are retried. */
  async fillWaitlisted() {
    for (const row of await this.repo.waitingShortfalls()) {
      await orFallback(() => this.fillOne(row), undefined, (error) => this.warn(`fill:${row.id}`, error));
    }
  }

  private async fillOne(row: Shortfall) {
    if (row.status === 'refund_pending') return this.creditRefunds(row.applicationId);
    const filled = await this.repo.transaction(row.applicationId, async (tx) => {
      const [got] = await this.repo.fill(tx, row.applicationId, row.paymentReference, [{
        requestId: row.requestId, modelId: row.modelId, manufacturer: row.manufacturer, model: row.model, quantity: row.short, replacement: false,
      }]);
      const left = row.short - (got?.got ?? 0);
      if (left < row.short) await this.repo.setShortfall(tx, row.id, left, left ? 'waitlist' : 'resolved');
      return left === 0;
    });
    if (filled) await this.notifyFilled(row).catch((error) => this.warn('filled_notice', error));
  }

  private async creditRefunds(applicationId: string) {
    if (!this.wallet) return;
    const application = await this.applications.findById(applicationId);
    if (!application?.tenantId) return;
    for (const row of (await this.repo.applicationShortfalls(applicationId)).filter((s) => s.status === 'refund_pending' && s.refundKobo)) {
      const tenantId = application.tenantId;
      const wallet = this.wallet;
      await orFallback(
        async () => {
          await wallet.ensure(tenantId);
          const credited = await wallet.credit(tenantId, row.refundKobo!, {
            category: 'refund',
            quantity: row.short,
            unitRateKobo: Math.floor(row.refundKobo! / row.short),
            reason: `Refund: ${devices(row.short)} (${row.manufacturer} ${row.model}) out of stock for application ${application.reference}`,
            reference: row.paymentReference,
            idempotencyKey: `onboarding-shortfall:${row.id}`,
          });
          if (!credited.ok) throw new Error('wallet refused the credit');
          await this.repo.transaction(applicationId, (tx) => this.repo.setShortfall(tx, row.id, row.short, 'refunded'));
        },
        undefined,
        (error) => this.warn(`refund:${row.id}`, error),
      );
    }
    for (const reference of new Set((await this.repo.applicationShortfalls(applicationId)).map((s) => s.paymentReference))) {
      // Nothing allocated and all of it back in the wallet: the order is void, so the applicant can pick and pay again.
      if (await this.repo.voidFullyRefundedPayment(reference)) this.logger.log(`onboarding_stock_payment_voided:${reference}`);
    }
  }

  private link(applicationId: string, token: string) {
    const link = new URL('/apply', this.config.app.tenantAppUrl);
    link.searchParams.set('token', token);
    link.searchParams.set('applicationId', applicationId);
    return link.toString();
  }

  private recipient(application: StoredOnboardingApplication) {
    return (application.billingEmailVerifiedAt && application.billingEmail) || application.businessEmail;
  }

  private async mail(application: StoredOnboardingApplication, kind: string, subject: string, body: (link: string) => string) {
    return sendWithRotatedToken(this.applications, application.id, async (token): Promise<MailDelivery> => {
      await this.mailer.send({ to: this.recipient(application), subject, kind, template: body(this.link(application.id, token)) });
      return { delivered: true };
    });
  }

  private async notifyShortfall(payment: StoredOnboardingPayment, shortfalls: Shortfall[]) {
    const application = await this.applications.findById(payment.applicationId);
    if (!application) return;
    const subject = 'Action needed: some of your devices ran out';
    const lines = shortfalls.map((s) => html(`${s.manufacturer} ${s.model}: ${s.paid - s.short} of ${s.paid} secured, ${s.short} still to sort out`));
    const delivery = await this.mail(application, 'onboarding_stock_shortfall', subject, (link) => emailLayout({
      title: 'Some of your devices ran out',
      preheader: 'Your payment went through. Choose what to do with the devices that ran out.',
      body: [
        emailParagraph(html(`Your payment of ${ngn(payment.amountKobo)} went through, but someone else paid for some of the same devices just before you. Your money is safe.`)),
        emailList(lines),
        emailParagraph('Choose what to do with the rest: take a different model, accept the mix we suggest, wait for the same model to come back in stock, or get a refund to your TruckMoov wallet.'),
        emailButton('Choose an option', html(link)),
        emailMeta(html(`Application reference: ${application.reference} · Payment reference: ${payment.reference}`)),
      ].join('\n'),
    }));
    if (delivery.delivered) await this.repo.markShortfallNotified(shortfalls.map((s) => s.id));
    else this.logger.warn(`onboarding_stock_shortfall_notice_failed:${payment.reference}:${delivery.error}`);
  }

  private async notifyDrops(modelIds: string[], payerApplicationId: string) {
    const stock = new Map((await this.repo.freeStock()).map((m) => [m.modelId, Number(m.available)]));
    for (const candidate of await this.repo.dropCandidates(modelIds, payerApplicationId)) {
      const available = stock.get(candidate.modelId) ?? 0;
      if (!dropNoticeDue(candidate.need, available, candidate.notified)) continue;
      const application = await this.applications.findById(candidate.applicationId);
      if (!application) continue;
      const text = `Someone else has paid for some of these devices; only ${available} are left of the ${candidate.need} ${candidate.manufacturer} ${candidate.model} you picked.`;
      const delivery = await this.mail(application, 'onboarding_stock_drop', 'Some of the devices you picked are no longer available', (link) => emailLayout({
        title: 'Some of your devices are no longer available',
        preheader: html(text),
        body: [
          emailParagraph(html(text)),
          emailParagraph('Devices go to whoever pays first. Pick a different model or quantity, or join the waitlist, before you pay.'),
          emailButton('Pick devices again', html(link)),
          emailMeta(html(`Application reference: ${application.reference}`)),
        ].join('\n'),
      }));
      if (delivery.delivered) await this.repo.markDropNotified(candidate.requestIds);
      else this.logger.warn(`onboarding_stock_drop_notice_failed:${candidate.applicationId}:${delivery.error}`);
    }
  }

  private async notifyFilled(row: Shortfall) {
    const application = await this.applications.findById(row.applicationId);
    if (!application) return;
    await this.mailer.send({
      to: this.recipient(application),
      subject: 'Your waitlisted devices are now assigned',
      kind: 'onboarding_stock_filled',
      template: emailLayout({
        title: 'Your devices are now assigned',
        preheader: html(`${row.manufacturer} ${row.model} is back in stock and your paid devices are now assigned to you.`),
        body: [
          emailParagraph(html(`${row.manufacturer} ${row.model} is back in stock. The ${devices(row.short)} you were waiting for are now assigned to you. There is nothing more to pay.`)),
          emailMeta(html(`Application reference: ${application.reference}`)),
        ].join('\n'),
      }),
    });
  }

  private warn(step: string, error: unknown) {
    this.logger.warn(`onboarding_stock_${step}_failed:${errorMessage(error)}`);
  }
}
