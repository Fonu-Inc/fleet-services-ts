import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { NotificationSendClient } from '../../../apps/auth/src/contexts/onboarding/infrastructure/notifications/notification-send.client';
import { MailerOnboardingVerificationNotifier } from '../../../apps/auth/src/contexts/onboarding/infrastructure/notifications/mailer-onboarding-verification.notifier';
import { VerificationDispatchError } from '@auth/onboarding/domain/ports/onboarding-verification-notifier.port';

vi.mock('axios');
const mockedPost = vi.mocked(axios.post);

const config = {
  auth: { notificationServiceUrl: 'http://notification.test:3003/' },
  identity: { serviceTokenDir: '/nonexistent-service-tokens', serviceAuthDevSecret: 'dev-secret', legacySecret: '' },
};

const message = { applicationId: 'app-1', destination: '+2348031234567', code: '482913', organizationName: 'Acme Haulage' };

describe('MailerOnboardingVerificationNotifier', () => {
  let notifier: MailerOnboardingVerificationNotifier;

  beforeEach(() => {
    mockedPost.mockReset();
    notifier = new MailerOnboardingVerificationNotifier(new NotificationSendClient(config as never));
  });

  it('sends the SMS code once through the internal route with the code as otp and the application as dedupe key', async () => {
    mockedPost.mockResolvedValueOnce({ status: 200, data: { data: { status: 'sent' } } });

    await notifier.sendSmsCode(message);

    expect(mockedPost).toHaveBeenCalledTimes(1);
    const [url, body, options] = mockedPost.mock.calls[0];
    expect(url).toBe('http://notification.test:3003/notify/internal/send');
    expect(body).toMatchObject({
      channel: 'sms', to: '+2348031234567', content_type: 'text', otp: '482913', dedupe_key: 'app-1',
      notification_type: 'onboarding_verification_code',
      subject_type: 'application', subject_id: 'app-1',
    });
    expect((body as { usage_tenant_id?: string }).usage_tenant_id).toBeUndefined();
    expect((body as { body: string }).body).toContain('482913');
    expect(options).toMatchObject({ timeout: 12_000 });
  });

  it('turns a provider failure into VerificationDispatchError without retrying', async () => {
    mockedPost.mockResolvedValue({ status: 502, data: { message: 'provider down' } });

    await expect(notifier.sendSmsCode(message)).rejects.toBeInstanceOf(VerificationDispatchError);
    await expect(notifier.sendEmailCode({ ...message, destination: 'ada@acme.test' })).rejects.toBeInstanceOf(VerificationDispatchError);
    expect(mockedPost).toHaveBeenCalledTimes(2);
  });

  it('turns an unreachable notification service into VerificationDispatchError', async () => {
    mockedPost.mockRejectedValueOnce(new Error('timeout of 12000ms exceeded'));

    await expect(notifier.sendEmailCode({ ...message, destination: 'ada@acme.test' })).rejects.toBeInstanceOf(VerificationDispatchError);
  });

  it('puts the code in the subject and the preview line so Gmail offers Copy code', async () => {
    mockedPost.mockResolvedValueOnce({ status: 200, data: { data: { status: 'sent' } } });

    await notifier.sendEmailCode({ ...message, destination: 'ada@acme.test', code: '983248' });

    const body = mockedPost.mock.calls[0][1] as { subject: string; body: string };
    expect(body.subject).toBe('Your FleetPro verification code is 983248');
    const preview = body.body.split('<body')[1]!;
    expect(preview).toMatch(/^[^>]*>\s*<div style="display:none[^"]*">Your verification code is 983248/);
    expect(body.body).toContain('>983248</td>');
    expect(body.body).toContain('expire in <strong>ten minutes.</strong>');
    expect(body.body).not.toMatch(/\{\{/);
  });
});
