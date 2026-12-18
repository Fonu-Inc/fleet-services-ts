import { Inject, Injectable, Optional } from '@nestjs/common';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { INVOICE_REPOSITORY, type InvoiceRepository } from '@auth/onboarding/domain/invoice.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  type LicencePeriodRepository,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  PAYMENT_HISTORY_REPOSITORY,
  type PaymentHistoryRepository,
} from '@auth/onboarding/domain/payment-history.repository';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import {
  TENANT_SUSPENSION_REPOSITORY,
  type TenantSuspensionRepository,
} from '../../../../../tenant-suspension.repository';
import { success } from './billing-views';

export type SubscriptionActivityKind =
  | 'plan_started'
  | 'plan_changed'
  | 'renewed'
  | 'licence_ended'
  | 'invoice_issued'
  | 'payment_received'
  | 'suspended';

export type SubscriptionActivityEvent = {
  at: string;
  kind: SubscriptionActivityKind;
  planCode: string | null;
  previousPlanCode: string | null;
  reference: string | null;
  amountNgn: number | null;
};

export class InvalidActivityWindowError extends Error {}

const MAX_WINDOW_MS = 400 * 24 * 60 * 60 * 1000;

@Injectable()
export class GetTenantSubscriptionActivityUseCase {
  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(PAYMENT_HISTORY_REPOSITORY) private readonly payments: PaymentHistoryRepository,
    @Optional()
    @Inject(TENANT_SUSPENSION_REPOSITORY)
    private readonly suspensions?: TenantSuspensionRepository,
  ) {}

  async execute(tenantId: string, from: Date, to: Date) {
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) {
      throw new InvalidActivityWindowError('to must be on or after from');
    }
    if (to.getTime() - from.getTime() > MAX_WINDOW_MS) {
      throw new InvalidActivityWindowError('The window can span at most 400 days');
    }
    const within = (at: Date) => at >= from && at <= to;
    const firstDay = lagosDate(from);
    const lastDay = lagosDate(to);

    const [periods, facts, paid, suspension] = await Promise.all([
      this.periods.listByTenant(tenantId),
      this.invoices.listFactsForTenant(tenantId),
      this.payments.listPaidForTenant(tenantId),
      this.suspensions?.findOne(tenantId) ?? null,
    ]);

    const events: SubscriptionActivityEvent[] = [];
    const event = (at: Date, kind: SubscriptionActivityKind, extra: Partial<SubscriptionActivityEvent> = {}) =>
      events.push({ at: at.toISOString(), kind, planCode: null, previousPlanCode: null, reference: null, amountNgn: null, ...extra });

    const oldestFirst = [...periods].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    oldestFirst.forEach((period, index) => {
      const previous = index > 0 ? oldestFirst[index - 1] : null;
      if (within(period.createdAt)) {
        if (previous && previous.planCode !== period.planCode) {
          event(period.createdAt, 'plan_changed', { planCode: period.planCode, previousPlanCode: previous.planCode });
        } else if (period.origin === 'renewal') {
          event(period.createdAt, 'renewed', { planCode: period.planCode });
        } else if (!previous) {
          event(period.createdAt, 'plan_started', { planCode: period.planCode });
        }
      }
      if (period.status === 'ended' && period.periodEnd >= firstDay && period.periodEnd <= lastDay) {
        event(period.updatedAt, 'licence_ended', { planCode: period.planCode });
      }
    });

    facts
      .filter((fact) => within(fact.createdAt))
      .forEach((fact) => event(fact.createdAt, 'invoice_issued', { reference: fact.number, amountNgn: koboToNgn(fact.totalKobo) }));
    const paidInWindow = paid.filter((payment) => within(payment.paidAt));
    paidInWindow.forEach((payment) =>
      event(payment.paidAt, 'payment_received', { reference: payment.reference, amountNgn: koboToNgn(payment.amountKobo) }),
    );
    if (suspension && within(suspension.suspendedAt)) event(suspension.suspendedAt, 'suspended');

    events.sort((a, b) => a.at.localeCompare(b.at));
    const count = (kind: SubscriptionActivityKind) => events.filter((entry) => entry.kind === kind).length;
    return success({
      from: from.toISOString(),
      to: to.toISOString(),
      planChanges: count('plan_changed') + count('plan_started'),
      renewals: count('renewed'),
      licencesEnded: count('licence_ended'),
      invoicesIssued: count('invoice_issued'),
      paymentsReceived: paidInWindow.length,
      paidNgn: koboToNgn(paidInWindow.reduce((sum, payment) => sum + payment.amountKobo, 0)),
      suspended: !!suspension,
      events,
    });
  }
}
