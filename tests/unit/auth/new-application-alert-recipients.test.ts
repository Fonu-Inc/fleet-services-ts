import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { Role } from '@shared/rbac';
import type { StoredUser } from '@auth/session/domain/ports/user-repository.port';
import {
  MailerOnboardingAdminNotifier,
  newApplicationAlertRecipients,
} from '@auth/onboarding/infrastructure/notifications/mailer-onboarding-admin.notifier';

let seq = 0;
const user = (email: string, role: string, extra: Partial<StoredUser> = {}): StoredUser => ({
  id: `u${++seq}`,
  email,
  passwordHash: 'x',
  role,
  tenantId: SYSTEM_TENANT_ID,
  accountStatus: 'enabled',
  ...extra,
});

const systemTenant = [
  user('ops@fonu.test', Role.SUPER_ADMIN),
  user('OPS@fonu.test', Role.SYSTEM_ADMIN),
  user('platform@fonu.test', Role.PLATFORM_ADMIN),
  user('ops+csp@fonu.test', Role.CUSTOMER_SUPPORT_PARTNER),
  user('ops+installer@fonu.test', Role.INSTALLER),
  user('dp-acme@fonu.test', Role.DEVICE_PARTNER),
  user('om@fonu.test', Role.ORDER_MANAGER),
  user('gov@fonu.test', Role.GOVERNANCE_OFFICER),
  user('gone@fonu.test', Role.SUPER_ADMIN, { accountStatus: 'disabled' }),
  user('tenant@carrier.test', Role.SUPER_ADMIN, { tenantId: 'tenant-1' }),
];

describe('newApplicationAlertRecipients', () => {
  it('keeps only enabled platform admins in the system tenant, one per inbox', () => {
    expect(newApplicationAlertRecipients(systemTenant)).toEqual(['ops@fonu.test', 'platform@fonu.test']);
  });

  it('leaves out customer support partners, installers and device partners', () => {
    const recipients = newApplicationAlertRecipients(systemTenant);
    expect(recipients).not.toContain('ops+csp@fonu.test');
    expect(recipients).not.toContain('ops+installer@fonu.test');
    expect(recipients).not.toContain('dp-acme@fonu.test');
  });
});

describe('MailerOnboardingAdminNotifier', () => {
  it('mails each admin once with a per-application dedupe key', async () => {
    const send = vi.fn(async () => {});
    const notifier = new MailerOnboardingAdminNotifier(
      { send } as never,
      { findAllByTenant: vi.fn(async () => systemTenant) } as never,
      { raise: vi.fn(async () => {}) } as never,
    );

    await notifier.sendNewApplicationAlert({
      organizationName: 'Acme Haulage',
      reference: 'APP-42',
      applicantType: 'enterprise',
      vehicleCount: 3,
      deviceCount: 3,
      automatedOutcome: 'passed',
    } as never);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      expect.objectContaining({ to: 'ops@fonu.test', dedupeKey: 'onboarding_new_application_alert:APP-42:ops@fonu.test' }),
      expect.objectContaining({ to: 'platform@fonu.test', dedupeKey: 'onboarding_new_application_alert:APP-42:platform@fonu.test' }),
    ]);
  });
});
