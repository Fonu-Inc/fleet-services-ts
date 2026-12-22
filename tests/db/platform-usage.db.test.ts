import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigService } from '@shared/config';
import { Role } from '@shared/rbac';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { MikroPlatformUsageQuery } from '../../apps/auth/src/contexts/platform-usage/infrastructure/mikro-platform-usage.query';
import { MikroPlatformUsageRepository } from '../../apps/auth/src/mikro-platform-usage.repository';
import { PlatformUsageAdminUseCases, PlatformUsageInputError, PlatformUsageNotFoundError } from '../../apps/auth/src/platform-usage-admin.use-cases';
import type { PlatformUsageEvent } from '../../apps/auth/src/platform-usage-events';
import { dbEnabled, getConfig, getOrm, uniqueId } from './helper';

describe.skipIf(!dbEnabled)('platform cost log', () => {
  let usage: MikroPlatformUsageRepository;
  let query: MikroPlatformUsageQuery;
  let admin: PlatformUsageAdminUseCases;
  const run = async (sql: string, params: unknown[] = []) => (await getOrm()).em.getConnection().execute(sql, params);

  // Its own provider keeps each run apart in a log that refuses deletes.
  const provider = uniqueId('dotgo');
  const tenantId = uniqueId('t').slice(0, 60);
  const event = (overrides: Partial<PlatformUsageEvent> = {}): PlatformUsageEvent => ({
    occurredAt: new Date('2026-11-10T10:00:00Z'), kind: 'sms', purpose: 'otp', tenantId, subjectType: null, subjectId: null,
    provider, providerReference: null, units: 2, unitName: 'sms_segment', outcome: 'accepted', isRetry: false, sourceId: randomUUID(),
    ...overrides,
  });

  beforeAll(async () => {
    const config = { db: getConfig(), persistence: { backend: 'mikro-orm' } } as unknown as AppConfigService;
    usage = new MikroPlatformUsageRepository(config);
    query = new MikroPlatformUsageQuery(config);
    admin = new PlatformUsageAdminUseCases(
      query,
      usage,
      { record: async () => undefined } as never,
      { verifyAccessToken: async () => ({ sub: 'staff-1' }) } as never,
      { findById: async () => ({ id: 'staff-1', tenantId: SYSTEM_TENANT_ID, role: Role.SUPER_ADMIN }) } as never,
    );
    (admin as unknown as { actor: () => Promise<unknown> }).actor = async () => ({ id: 'staff-1', role: Role.SUPER_ADMIN });
    await getOrm();
  });

  it('logs an event once and counts the tenant charge once across a resend', async () => {
    const reference = randomUUID();
    await run(
      `insert into wallet_ledger_entries (id, tenant_id, direction, category, amount_kobo, balance_after_kobo, reason, idempotency_key)
       values (?, ?, 'debit', 'sms', 700, 0, 'test', ?)`,
      [`led-${reference}`, tenantId, `usage:${reference}`],
    );
    const first = event({ chargeReference: reference });
    const { id, created } = await usage.append(first);
    expect(created).toBe(true);
    expect(await usage.append(first)).toEqual({ id, created: false });
    await usage.append(event({ chargeReference: reference, isRetry: true }));

    const [row] = await query.totals({ tenantId, groupBy: ['paidFrom'], interval: 'month', gross: false });
    expect(row).toMatchObject({ period: '2026-11', group: { paidFrom: 'tenant_wallet' }, count: 2, units: 4, tenantPaidKobo: 700, costKobo: 0, unreconciledUnits: 4 });
    expect((await query.get(id))?.walletLedgerEntry?.amountKobo).toBe(700);
  });

  it('prices a month from its invoice, and corrects with a negative row', async () => {
    await admin.addInvoice('token', { provider, costKind: 'sms', unitName: 'sms_segment', month: '2026-11', invoiceReference: 'INV-1', amountKobo: 4000, billedUnits: 5 });
    const reconciled = await admin.reconcile('token', { provider, costKind: 'sms', unitName: 'sms_segment', month: '2026-11' });
    expect(reconciled).toMatchObject({ invoiceTotalKobo: 4000, unitsLogged: 4, billedUnits: 5, gapUnits: 1, effectiveUnitCostKobo: 1000, current: true });

    const page = await query.list({ provider, kind: 'sms' }, 1, 50);
    expect(page.items.map((item) => item.costKobo)).toEqual([2000, 2000]);

    const reversal = await admin.reverse('token', page.items[0].id, 'logged twice');
    expect(reversal).toMatchObject({ units: -2, reversesEventId: page.items[0].id, costKobo: -2000, actorId: 'staff-1' });
    await expect(admin.reverse('token', page.items[0].id, 'again')).rejects.toBeInstanceOf(PlatformUsageInputError);

    const [net] = await query.totals({ provider, groupBy: ['kind'], interval: 'none', gross: false });
    const [gross] = await query.totals({ provider, groupBy: ['kind'], interval: 'none', gross: true });
    expect([net.units, net.costKobo, gross.units]).toEqual([2, 2000, 4]);

    const again = await admin.reconcile('token', { provider, costKind: 'sms', unitName: 'sms_segment', month: '2026-11' });
    expect(again.effectiveUnitCostKobo).toBe(2000);
    expect((await query.reconciliations({ provider })).map((view) => view.current).sort()).toEqual([false, true]);
    expect((await admin.exportCsv('token', { provider }, 'Africa/Lagos')).trim().split('\n').length).toBeGreaterThan(5);
  });

  it('logs an ingest IP once a month, and again once it is reversed', async () => {
    const input = { provider, ip: '10.0.0.1', role: 'pool' as const, month: '2026-10', startDate: '2026-10-01' };
    const first = await admin.addIngestIp('token', input);
    expect((await admin.addIngestIp('token', input)).id).toBe(first.id);
    await admin.reverse('token', first.id, 'wrong pool');
    expect((await admin.addIngestIp('token', input)).id).not.toBe(first.id);
    await expect(admin.get('token', 'not-an-id')).rejects.toBeInstanceOf(PlatformUsageNotFoundError);
  });

  it('filters by Lagos day and groups by every field', async () => {
    const lateNight = event({ provider: `${provider}-x`, kind: 'servers', units: 9, unitName: 'positions', tenantId: null, occurredAt: new Date('2026-11-30T23:30:00Z') });
    await usage.append(lateNight);
    expect((await query.list({ provider: `${provider}-x`, from: '2026-12-01', to: '2026-12-01' }, 1, 10)).total).toBe(1);
    expect((await query.list({ provider: `${provider}-x`, to: '2026-11-30' }, 1, 10)).total).toBe(0);
    const rows = await query.totals({
      provider: `${provider}-x`, interval: 'week', gross: false,
      groupBy: ['kind', 'provider', 'tenantId', 'licencePeriodId', 'actorType', 'actorId', 'reasonCode', 'paidFrom', 'outcome', 'unitName'],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].group).toMatchObject({ kind: 'servers', paidFrom: 'fonu', tenantId: null, reasonCode: 'otp' });
  });

  it('refuses edits and deletes, except the outcome', async () => {
    const reference = randomUUID();
    const { id } = await usage.append(event({ providerReference: reference }));
    expect(await usage.recordOutcome('sms', provider, reference, 'delivered')).toBe(true);
    expect(await usage.recordOutcome('sms', provider, reference, 'failed')).toBe(false);
    await expect(run('update platform_usage_events set units = 1 where id = ?', [id])).rejects.toThrow(/append-only/);
    await expect(run('delete from platform_usage_events where id = ?', [id])).rejects.toThrow(/append-only/);
  });
});
