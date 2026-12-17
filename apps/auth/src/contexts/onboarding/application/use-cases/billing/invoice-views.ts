import {
  effectiveInvoiceStatus,
  invoiceDeviceCount,
  type InvoiceWithLines,
  type StoredInvoice,
  type StoredInvoiceLine,
} from '@auth/onboarding/domain/invoice.repository';
import type { StoredOnboardingPayment } from '@auth/onboarding/domain/onboarding-payment.repository';
import { toApiPaymentStatus } from '@auth/onboarding/domain/payment-status';
import { installationKoboOf, koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import { firstPlanLine } from './quotation-views';

export type InvoiceRenewalInfo = { isRenewal: boolean; periodEnd: string | null; deviceCount?: number };
export type InvoiceProductInfo = { productName: string | null; deviceCount: number; installationKobo: number };

const FIRST_PURCHASE: InvoiceRenewalInfo = { isRenewal: false, periodEnd: null };

export function toInvoiceRowView(
  invoice: StoredInvoice,
  quotationNumber: string | null,
  today: string,
  renewal: InvoiceRenewalInfo,
  product: InvoiceProductInfo,
) {
  return {
    id: invoice.id,
    number: invoice.number,
    quotationId: invoice.quotationId,
    quotationNumber,
    productName: product.productName,
    deviceCount: product.deviceCount,
    tenantId: invoice.tenantId,
    isRenewal: renewal.isRenewal,
    periodEnd: renewal.periodEnd,
    customerName: invoice.customerName,
    customerType: invoice.customerType,
    status: effectiveInvoiceStatus(invoice, today),
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    subtotalNgn: koboToNgn(invoice.subtotalKobo),
    discountNgn: koboToNgn(invoice.discountKobo),
    taxNgn: koboToNgn(invoice.taxKobo),
    totalNgn: koboToNgn(invoice.totalKobo),
    installationNgn: koboToNgn(product.installationKobo),
    amountPaidNgn: koboToNgn(invoice.amountPaidKobo),
    outstandingNgn: koboToNgn(Math.max(invoice.totalKobo - invoice.amountPaidKobo, 0)),
    emailedAt: invoice.emailedAt?.toISOString() ?? null,
  };
}

function toInvoiceLineView(line: StoredInvoiceLine) {
  return {
    kind: line.kind,
    name: line.name,
    description: line.description,
    quantity: line.quantity,
    unitPriceNgn: koboToNgn(line.unitPriceKobo),
    lineTotalNgn: koboToNgn(line.quantity * line.unitPriceKobo),
    validityDays: line.validityDays,
    components: line.components ?? [],
  };
}

function toAppliedPaymentView(payment: StoredOnboardingPayment) {
  return {
    reference: payment.reference,
    method: payment.method,
    amountNgn: koboToNgn(payment.amountKobo),
    paidAt: payment.paidAt?.toISOString() ?? null,
    status: toApiPaymentStatus(payment.status),
  };
}

export function toInvoiceDetailView(
  invoice: InvoiceWithLines,
  quotationNumber: string | null,
  payments: StoredOnboardingPayment[],
  today: string,
  renewal: InvoiceRenewalInfo = FIRST_PURCHASE,
) {
  const plan = firstPlanLine(invoice.lines);
  return {
    ...toInvoiceRowView(invoice, quotationNumber, today, renewal, {
      productName: plan?.name ?? null,
      deviceCount: renewal.deviceCount ?? invoiceDeviceCount(invoice.lines),
      installationKobo: installationKoboOf(invoice.lines),
    }),
    billingEmail: invoice.billingEmail,
    taxRateBp: invoice.taxRateBp,
    lines: invoice.lines.map(toInvoiceLineView),
    payments: payments.map(toAppliedPaymentView),
  };
}
