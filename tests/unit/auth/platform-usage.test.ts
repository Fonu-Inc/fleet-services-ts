import { describe, expect, it } from 'vitest';
import { messageUsageFromEvent } from '../../../apps/auth/src/platform-usage.listener';
import { InMemoryPlatformUsageRepository } from '../../../apps/auth/src/in-memory-platform-usage.repository';
import { endOfLagosMonth, previousLagosMonth } from '../../../apps/auth/src/contexts/platform-usage';
import type { PlatformUsageEvent } from '../../../apps/auth/src/platform-usage-events';
import { kycUsageEvent, type KycAuditLog } from '@auth/kyc/domain/kyc-audit';

const envelope = (data: Record<string, unknown>, tenant = 'system') => ({
  id: 'evt-1', type: 'message.usage.recorded', version: 1, occurred_at: '2026-12-16T10:00:00Z', tenant_id: tenant, data,
});

const sms = (overrides: Partial<PlatformUsageEvent> = {}): PlatformUsageEvent => ({
  occurredAt: new Date('2026-12-16T10:00:00Z'), kind: 'sms', purpose: 'onboarding_verification_code', tenantId: null,
  subjectType: 'application', subjectId: 'app-1', provider: 'dotgo', providerReference: '123456789012', units: 1, unitName: 'sms_segment',
  recipientNetwork: 'mtn', outcome: 'accepted', isRetry: false, sourceId: 'sms:123456789012:msg-1', ...overrides,
});

describe('messageUsageFromEvent', () => {
  it('maps a notification usage event, with the system tenant as no tenant', () => {
    const usage = messageUsageFromEvent(envelope({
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
    expect(messageUsageFromEvent(envelope({ kind: 'sms', provider_reference: 'r', units: 1, outcome: 'accepted', tenant_id: 't-1' }))?.tenantId).toBe('t-1');
    expect(messageUsageFromEvent(envelope({ kind: 'sms', units: 1, outcome: 'accepted' }))).toBeNull();
    expect(messageUsageFromEvent(envelope({ kind: 'sms', provider_reference: 'r', units: -1, outcome: 'accepted' }))).toBeNull();
  });
});

describe('messageUsageFromEvent for the other channels', () => {
  it('logs a WhatsApp message with who sent it, and an email under the event id', () => {
    expect(messageUsageFromEvent(envelope({
      kind: 'whatsapp', provider: 'meta', provider_reference: 'wamid.1', message_id: 'msg-1', units: 1, outcome: 'accepted',
      tenant_id: 't-1', purpose: 'job_assignment', actor_id: 'u-1', message_type: 'template', template_name: 'job_offer',
    }))).toMatchObject({
      kind: 'whatsapp', unitName: 'message', sourceId: 'whatsapp:wamid.1', chargeReference: 'msg-1', actorType: 'user', actorId: 'u-1',
      details: { messageType: 'template', templateName: 'job_offer' },
    });
    expect(messageUsageFromEvent(envelope({ kind: 'email', units: 1, outcome: 'accepted' }))).toMatchObject({
      kind: 'email', provider: 'smtp', unitName: 'email', sourceId: 'email:evt-1', actorType: 'system', details: {},
    });
    expect(messageUsageFromEvent(envelope({ kind: 'push', units: 1, outcome: 'accepted' }))).toBeNull();
  });
});

describe('Lagos months', () => {
  it('turns over an hour before UTC', () => {
    expect(previousLagosMonth(new Date('2026-12-31T22:59:00Z'))).toBe('2026-11');
    expect(previousLagosMonth(new Date('2026-12-31T23:00:00Z'))).toBe('2026-12');
    expect(endOfLagosMonth('2026-12').toISOString()).toBe('2026-12-31T22:59:59.999Z');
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
