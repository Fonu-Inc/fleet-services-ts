import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { buildSetupRequestCharges, type DeviceSetupRequestCharges } from '@shared/devices';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type RenewalFactsReader,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import type { EntityManager } from '@mikro-orm/postgresql';
import { addDaysToDate, lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { toKobo } from '@auth/onboarding/domain/onboarding-order';
import { standingTerms, storedBillingCycle } from '@auth/onboarding/domain/billing-cycle';
import { installationFeesFrom, requiredInstallationFee, requiredTrackingDevicePrice } from '@auth/onboarding/application/use-cases/support/installation-fees';
import { methodFromChannel } from '@auth/onboarding/domain/payment-method';
import { INVOICE_NUMBER_ALLOCATOR, type InvoiceNumberAllocator } from '@auth/onboarding/domain/ports/invoice-number.port';
import { DeviceSetupPricingRepository } from '../../infrastructure/persistence/device-setup-pricing.repository';

export const FIRST_M2M_PLAN_REQUIRED = 'FIRST_M2M_PLAN_REQUIRED';

export type StockPurchasePayment = {
  tenantId: string;
  reference: string;
  provider: string;
  amountKobo: number;
  quantity: number;
  paidAt: Date;
  email: string;
  organisation: string;
  /** The provider's channel at settlement; null when it didn't say (demo, retries). */
  channel?: string | null;
};

export class DeviceSetupRequestUnpricedError extends Error {
  constructor(reason: string, readonly code?: string) {
    super(`This device request cannot be priced: ${reason}`);
    this.name = 'DeviceSetupRequestUnpricedError';
  }
}

/**
 * Prices extra devices: installation per device for the tenant's customer type,
 * plus the plan price once when the tenant has no paid period yet. No tax line.
 */
@Injectable()
export class DeviceSetupRequestPricingService {
  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly settings: BillingSettingsRepository,
    @Inject(INVOICE_NUMBER_ALLOCATOR) private readonly numbers: InvoiceNumberAllocator,
    @Inject(DeviceSetupPricingRepository) private readonly records: DeviceSetupPricingRepository,
  ) {}

  async chargesFor(
    tenantId: string, quantity: number, tx?: EntityManager, confirmedPlanCode?: string,
  ): Promise<DeviceSetupRequestCharges> {
    const period = await this.periods.findActiveByTenant(tenantId, lagosDate(new Date()));
    const first = !period && tx ? await this.firstPurchaseSource(tx, tenantId, confirmedPlanCode) : null;
    const planCode = period?.planCode ?? first?.plan_code;
    if (confirmedPlanCode && planCode && confirmedPlanCode !== planCode) {
      throw new DeviceSetupRequestUnpricedError('the tenant already selected a different M2M licence plan');
    }
    if (!planCode) throw new DeviceSetupRequestUnpricedError('the tenant has no active licence plan');

    const [plan, facts, stored] = await Promise.all([
      this.plans.findByCode(planCode),
      period ? this.facts.facts(tenantId, period.applicationId) : null,
      this.settings.getAll(),
    ]);
    const customerType = facts?.customerType ?? first?.customer_type;
    if (!plan || (!period && (!plan.isActive || plan.validityDays <= 0))) throw new DeviceSetupRequestUnpricedError(`licence plan ${planCode} is unavailable`);
    if (!customerType) throw new DeviceSetupRequestUnpricedError("the tenant's customer type is unknown");

    const charges = buildSetupRequestCharges({
      planCode: plan.code,
      planName: plan.name,
      quantity,
      licenceKobo: period ? 0 : toKobo(standingTerms(plan, storedBillingCycle(first?.billing_cycle)).firstPerDeviceNgn),
      devicePerDeviceKobo: toKobo(requiredTrackingDevicePrice(stored)),
      installationPerDeviceKobo: toKobo(requiredInstallationFee(customerType, installationFeesFrom(stored))),
    });
    if (!(charges.totalKobo > 0)) throw new DeviceSetupRequestUnpricedError('the prices come to nothing');
    return charges;
  }
  async firstPurchaseSource(tx: EntityManager, tenantId: string, confirmedPlanCode?: string) {
    if (await this.records.firstPurchaseBlocked(tx, tenantId)) return null;

    const application = await this.records.fleetReadyApplication(tx, tenantId);
    if (application) return application;

    const legacy = await this.records.legacyOnboarding(tx, tenantId);
    if (!legacy || legacy.plan_code) return legacy ?? null;
    if (!confirmedPlanCode) throw new DeviceSetupRequestUnpricedError('confirm the tenant’s first M2M plan before approval', FIRST_M2M_PLAN_REQUIRED);
    const plan = await this.plans.findByCode(confirmedPlanCode);
    if (!plan?.isActive) throw new DeviceSetupRequestUnpricedError('select an available M2M licence plan');
    await this.records.setLegacyPlan(tx, legacy.id, plan.code);
    return { ...legacy, plan_code: plan.code };
  }

  /**
   * Paid invoice and payment row for a tenant stock purchase, so it shows under
   * Invoices and Payments. Same transaction as the offer payment, before activation.
   */
  async recordStockPurchase(tx: EntityManager, p: StockPurchasePayment) {
    if (await this.records.paymentRecorded(tx, p.reference)) return;
    const today = lagosDate(p.paidAt);
    const period = await this.periods.findActiveByTenant(p.tenantId, today);
    const first = period ? null : await this.firstPurchaseSource(tx, p.tenantId);
    const applicationId = period?.applicationId ?? first?.id;
    const facts = period ? await this.facts.facts(p.tenantId, period.applicationId) : null;
    const customerType = facts?.customerType ?? first?.customer_type;
    if (!applicationId || !customerType) return;
    const charges = await this.chargesFor(p.tenantId, p.quantity, tx);
    const plan = await this.plans.findByCode(charges.planCode);
    const validityDays = plan ? standingTerms(plan, storedBillingCycle(facts?.billingCycle ?? first?.billing_cycle)).validityDays : null;
    const licence = charges.lines.find((l) => l.kind === 'licence');
    const planLine = { kind: 'plan', planCode: charges.planCode, name: charges.planName, quantity: 1, validityDays };
    const device = { kind: 'tracking_device', planCode: null, name: 'Tracking device', validityDays: null };
    const installation = { kind: 'installation', planCode: null, name: 'Installation', validityDays: null };
    const unit = (kind: string) => charges.lines.find((l) => l.kind === kind)?.unitPriceKobo ?? 0;
    // The price can move between approval and payment; the invoice states what was paid.
    const lines = charges.totalKobo === p.amountKobo
      ? [
        ...(licence ? [{ ...planLine, unitKobo: licence.unitPriceKobo }] : []),
        ...(unit('device') > 0 ? [{ ...device, quantity: p.quantity, unitKobo: unit('device') }] : []),
        { ...installation, quantity: p.quantity, unitKobo: unit('installation') },
      ]
      : [licence ? { ...planLine, unitKobo: p.amountKobo } : { ...device, name: 'Tracking devices and installation', quantity: 1, unitKobo: p.amountKobo }];
    const number = await this.numbers.next(p.paidAt);
    const invoiceId = randomUUID();
    const email = facts?.billingEmail ?? p.email;
    const customerName = facts?.customerName ?? p.organisation;
    await this.records.insertPaidInvoice(tx, {
      id: invoiceId, number: number.number, prefix: number.prefix, year: number.year, sequence: number.sequence, applicationId, tenantId: p.tenantId,
      customerName, customerType, email, issueDate: today, amountKobo: p.amountKobo,
    });
    for (const [position, line] of lines.entries()) {
      await this.records.insertInvoiceLine(tx, randomUUID(), invoiceId, position, line);
    }
    await this.records.insertPaidPayment(tx, randomUUID(), {
      applicationId, tenantId: p.tenantId, reference: p.reference, provider: p.provider, amountKobo: p.amountKobo, email, planCode: charges.planCode,
      quantity: p.quantity, invoiceId, customerName, paidAt: p.paidAt, method: methodFromChannel(p.channel) ?? 'other',
    });
  }

  /** Called in the offer payment transaction, never during approval or checkout preview. */
  async activateFirstStockPurchase(tx: EntityManager, tenantId: string, quantity: number, paidAt: Date) {
    const start = lagosDate(paidAt);
    const active = await this.records.lockActivePeriod(tx, tenantId, start);
    if (active) {
      // Stock offer payment is idempotent; each paid batch adds only its purchased units.
      await this.records.addPeriodDevices(tx, active.id, quantity);
      return;
    }
    const source = await this.firstPurchaseSource(tx, tenantId);
    if (!source) return;
    const plan = await this.plans.findByCode(source.plan_code);
    if (!plan || plan.validityDays <= 0) throw new DeviceSetupRequestUnpricedError('the M2M licence validity is unavailable');
    const { validityDays } = standingTerms(plan, storedBillingCycle(source.billing_cycle));
    await this.records.insertPeriod(tx, { tenantId, applicationId: source.id, planCode: plan.code, quantity, start, end: addDaysToDate(start, validityDays), paidAt });
  }
}
