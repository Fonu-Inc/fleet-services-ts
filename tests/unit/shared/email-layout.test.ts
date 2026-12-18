import { describe, expect, it } from 'vitest';
import { DEFAULT_EMAIL_ASSET_BASE_URL, emailCode, emailLayout, MailerService, renderTemplate, SUPPORT_EMAIL } from '@shared/mailer';
import { BILLING_INVOICE_TEMPLATE } from '../../../apps/auth/src/templates/billing-invoice.template';
import { FORGOT_PASSWORD_EMAIL_TEMPLATE } from '../../../apps/auth/src/templates/forgot-password.template';
import { INVITE_USER_TEMPLATE } from '../../../apps/auth/src/templates/invite-user.template';
import { ONBOARDING_VERIFICATION_CODE_TEMPLATE } from '../../../apps/auth/src/templates/onboarding-verification-code.template';
import { VERIFY_EMAIL_TEMPLATE } from '../../../apps/auth/src/templates/verify-email.template';
import {
  APPLICATION_CHANGES_REQUESTED_TEMPLATE,
  APPLICATION_PAYMENT_OPEN_TEMPLATE,
  APPLICATION_PAYMENT_REFUNDED_TEMPLATE,
  APPLICATION_REJECTED_TEMPLATE,
  APPLICATION_RESUME_TEMPLATE,
  APPLICATION_UNPAID_REMOVAL_TEMPLATE,
  NEW_APPLICATION_ALERT_TEMPLATE,
} from '../../../apps/auth/src/templates/onboarding-application-decision.template';
import { ENFORCEMENT_PAGE_TEMPLATE } from '../../../apps/auth/src/contexts/onboarding/infrastructure/notifications/enforcement-notice.templates';
import { STOCK_AVAILABLE_TEMPLATE } from '../../../apps/auth/src/contexts/onboarding/infrastructure/sweeps/device-allocation-sweep.service';
import { DIGEST_TEMPLATE } from '../../../apps/auth/src/email-digest.service';
import { CONTACT_ENQUIRY_TEMPLATE } from '../../../apps/auth/src/contact-enquiry';
import { MAINTENANCE_REMINDER_TEMPLATE } from '../../../apps/fleet/src/maintenance-reminder.service';
import { COMPLIANCE_REMINDER_TEMPLATE } from '../../../apps/fleet/src/compliance-reminder-send.service';
import { LICENCE_REMINDER_TEMPLATE } from '../../../apps/fleet/src/driver-licence-reminders.service';

const year = { year: '2026' };
const link = { organizationName: 'Acme', reference: 'APP-1', stockDisclosure: '', resumeLink: 'https://app.test/apply', ...year };

const cases: Array<[string, string, Record<string, string>]> = [
  ['billing invoice', BILLING_INVOICE_TEMPLATE, { customerName: 'Acme', invoiceNumber: 'INV-1', issueDate: 'd', dueDate: 'd', totalNgn: '1', amountPaidNgn: '1', outstandingNgn: '0', ...year }],
  ['forgot password', FORGOT_PASSWORD_EMAIL_TEMPLATE, { resetLink: 'https://app.test/reset', ...year }],
  ['invite user', INVITE_USER_TEMPLATE, { role: 'Fleet Manager', inviteLink: 'https://app.test/invite', ...year }],
  ['verification code', ONBOARDING_VERIFICATION_CODE_TEMPLATE, { code: '123456', organizationName: 'Acme', expiry: 'ten minutes', ...year }],
  ['verify email', VERIFY_EMAIL_TEMPLATE, { firstName: 'Ada', email: 'ada@acme.test', verificationLink: 'https://app.test/verify', ...year }],
  ['application rejected', APPLICATION_REJECTED_TEMPLATE, { organizationName: 'Acme', reference: 'APP-1', reason: 'r', applyLink: 'https://app.test/apply', ...year }],
  ['changes requested', APPLICATION_CHANGES_REQUESTED_TEMPLATE, { organizationName: 'Acme', reference: 'APP-1', reason: 'r', resumeLink: 'https://app.test/apply', ...year }],
  ['resume link', APPLICATION_RESUME_TEMPLATE, link],
  ['payment open', APPLICATION_PAYMENT_OPEN_TEMPLATE, link],
  ['payment refunded', APPLICATION_PAYMENT_REFUNDED_TEMPLATE, link],
  ['unpaid removal', APPLICATION_UNPAID_REMOVAL_TEMPLATE, { ...link, removalDate: '2026-12-31' }],
  ['new application alert', NEW_APPLICATION_ALERT_TEMPLATE, { organizationName: 'Acme', reference: 'APP-1', applicantType: 'enterprise', vehicleCount: '2', deviceCount: '2', automatedOutcome: 'passed', ...year }],
  ['enforcement notice', ENFORCEMENT_PAGE_TEMPLATE, { headline: 'h', paragraphs: '<p>p</p>', itemsBlock: '', payBlock: '', supportEmail: SUPPORT_EMAIL, ...year }],
  ['stock available', STOCK_AVAILABLE_TEMPLATE, { quantity: '2', reference: 'APP-1' }],
  ['activity digest', DIGEST_TEMPLATE, { day: '2026-12-11', total: '3', rows: '<tr><td>a</td></tr>' }],
  ['contact enquiry', CONTACT_ENQUIRY_TEMPLATE, { companyName: 'Acme', contactName: 'Ada', businessEmail: 'ada@acme.test', message: 'hi' }],
  ['maintenance reminder', MAINTENANCE_REMINDER_TEMPLATE, { leadDays: '7', dueCount: '1', rows: '<tr><td>a</td></tr>', ...year }],
  ['compliance reminder', COMPLIANCE_REMINDER_TEMPLATE, { leadDays: '7', dueCount: '1', rows: '<tr><td>a</td></tr>', ...year }],
  ['licence reminder', LICENCE_REMINDER_TEMPLATE, { driverName: 'Ada', licenseNumber: 'L1', when: 'expires on 2026-12-31', ...year }],
];

describe('email layout', () => {
  it.each(cases)('%s renders inside the shared layout with every placeholder filled', (_name, template, variables) => {
    const html = renderTemplate(template, variables);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain(`src="${DEFAULT_EMAIL_ASSET_BASE_URL}/fleetpro-lockup@2x.png"`);
    expect(html).toContain('alt="FleetPro"');
    expect(html).toContain('Need Help?');
    expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
    expect(html).not.toMatch(/\{\{/);
  });

  it('uses the admin-set support email in the layout at send time', async () => {
    const sent: Array<{ body: string }> = [];
    const mailer = new MailerService({ send: async (m: { body: string }) => { sent.push(m); } } as never);
    mailer.useSupportContacts({ supportEmail: async () => 'help@ops.test' });
    await mailer.send({ to: 'a@b.test', subject: 'S', template: APPLICATION_REJECTED_TEMPLATE, variables: { organizationName: 'Acme', reference: 'APP-1', reason: 'r', applyLink: 'https://app.test/apply', ...year } });
    expect(sent[0].body).toContain('mailto:help@ops.test');
    expect(sent[0].body).not.toContain(SUPPORT_EMAIL);
    expect(sent[0].body).not.toMatch(/\{\{/);
  });

  it('falls back to the default support email when the admin one cannot be read', async () => {
    const sent: Array<{ body: string }> = [];
    const mailer = new MailerService({ send: async (m: { body: string }) => { sent.push(m); } } as never);
    mailer.useSupportContacts({ supportEmail: async () => { throw new Error('down'); } });
    await mailer.send({ to: 'a@b.test', subject: 'S', template: emailLayout({ title: 'T', body: 'B' }) });
    expect(sent[0].body).toContain(`mailto:${SUPPORT_EMAIL}`);
  });

  it('drops the sign-off for internal mail', () => {
    const html = emailLayout({ title: 'T', body: 'B', support: false, thanks: false, signOff: false });
    expect(html).not.toContain('Best regards');
    expect(html).not.toContain('Thank you for choosing');
  });

  it('says the invoice is attached instead of offering a download', () => {
    expect(BILLING_INVOICE_TEMPLATE).toContain('attached to this email as a PDF');
    expect(BILLING_INVOICE_TEMPLATE).not.toContain('Download');
  });

  it('shows the logo as a sized PNG, never an emoji, SVG or data URI', () => {
    const html = emailLayout({ title: 'T', body: 'B' });
    expect(html).toMatch(/<img src="https:\/\/[^"]+\/fleetpro-lockup@2x\.png" width="196" height="49" alt="FleetPro"/);
    expect(html).toMatch(/<img src="https:\/\/[^"]+\/fleetpro-lockup@2x\.png" width="150" height="38" alt="FleetPro"/);
    expect(html).not.toContain('&#128666;');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('data:image');
  });

  it('takes the image host from EMAIL_ASSET_BASE_URL', () => {
    const previous = process.env.EMAIL_ASSET_BASE_URL;
    process.env.EMAIL_ASSET_BASE_URL = 'https://cdn.example.test/mail/';
    try {
      expect(emailLayout({ title: 'T', body: 'B' })).toContain('src="https://cdn.example.test/mail/fleetpro-lockup@2x.png"');
    } finally {
      if (previous === undefined) delete process.env.EMAIL_ASSET_BASE_URL;
      else process.env.EMAIL_ASSET_BASE_URL = previous;
    }
  });

  it('renders the code as one plain string without letter spacing', () => {
    const html = emailCode('983248', 'caption');
    expect(html).toContain('>983248</td>');
    expect(html).not.toContain('letter-spacing');
  });
});
