import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { beforeEach, describe, expect, it } from 'vitest';
import { TransactionHistoryQueryDto } from '../../../apps/auth/src/dto/data-bundle.dto';
import { InMemoryBundleCatalogRepository } from '../../../apps/auth/src/in-memory-bundle-catalog.repository';
import { InMemoryBundleTransactionRepository } from '../../../apps/auth/src/in-memory-bundle-transaction.repository';
import { InMemoryTenantWalletRepository } from '../../../apps/auth/src/in-memory-tenant-wallet.repository';
import { InMemoryTransactionHistoryRepository } from '../../../apps/auth/src/in-memory-transaction-history.repository';
import { InMemoryWalletLedgerRepository } from '../../../apps/auth/src/in-memory-wallet-ledger.repository';
import { ListTransactionHistoryUseCase } from '../../../apps/auth/src/list-transaction-history.use-case';
import { historyTypeOf } from '../../../apps/auth/src/transaction-history.repository';

const TENANT = 'tenant-a';

function useCaseFor(tenantId: string, deps: { history: InMemoryTransactionHistoryRepository; catalog: InMemoryBundleCatalogRepository }) {
  const tokenService = { resolveAccessToken: () => ({ id: 'actor-1' }) };
  const users = {
    findById: async () => ({ id: 'actor-1', email: 'a@x', passwordHash: 'x', role: 'OWNER_OPERATOR', tenantId, accountStatus: 'enabled' }),
  };
  return new ListTransactionHistoryUseCase(tokenService as never, users as never, deps.history, deps.catalog);
}

describe('ListTransactionHistoryUseCase', () => {
  let wallet: InMemoryTenantWalletRepository;
  let transactions: InMemoryBundleTransactionRepository;
  let catalog: InMemoryBundleCatalogRepository;
  let history: InMemoryTransactionHistoryRepository;
  let clock = Date.parse('2026-12-01T10:00:00Z');
  const tick = () => new Date((clock += 60_000));

  async function purchase(tenantId: string, key: string, numbers: string[], status = 'success') {
    const moved = await wallet.debit(tenantId, 100_000 * numbers.length, {
      category: 'data_bundle', quantity: numbers.length, unitRateKobo: 100_000,
      reason: `MTN 1GB Monthly for ${numbers.length} SIM(s)`, reference: 'mtn-1gb', idempotencyKey: `bundle:${tenantId}:${key}`,
    });
    const createdAt = tick();
    wallet.ledger.find((e) => e.id === moved.entry!.id)!.createdAt = createdAt;
    for (const [i, mobileNumber] of numbers.entries()) {
      await transactions.save({
        id: `${key}-tx-${i}`, tenantId, mobileNumber, bundleId: 'mtn-1gb', amountKobo: 100_000, status,
        paymentReference: key, failureReason: null, createdAt,
      });
    }
  }

  async function topUp(tenantId: string, amountKobo: number) {
    const moved = await wallet.credit(tenantId, amountKobo, {
      category: 'top_up', quantity: 1, unitRateKobo: amountKobo, reason: 'Wallet top-up via MTN MoMo', reference: `momo-${clock}`,
    });
    wallet.ledger.find((e) => e.id === moved.entry!.id)!.createdAt = tick();
  }

  beforeEach(async () => {
    wallet = new InMemoryTenantWalletRepository();
    transactions = new InMemoryBundleTransactionRepository();
    catalog = new InMemoryBundleCatalogRepository();
    history = new InMemoryTransactionHistoryRepository(new InMemoryWalletLedgerRepository(wallet), transactions, catalog);
    await catalog.save({
      id: 'mtn-1gb', code: 'MTN-1GB-M', name: 'MTN 1GB Monthly', carrierId: 'mtn', dataAmountGb: 1, validityDays: 30,
      billingCycle: 'monthly', priceKobo: 100_000, currency: 'NGN', active: true, createdAt: new Date(), updatedAt: new Date(),
    });
    await wallet.ensure(TENANT);
    await wallet.ensure('tenant-b');
  });

  it('lists a bundle purchase once, with its number, balance and status, next to top-ups', async () => {
    await topUp(TENANT, 10_000_000);
    await purchase(TENANT, 'k1', ['2348062181116']);

    const { data } = await useCaseFor(TENANT, { history, catalog }).execute('tok');

    expect(data.total).toBe(2);
    expect(data.items[0]).toMatchObject({
      type: 'bundle', description: 'MTN 1GB Monthly', mobileNumbers: ['2348062181116'], amount: 1000, balanceAfter: 99_000,
      status: 'success', paymentReference: 'k1', transactionIds: ['k1-tx-0'], bundle: { code: 'MTN-1GB-M', carrier: 'mtn' },
    });
    expect(data.items[1]).toMatchObject({ type: 'top_up', direction: 'credit', amount: 100_000, balanceAfter: 100_000 });
  });

  it('folds a multi-SIM purchase into one line and lists an unpaid attempt without a balance', async () => {
    await topUp(TENANT, 10_000_000);
    await purchase(TENANT, 'k2', ['2348000000002', '2348000000001']);
    await transactions.save({
      id: 'orphan', tenantId: TENANT, mobileNumber: '2348000000009', bundleId: 'mtn-1gb', amountKobo: 100_000,
      status: 'failed', paymentReference: null, failureReason: 'Carrier rejected', createdAt: tick(),
    });

    const { data } = await useCaseFor(TENANT, { history, catalog }).execute('tok');

    expect(data.items.map((i) => i.id)).toEqual(['orphan', expect.any(String), expect.any(String)]);
    expect(data.items[0]).toMatchObject({ status: 'failed', balanceAfter: null, failureReason: 'Carrier rejected' });
    expect(data.items[1]).toMatchObject({ mobileNumbers: ['2348000000001', '2348000000002'], amount: 2000, balanceAfter: 98_000 });
  });

  it('marks a refunded purchase failed and filters by type, status, carrier and search', async () => {
    await topUp(TENANT, 10_000_000);
    await purchase(TENANT, 'k3', ['2348000000003']);
    await transactions.failByPaymentReference(TENANT, 'k3', 'refunded');
    await wallet.credit(TENANT, 100_000, {
      category: 'refund', quantity: 1, unitRateKobo: 100_000, reason: 'Refund', reference: 'mtn-1gb', idempotencyKey: `bundle-refund:${TENANT}:k3`,
    });
    await wallet.debit(TENANT, 500, { category: 'sms', quantity: 1, unitRateKobo: 500, reason: 'SMS usage' });
    const uc = useCaseFor(TENANT, { history, catalog });

    expect((await uc.execute('tok', { status: 'failed' })).data.items).toEqual([expect.objectContaining({ type: 'bundle' })]);
    expect((await uc.execute('tok', { type: 'refund' })).data.total).toBe(1);
    expect((await uc.execute('tok', { type: 'message' })).data.items[0]).toMatchObject({ amount: 5, description: 'SMS usage' });
    expect((await uc.execute('tok', { carriers: ['mtn'] })).data.items.map((i) => i.type)).toEqual(['bundle']);
    expect((await uc.execute('tok', { carriers: ['airtel'] })).data.total).toBe(0);
    expect((await uc.execute('tok', { search: '0000003' })).data.total).toBe(1);
    expect((await uc.execute('tok', { search: 'Monthly' })).data.items.map((i) => i.type)).toEqual(['bundle']);
  });

  it('pages newest first and keeps tenants apart', async () => {
    await topUp(TENANT, 10_000_000);
    for (const key of ['p1', 'p2', 'p3']) await purchase(TENANT, key, ['2348000000001']);
    await topUp('tenant-b', 5_000_000);

    const uc = useCaseFor(TENANT, { history, catalog });
    const first = await uc.execute('tok', { page: 1, limit: 2 });
    const second = await uc.execute('tok', { page: 2, limit: 2 });

    expect(first.data.total).toBe(4);
    expect([...first.data.items, ...second.data.items].map((i) => i.balanceAfter)).toEqual([97_000, 98_000, 99_000, 100_000]);
    expect((await useCaseFor('tenant-b', { history, catalog }).execute('tok')).data.items).toEqual([
      expect.objectContaining({ type: 'top_up', amount: 50_000 }),
    ]);
  });

  it('exports the filtered list with signed amounts', async () => {
    await topUp(TENANT, 10_000_000);
    await purchase(TENANT, 'k4', ['2348000000004']);

    const file = await useCaseFor(TENANT, { history, catalog }).export('tok', {});
    const lines = Buffer.from(file.buffer).toString('utf8').trim().split(/\r?\n/);

    expect(file.filename).toMatch(/^transaction-history-.*\.csv$/);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('-1000.00');
    expect(lines[2]).toContain('100000.00');
  });

  it('refuses a system actor', async () => {
    await expect(useCaseFor('system', { history, catalog }).execute('tok')).rejects.toThrow();
  });

  it('maps ledger categories to history types', () => {
    expect(['top_up', 'data_bundle', 'sms', 'ai', 'refund', 'goodwill'].map(historyTypeOf))
      .toEqual(['top_up', 'bundle', 'message', 'message', 'refund', 'other']);
  });

  it('accepts only known types and statuses', async () => {
    const errors = async (query: Record<string, unknown>) =>
      (await validate(plainToInstance(TransactionHistoryQueryDto, query))).map((e) => e.property);
    expect(await errors({ type: 'refund', status: 'pending', page: '2', limit: '25' })).toEqual([]);
    expect(await errors({ type: 'airtime', status: 'done' })).toEqual(['status', 'type']);
  });
});
