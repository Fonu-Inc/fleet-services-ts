import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { SubscriptionNoticeService, renewSmsEventId } from '../../../apps/auth/src/subscription-notice.service';

function build(publish: ReturnType<typeof vi.fn>) {
  const notices = { claim: vi.fn(async () => ({ id: 'n1' })), markSent: vi.fn(), markFailed: vi.fn() };
  const lifecycle = { phonesFor: vi.fn(async () => ['+2348000000001', '+2348000000002']) };
  const service = new SubscriptionNoticeService(
    notices as never, lifecycle as never, {} as never, {} as never, {} as never, {} as never, { publish } as never,
  );
  return { service: service as unknown as { smsOnce(t: string, k: string, m: string): Promise<void> }, notices };
}

describe('subscription renewal SMS', () => {
  it('goes to notification once per phone with a stable event id', async () => {
    const publish = vi.fn(async () => undefined);
    const { service, notices } = build(publish);
    await service.smsOnce('t1', 'renew_sms:t1:2027-01-01:3', 'Renew now');

    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith(
      { tenantId: SYSTEM_TENANT_ID, recipient: '+2348000000001', channel: 'sms', notificationType: 'renew_sms', content: 'Renew now' },
      renewSmsEventId('renew_sms:t1:2027-01-01:3', '+2348000000001'),
    );
    expect(notices.markSent).toHaveBeenCalledWith('n1');
  });

  it('marks the notice failed when no publish is acked', async () => {
    const { service, notices } = build(vi.fn(async () => { throw new Error('no ack'); }));
    await service.smsOnce('t1', 'k', 'Renew now');
    expect(notices.markFailed).toHaveBeenCalledWith('n1', 'no ack');
  });
});
