import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { MailerService, type MailAttachment } from '@shared/mailer';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { invoicePdfAttachment } from '@auth/onboarding/infrastructure/documents/pdf-invoice.renderer';
import {
  BILLING_INVOICE_SUBJECT,
  BILLING_INVOICE_TEMPLATE,
} from '@auth/templates/billing-invoice.template';
import type {
  InvoiceEmail,
  InvoiceNotifier,
} from '@auth/onboarding/domain/ports/invoice-notifier.port';
import { SupportContactProvider } from '../../../../support-contact.provider';

const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
});

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

@Injectable()
export class MailerInvoiceNotifier implements InvoiceNotifier {
  private readonly logger = new Logger(MailerInvoiceNotifier.name);

  constructor(
    @Inject(MailerService) private readonly mailer: MailerService,
    @Optional() @Inject(SupportContactProvider) private readonly support?: SupportContactProvider,
  ) {}

  async sendInvoice(input: InvoiceEmail): Promise<void> {
    const attachments = await this.attachments(input);
    await this.mailer.send({
      to: input.email,
      subject: BILLING_INVOICE_SUBJECT.replace('{{invoiceNumber}}', input.invoiceNumber),
      kind: 'billing_invoice',
      template: BILLING_INVOICE_TEMPLATE,
      variables: {
        customerName: escapeHtml(input.customerName),
        invoiceNumber: input.invoiceNumber,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        totalNgn: naira.format(input.totalNgn),
        amountPaidNgn: naira.format(input.amountPaidNgn),
        outstandingNgn: naira.format(input.outstandingNgn),
        year: String(new Date().getFullYear()),
      },
      attachments,
    });
  }

  /** A PDF that fails to render must not stop the invoice email. */
  private async attachments(input: InvoiceEmail): Promise<MailAttachment[] | undefined> {
    if (!input.invoice) return undefined;
    const invoice = input.invoice;
    return orFallback(
      async () => [await invoicePdfAttachment({ invoice, today: lagosDate(new Date()), support: await this.support?.get() })],
      undefined,
      (error) => this.logger.warn(`invoice_pdf_failed:${input.invoiceNumber}:${errorMessage(error)}`),
    );
  }
}
