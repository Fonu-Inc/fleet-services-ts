import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { BillingConflictError, BillingNotFoundError } from '@auth/onboarding/domain/billing-errors';
import { standingTerms, storedBillingCycle } from '@auth/onboarding/domain/billing-cycle';
import { addDaysToDate, lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { toKobo } from '@auth/onboarding/domain/onboarding-order';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import type { BillingActor } from '@auth/onboarding/domain/ports/billing-audit.port';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import { INVOICE_NUMBER_ALLOCATOR, type InvoiceNumberAllocator } from '@auth/onboarding/domain/ports/invoice-number.port';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../../payments';
import { DeviceSetupPricingRepository } from '../../infrastructure/persistence/device-setup-pricing.repository';
import { SubscriptionNoticeService } from '../../../../subscription-notice.service';
import { DeviceSetupRequestPricingService } from './device-setup-request-pricing.service';

export type LicenceQuote = {
  planCode: string;
  planName: string;
  amountKobo: number;
  amountNgn: number;
  deviceCount: number;
  validityDays: number;
  /** False while only the payment stub is wired; a real gateway checkout replaces it later. */
  payable: boolean;
};

/** A never-licensed customer buys its first licence on its own, without ordering a device. */
@Injectable()
export class LicencePurchaseService {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DeviceSetupRequestPricingService) private readonly pricing: DeviceSetupRequestPricingService,
    @Inject(DeviceSetupPricingRepository) private readonly records: DeviceSetupPricingRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(INVOICE_NUMBER_ALLOCATOR) private readonly numbers: InvoiceNumberAllocator,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Optional() @Inject(SubscriptionNoticeService) private readonly receipts?: SubscriptionNoticeService,
  ) {}

  /** Null when the tenant already holds a paid licence or has nothing to buy one against. */
  async quote(tenantId: string): Promise<LicenceQuote | null> {
    if (this.config.persistence.backend === 'in-memory') return null;
    const em = (await getAuthOrm(this.config.db)).em.fork();
    return this.price(em, tenantId);
  }

  async pay(actor: BillingActor, reviewedAmountKobo: unknown, now = new Date()) {
    if (!this.gateway.demo) throw new ServiceUnavailableException('Card payment for a licence on its own is not available yet');
    if (this.config.persistence.backend === 'in-memory') throw new BillingNotFoundError('No licence to buy');
    const em = (await getAuthOrm(this.config.db)).em.fork();
    const paid = await em.transactional(async (tx) => {
      await this.records.lockLicencePurchase(tx, actor.tenantId);
      const quote = await this.price(tx, actor.tenantId);
      if (!quote) throw new BillingConflictError('This account already has a licence');
      if (reviewedAmountKobo !== quote.amountKobo) throw new BillingConflictError('The licence price changed. Review it before paying.');
      const source = (await this.pricing.firstPurchaseSource(tx, actor.tenantId))!;
      const contact = await this.records.customerContact(tx, actor.tenantId);
      const email = contact.email ?? actor.email ?? '';
      const customerName = contact.name ?? actor.name;
      const today = lagosDate(now);
      const number = await this.numbers.next(now);
      const invoiceId = randomUUID();
      await this.records.insertPaidInvoice(tx, {
        id: invoiceId, number: number.number, prefix: number.prefix, year: number.year, sequence: number.sequence,
        applicationId: source.id, tenantId: actor.tenantId, customerName, customerType: source.customer_type, email,
        issueDate: today, amountKobo: quote.amountKobo,
      });
      await this.records.insertInvoiceLine(tx, randomUUID(), invoiceId, 0, {
        kind: 'plan', planCode: quote.planCode, name: quote.planName, quantity: 1, unitKobo: quote.amountKobo, validityDays: quote.validityDays,
      });
      await this.records.insertPaidPayment(tx, randomUUID(), {
        applicationId: source.id, tenantId: actor.tenantId, reference: `LIC-${number.year}-${String(number.sequence).padStart(4, '0')}`, provider: 'demo',
        amountKobo: quote.amountKobo, email, planCode: quote.planCode, quantity: quote.deviceCount, invoiceId, customerName,
        paidAt: now, method: 'card', note: 'Licence payment',
      });
      const periodEnd = addDaysToDate(today, quote.validityDays);
      await this.records.insertPeriod(tx, {
        tenantId: actor.tenantId, applicationId: source.id, planCode: quote.planCode, quantity: quote.deviceCount,
        start: today, end: periodEnd, paidAt: now,
      });
      return {
        result: { paid: true, invoiceId, periodStart: today, periodEnd },
        period: {
          tenantId: actor.tenantId, applicationId: source.id, planCode: quote.planCode, deviceCount: quote.deviceCount,
          periodStart: today, periodEnd,
        },
      };
    });
    await this.receipts?.licenceActivated(paid.period);
    return paid.result;
  }

  private async price(em: EntityManager, tenantId: string): Promise<LicenceQuote | null> {
    const source = await this.pricing.firstPurchaseSource(em, tenantId).catch(() => null);
    if (!source?.plan_code) return null;
    const plan = await this.plans.findByCode(source.plan_code);
    if (!plan?.isActive || plan.validityDays <= 0) return null;
    const terms = standingTerms(plan, storedBillingCycle(source.billing_cycle));
    const amountKobo = toKobo(terms.firstPerDeviceNgn);
    if (!(amountKobo > 0)) return null;
    return {
      planCode: plan.code,
      planName: plan.name,
      amountKobo,
      amountNgn: koboToNgn(amountKobo),
      deviceCount: Math.max(1, await this.records.fleetDeviceCount(em, tenantId)),
      validityDays: terms.validityDays,
      payable: this.gateway.demo === true,
    };
  }
}
