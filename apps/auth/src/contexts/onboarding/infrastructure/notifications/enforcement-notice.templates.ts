import { emailLayout } from '@shared/mailer';
import type { NoticeKind } from '@auth/onboarding/domain/enforcement-stage';

export type NoticeCopy = { subject: string; headline: string; paragraphs: string[]; showItems: boolean };

const PAUSE_SCOPE =
  'tracking from your devices, vehicles on the map, SIMs and public tracking links';

export const NOTICE_COPY: Record<NoticeKind, NoticeCopy> = {
  due_today: {
    subject: 'A payment is due today',
    headline: 'A payment is due today',
    paragraphs: [
      'Hello {{customerName}}, a payment of {{amountOwedNgn}} is due today ({{dueDate}}).',
      'Please pay today to avoid any interruption. If it is not paid, you have until {{graceEndsOn}} before access is paused.',
    ],
    showItems: true,
  },
  grace_daily: {
    subject: 'Your payment is overdue: {{daysLeft}} left before access is paused',
    headline: 'Your payment is overdue',
    paragraphs: [
      'Hello {{customerName}}, we have not received {{amountOwedNgn}}, which was due on {{dueDate}}.',
      `You have {{daysLeft}} left before access is paused (${PAUSE_SCOPE}).`,
    ],
    showItems: true,
  },
  final: {
    subject: 'Last reminder: your access will be paused on {{suspendOn}} unless payment is received',
    headline: 'Last reminder',
    paragraphs: [
      'Hello {{customerName}}, we have not received {{amountOwedNgn}}, which was due on {{dueDate}}.',
      `Your access will be paused on {{suspendOn}} unless payment is received. This covers ${PAUSE_SCOPE}.`,
      'Paying restores everything automatically.',
    ],
    showItems: true,
  },
  suspended: {
    subject: 'Your account is paused. Pay to restore everything automatically.',
    headline: 'Your account is paused',
    paragraphs: [
      'Hello {{customerName}}, your account is paused because {{amountOwedNgn}}, due on {{dueDate}}, was not paid.',
      'Your devices stop reporting, your vehicles and public tracking links are on hold, and your SIMs are marked as paused in FleetPro. Your team can still sign in, but every screen stays paused until you pay.',
      'Pay to restore everything automatically. No action is needed from you after payment.',
    ],
    showItems: true,
  },
  renewal_issued: {
    subject: 'Your subscription renewal invoice {{invoiceNumber}} is ready',
    headline: 'Your subscription renewal invoice is ready',
    paragraphs: [
      'Hello {{customerName}}, invoice {{invoiceNumber}} for {{amountOwedNgn}} renews your subscription.',
      'It is due on {{dueDate}}. Pay from Billing in the app by {{dueDate}}.',
      'After the due date you have {{graceDays}} before the account is paused.',
    ],
    showItems: false,
  },
  restored: {
    subject: 'Thank you, your account is fully restored',
    headline: 'Your account is fully restored',
    paragraphs: [
      'Hello {{customerName}}, thank you for your payment.',
      'Your devices, vehicles, SIMs and public tracking links are back to normal.',
    ],
    showItems: false,
  },
};

export const ENFORCEMENT_PAGE_TEMPLATE = emailLayout({
  title: '{{headline}}',
  preheader: '{{headline}}',
  body: '{{paragraphs}}\n{{itemsBlock}}\n{{payBlock}}',
});
