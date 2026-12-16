import { Inject, Injectable, Logger } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { BillingNotFoundError, BillingValidationError } from '@auth/onboarding/domain/billing-errors';
import { standingTerms } from '@auth/onboarding/domain/billing-cycle';
import { daysBetween } from '@auth/onboarding/domain/enforcement-stage';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import {
  INVOICE_REPOSITORY,
  outstandingKobo,
  type InvoiceRepository,
  type InvoiceWithLines,
} from '@auth/onboarding/domain/invoice.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type RenewalFactsReader,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
  type StoredM2mLicensePlan,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import { RenewalInsufficientBalanceError } from '@auth/onboarding/domain/renewal-errors';
import {
  FINAL_REMINDER_OFFSET,
  GRACE_NOTICE_DAYS,
  LICENCE_GRACE_DAYS,
  PRICE_DEMOTION_REASON,
  autoRenewDue,
  expiryTiming,
  graceNoticeDay,
  priceAcceptDeadline,
  priceAcceptOverdue,
  priceChangeAction,
  reminderOffset,
  signerNameAccepted,
} from '@auth/onboarding/domain/subscription-lifecycle';
import { success } from '@auth/onboarding/application/use-cases/billing/billing-views';
import { PayRenewalFromWalletUseCase } from '@auth/onboarding/application/use-cases/billing/pay-renewal.use-cases';
import type { BillingActor } from '@auth/onboarding/domain/ports/billing-audit.port';
import { ARREARS_REPOSITORY, type ArrearsRepository } from './arrears.repository';
import { EnforcementAudit } from './enforcement-audit';
import { EnforcementNoticeService } from './enforcement-notice.service';
import { EnforcementRestoreService } from './enforcement-restore.service';
import {
  ENFORCEMENT_SETTINGS_REPOSITORY,
  type EnforcementSettingsRepository,
} from './enforcement-settings.repository';
import {
  SUBSCRIPTION_LIFECYCLE_REPOSITORY,
  type StoredTenantPriceChange,
  type SubscriptionLifecycleRepository,
} from './subscription-lifecycle.repository';
import { SubscriptionNoticeService } from './subscription-notice.service';
import { TENANT_SUSPENSION_REPOSITORY, type TenantSuspensionRepository } from './tenant-suspension.repository';
import { SYSTEM_ENFORCEMENT_ACTOR, TenantSuspensionService } from './tenant-suspension.service';
import { TENANT_WALLET_REPOSITORY, type TenantWalletRepository } from './tenant-wallet.repository';
import { errorMessage, orFallback } from '@shared/errors';

export type LifecycleRunSummary = { autoRenewed: number; reminded: number; graceNotices: number; demoted: number };


const CARD_CHECKOUT_HOLD_MS = 2 * 60 * 60 * 1000;

@Injectable()
export class SubscriptionLifecycleService {
  private readonly logger = new Logger(SubscriptionLifecycleService.name);

  constructor(
    @Inject(SUBSCRIPTION_LIFECYCLE_REPOSITORY) private readonly lifecycle: SubscriptionLifecycleRepository,
    @Inject(SubscriptionNoticeService) private readonly mail: SubscriptionNoticeService,
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments: OnboardingPaymentRepository,
    @Inject(TENANT_WALLET_REPOSITORY) private readonly wallet: TenantWalletRepository,
    @Inject(PayRenewalFromWalletUseCase) private readonly payFromWallet: PayRenewalFromWalletUseCase,
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(EnforcementNoticeService) private readonly notices: EnforcementNoticeService,
    @Inject(TenantSuspensionService) private readonly suspension: TenantSuspensionService,
    @Inject(TENANT_SUSPENSION_REPOSITORY) private readonly suspensions: TenantSuspensionRepository,
    @Inject(EnforcementRestoreService) private readonly restore: EnforcementRestoreService,
    @Inject(ARREARS_REPOSITORY) private readonly arrears: ArrearsRepository,
    @Inject(ENFORCEMENT_SETTINGS_REPOSITORY) private readonly settings: EnforcementSettingsRepository,
    @Inject(EnforcementAudit) private readonly audit: EnforcementAudit,
  ) {}

  async run(now: Date = new Date()): Promise<LifecycleRunSummary> {
    const today = lagosDate(now);
    const autoRenewed = await this.step('auto_renew', () => this.autoRenew(today, now));
    const graceNotices = await this.step('grace', () => this.expiryGrace(today));
    const reminded = await this.step('reminders', () => this.reminders(today));
    const demoted = await this.step('price_deadlines', () => this.priceDeadlines(today, now));
    return { autoRenewed, reminded, graceNotices, demoted };
  }

  async autoRenew(today: string, now: Date): Promise<number> {
    let paid = 0;
    for (const invoice of await this.invoices.listOpenRenewals()) {
      const tenantId = invoice.tenantId;
      if (!tenantId || !autoRenewDue(invoice.dueDate, today)) continue;
      try {
        if (!(await this.lifecycle.autoRenew(tenantId))) continue;
        if (await this.hasCardCheckout(invoice)) continue;
        const owed = outstandingKobo(invoice);
        const balance = (await this.wallet.findByTenantId(tenantId))?.balanceKobo ?? 0;
        if (balance < owed) {
          await this.mail.autoRenewFailed({ tenantId, invoiceId: invoice.id, invoiceNumber: invoice.number, owedKobo: owed, balanceKobo: balance });
          continue;
        }
        await this.payFromWallet.execute(tenantId, invoice.id, now);
        paid += 1;
      } catch (error) {
        if (error instanceof RenewalInsufficientBalanceError) {
          const owed = outstandingKobo(invoice);
          await this.mail.autoRenewFailed({ tenantId, invoiceId: invoice.id, invoiceNumber: invoice.number, owedKobo: owed, balanceKobo: Math.max(owed - error.shortfallKobo, 0) });
          continue;
        }
        this.logger.error(`auto_renew_failed:${invoice.number}:${errorMessage(error)}`);
      }
    }
    return paid;
  }

  async expiryGrace(today: string): Promise<number> {
    let sent = 0;
    const { paused } = await this.settings.get();
    for (const invoice of await this.invoices.listOpenRenewals()) {
      const tenantId = invoice.tenantId;
      if (!tenantId) continue;
      const timing = expiryTiming(invoice.dueDate, today);
      try {
        const noticeDay = graceNoticeDay(invoice.dueDate, today);
        if (noticeDay !== null) {
          const outcome = await this.notices.sendScheduled({
            tenantId,
            kind: noticeDay === GRACE_NOTICE_DAYS[GRACE_NOTICE_DAYS.length - 1] ? 'final' : 'grace_daily',
            unpaidSince: invoice.dueDate,
            graceEndsOn: timing.graceEndsOn,
            graceDays: LICENCE_GRACE_DAYS,
            owedKobo: outstandingKobo(invoice),
            daysLeft: (timing.graceDaysLeft ?? 0) + 1,
            today,
          });
          if (outcome === 'sent') sent += 1;
        } else if (timing.stage === 'past_grace' && !paused) {
          await this.demoteForExpiry(tenantId, invoice);
        }
      } catch (error) {
        this.logger.error(`licence_grace_failed:${invoice.number}:${errorMessage(error)}`);
      }
    }
    return sent;
  }

  async reminders(today: string): Promise<number> {
    let sent = 0;
    for (const tenantId of (await this.periods.currentPlanCodes()).keys()) {
      if (tenantId === SYSTEM_TENANT_ID) continue;
      try {
        const period = await this.periods.findActiveByTenant(tenantId, today);
        const offset = period ? reminderOffset(period.periodEnd, today) : null;
        if (!period || offset === null) continue;
        const facts = await this.facts.facts(tenantId, period.applicationId);
        if (!facts || facts.terminated) continue;
        const invoice = offset === FINAL_REMINDER_OFFSET && period.renewalInvoiceId
          ? await this.invoices.findById(period.renewalInvoiceId)
          : null;
        const outcome = await this.mail.reminder({
          tenantId,
          periodEnd: period.periodEnd,
          offset,
          daysLeft: daysBetween(today, period.periodEnd),
          autoRenew: await this.lifecycle.autoRenew(tenantId),
          invoice,
        });
        if (outcome === 'sent') sent += 1;
      } catch (error) {
        this.logger.error(`renewal_reminder_failed:${tenantId}:${errorMessage(error)}`);
      }
    }
    return sent;
  }

  async priceDeadlines(today: string, now: Date): Promise<number> {
    if ((await this.settings.get()).paused) return 0;
    let demoted = 0;
    for (const change of await this.lifecycle.listPendingPriceChanges()) {
      if (change.demotedAt || !priceAcceptOverdue(change.deadline, today)) continue;
      try {
        if (!(await this.suspensions.findOne(change.tenantId))) {
          await this.suspension.suspend(change.tenantId, {
            cause: 'non_payment',
            reason: `${PRICE_DEMOTION_REASON} by ${change.deadline}`,
            actor: SYSTEM_ENFORCEMENT_ACTOR,
          });
        }
        await this.lifecycle.markDemoted(change.id, now);
        await this.mail.priceDemoted(change, await this.planName(change.planCode));
        demoted += 1;
      } catch (error) {
        this.logger.error(`price_demotion_failed:${change.tenantId}:${errorMessage(error)}`);
      }
    }
    return demoted;
  }

  /** Called after an admin edits a plan's prices: increases wait for each tenant's acceptance, decreases apply at once. */
  async onPlanRepriced(before: StoredM2mLicensePlan, after: StoredM2mLicensePlan, now: Date = new Date()): Promise<void> {
    const [planCodes, cycles] = await Promise.all([this.periods.currentPlanCodes(), this.periods.currentBillingCycles()]);
    const today = lagosDate(now);
    for (const [tenantId, planCode] of planCodes) {
      if (planCode !== after.code || tenantId === SYSTEM_TENANT_ID) continue;
      try {
        const cycle = cycles.get(tenantId) ?? 'annual';
        const oldNgn = standingTerms(before, cycle).renewalPerDeviceNgn;
        const newNgn = standingTerms(after, cycle).renewalPerDeviceNgn;
        if (oldNgn === newNgn) continue;
        const pending = await this.lifecycle.pendingPriceChange(tenantId, planCode);
        const agreed = pending?.oldPerDeviceNgn ?? oldNgn;
        if (priceChangeAction(agreed, newNgn) === 'apply') {
          if (pending) await this.lifecycle.withdrawPriceChange(pending.id);
          continue;
        }
        const change = await this.lifecycle.savePendingPriceChange({
          tenantId,
          planCode,
          billingCycle: cycle,
          oldPerDeviceNgn: agreed,
          newPerDeviceNgn: newNgn,
          deadline: priceAcceptDeadline(today),
        });
        await this.mail.priceIncrease(change, after.name);
      } catch (error) {
        this.logger.error(`price_change_record_failed:${tenantId}:${errorMessage(error)}`);
      }
    }
  }

  async getAutoRenew(tenantId: string) {
    return success({ autoRenew: await this.lifecycle.autoRenew(tenantId) });
  }

  async setAutoRenew(actor: BillingActor, value: unknown) {
    if (typeof value !== 'boolean') throw new BillingValidationError('autoRenew', 'autoRenew must be true or false');
    await this.lifecycle.setAutoRenew(actor.tenantId, value, actor.userId);
    return success({ autoRenew: value }, value ? 'Auto-renew turned on' : 'Auto-renew turned off');
  }

  async listPriceChanges(tenantId: string) {
    const changes = await this.lifecycle.listPendingPriceChanges(tenantId);
    return success(await Promise.all(changes.map((change) => this.view(change))));
  }

  async acceptPriceChange(actor: BillingActor, id: string, signerName: unknown, ip: string | null, now = new Date()) {
    const fullName = actor.name.includes('@') ? null : actor.name;
    if (!signerNameAccepted(signerName, fullName)) {
      throw new BillingValidationError('signerName', 'Type your full name exactly as it appears on your profile to accept');
    }
    const accepted = await this.lifecycle.acceptPriceChange(actor.tenantId, id, {
      name: signerName.trim().replace(/\s+/g, ' '),
      userId: actor.userId,
      ip,
      at: now,
    });
    if (!accepted) throw new BillingNotFoundError('Price change not found or already accepted');
    await this.liftPriceDemotion(actor.tenantId, lagosDate(now));
    return success(await this.view(accepted), 'New price accepted');
  }

  private async liftPriceDemotion(tenantId: string, today: string): Promise<void> {
    await orFallback(async () => {
      const stored = await this.suspensions.findOne(tenantId);
      if (!stored || stored.cause !== 'non_payment') return;
      if (await this.lifecycle.hasOverduePriceChange(tenantId, today)) return;
      const overdue = (await this.arrears.openItems(tenantId)).some((item) => item.dueDate < today);
      if (!stored.reason.startsWith(PRICE_DEMOTION_REASON) || overdue) {
        await this.restore.restoreIfClear(tenantId, 'subscription');
        return;
      }
      const result = await this.suspension.restore(tenantId, { cause: 'non_payment', actor: SYSTEM_ENFORCEMENT_ACTOR });
      if (result.restored) await this.restore.announce(stored, result.counts, 'subscription');
    }, undefined, (error) => {
      this.logger.error(`price_demotion_lift_failed:${tenantId}:${errorMessage(error)}`);
    });
  }

  private async demoteForExpiry(tenantId: string, invoice: InvoiceWithLines): Promise<void> {
    if (await this.suspensions.findOne(tenantId)) return;
    const reason = `Licence expired on ${invoice.dueDate} and was not renewed within ${LICENCE_GRACE_DAYS} days`;
    const result = await this.suspension.suspend(tenantId, {
      cause: 'non_payment',
      reason,
      actor: SYSTEM_ENFORCEMENT_ACTOR,
      unpaidSince: invoice.dueDate,
      graceDays: LICENCE_GRACE_DAYS,
    });
    const stored = await this.suspensions.findOne(tenantId);
    if (result.busy || !stored || stored.suspendedBy !== SYSTEM_ENFORCEMENT_ACTOR.id) return;
    await this.audit.autoSuspended({
      tenantId,
      tenantName: invoice.customerName,
      reason,
      unpaidSince: invoice.dueDate,
      graceDays: LICENCE_GRACE_DAYS,
      owedNgn: koboToNgn(outstandingKobo(invoice)),
      counts: result.counts,
      cascadeStatus: result.status === 'complete' ? 'complete' : stored.cascadeStatus,
    });
    await this.notices.sendSuspended({
      tenantId,
      suspendedAt: stored.suspendedAt,
      unpaidSince: invoice.dueDate,
      graceDays: LICENCE_GRACE_DAYS,
    });
  }

  // An abandoned checkout never sends a webhook, so only a recent one holds off the wallet.
  private async hasCardCheckout(invoice: InvoiceWithLines): Promise<boolean> {
    const rows = await this.payments.findByInvoiceId(invoice.id);
    const recent = Date.now() - CARD_CHECKOUT_HOLD_MS;
    return rows.some((row) => row.status === 'pending' && row.provider !== 'wallet' && new Date(row.createdAt).getTime() > recent);
  }

  private async view(change: StoredTenantPriceChange) {
    return {
      id: change.id,
      planCode: change.planCode,
      planName: await this.planName(change.planCode),
      billingCycle: change.billingCycle,
      oldPerDeviceNgn: change.oldPerDeviceNgn,
      newPerDeviceNgn: change.newPerDeviceNgn,
      status: change.status,
      deadline: change.deadline,
      demoted: change.demotedAt !== null,
      acceptedAt: change.acceptedAt?.toISOString() ?? null,
      signerName: change.signerName,
    };
  }

  private async planName(code: string): Promise<string> {
    return (await this.plans.findByCode(code))?.name ?? code;
  }

  private async step(name: string, work: () => Promise<number>): Promise<number> {
    return orFallback(work, 0, (error) => {
      this.logger.error(`lifecycle_${name}_failed:${errorMessage(error)}`);
    });
  }
}
