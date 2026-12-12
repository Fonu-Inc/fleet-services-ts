import { emailDetails, emailLayout, emailParagraph, emailSection } from '@shared/mailer';

export const BILLING_INVOICE_SUBJECT = 'Your FleetPro invoice {{invoiceNumber}}';

export const BILLING_INVOICE_TEMPLATE = emailLayout({
  title: 'Payment Successful',
  subtitle: 'Your payment has been received and confirmed.',
  preheader: 'Thank you for your payment. Your invoice {{invoiceNumber}} is attached.',
  greeting: 'Hello {{customerName}}!',
  body: [
    emailParagraph('Your payment has been successfully received and confirmed.'),
    emailParagraph("We're now preparing your FleetPro environment and processing the next steps required to activate your fleet."),
    emailSection('Payment Invoice:', 'Your invoice {{invoiceNumber}} is attached to this email as a PDF. Keep it for your records.'),
    emailDetails([
      ['Issued', '{{issueDate}}'],
      ['Due', '{{dueDate}}'],
      ['Total', '{{totalNgn}}'],
      ['Paid', '{{amountPaidNgn}}'],
      ['Outstanding', '{{outstandingNgn}}'],
    ]),
  ].join('\n'),
});
