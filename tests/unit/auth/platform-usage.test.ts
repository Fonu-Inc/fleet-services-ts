import { describe, expect, it } from 'vitest';
import { smsUsageFromEvent } from '../../../apps/auth/src/platform-usage.listener';
import { InMemoryPlatformUsageRepository } from '../../../apps/auth/src/in-memory-platform-usage.repository';
import type { PlatformUsageEvent } from '../../../apps/auth/src/platform-usage-events';
import { kycUsageEvent, type KycAuditLog } from '@auth/kyc/domain/kyc-audit';

const envelope = (data: Record<string, unknown>, tenant = 'system') => ({
  id: 'evt-1', type: 'message.usage.recorded', version: 1, occurred_at: '2026-12-16T10:00:00Z', tenant_id: tenant, data,
});

const sms = (overrides: Partial<PlatformUsageEvent> = {}): PlatformUsageEvent => ({
  occurredAt: new Date('2026-12-16T10:00:00Z'), kind: 'sms', purpose: 'onboarding_verification_code', tenantId: null,
  subjectType: 'application', subjectId: 'app-1', provider: 'dotgo', providerReference: '123456789012', units: 1,
  recipientNetwork: 'mtn', outcome: 'accepted', isRetry: false, sourceId: 'sms:123456789012:msg-1', ...overrides,
});

describe('smsUsageFromEvent', () => {
  it('maps a notification usage event, with the system tenant as no tenant', () => {
    const usage = smsUsageFromEvent(envelope({
      kind: 'sms', provider: 'dotgo', provider_reference: '123456789012', message_id: 'msg-1', tenant_id: 'system',
      purpose: 'onboarding_verification_code', subject_type: 'application', subject_id: 'app-1', units: 2,
      recipient_network: 'airtel', outcome: 'accepted', is_retry: false,
    }));
    expect(usage).toMatchObject({
      kind: 'sms', tenantId: null, subjectId: 'app-1', units: 2, recipientNetwork: 'airtel', outcome: 'accepted',
      sourceId: 'sms:123456789012:msg-1', occurredAt: new Date('2026-12-16T10:00:00Z'),
    });
  });

  it('keeps a customer tenant and refuses an event without a reference or units', () => {
    expect(smsUsageFromEvent(envelope({ kind: 'sms', provider_reference: 'r', units: 1, outcome: 'accepted', tenant_id: 't-1' }))?.tenantId).toBe('t-1');
    expect(smsUsageFromEvent(envelope({ kind: 'sms', units: 1, outcome: 'accepted' }))).toBeNull();
    expect(smsUsageFromEvent(envelope({ kind: 'sms', provider_reference: 'r', units: -1, outcome: 'accepted' }))).toBeNull();
  });
});

describe('InMemoryPlatformUsageRepository', () => {
  it('ignores a repeated source id and flags a later row for the same subject as a retry', async () => {
    const repo = new InMemoryPlatformUsageRepository();
    await repo.append(sms());
    await repo.append(sms());
    await repo.append(sms({ sourceId: 'sms:2:msg-2', providerReference: '2', occurredAt: new Date('2026-12-16T10:05:00Z') }));
    expect(repo.events.map((event) => event.isRetry)).toEqual([false, true]);
  });

  it('fills in a receipt outcome but never overwrites a final one', async () => {
    const repo = new InMemoryPlatformUsageRepository();
    await repo.append(sms());
    expect(await repo.recordOutcome('sms', 'dotgo', '123456789012', 'delivered')).toBe(true);
    expect(await repo.recordOutcome('sms', 'dotgo', '123456789012', 'sent')).toBe(false);
    expect(repo.events[0].outcome).toBe('delivered');
  });
});

describe('kycUsageEvent', () => {
  const log = (overrides: Partial<KycAuditLog> = {}): KycAuditLog => ({
    verificationId: null, subjectType: 'application', subjectId: 'app-1', check: 'cac_registration', provider: 'dojah',
    outcome: 'answered', verdict: 'match', providerReference: 'RC****23', latencyMs: 120, reason: null, event: 'call', ...overrides,
  });

  it('counts a provider call, answered or failed, as one unit', () => {
    expect(kycUsageEvent('a1', new Date(), log())).toMatchObject({ kind: 'kyc', purpose: 'cac_registration', units: 1, outcome: 'match', sourceId: 'kyc:a1' });
    expect(kycUsageEvent('a2', new Date(), log({ outcome: 'failed', verdict: null }))?.outcome).toBe('failed');
  });

  it('does not count skipped calls or provider switches', () => {
    expect(kycUsageEvent('a3', new Date(), log({ outcome: 'skipped' }))).toBeNull();
    expect(kycUsageEvent('a4', new Date(), log({ event: 'switch', check: null }))).toBeNull();
  });
});
