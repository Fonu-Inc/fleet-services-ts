import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock(
  "../../apps/auth/src/contexts/auth/session/application/use-cases/support/resolve-actor-user",
  () => ({ resolveActorUser: vi.fn(async (token: string) => ({ tenantId: token })) }),
);

import { dbEnabled, getConfig, getOrm, uniqueId } from "./helper";
import { AllocateBundleUseCase } from "../../apps/auth/src/allocate-bundle.use-case";
import { ListTransactionHistoryUseCase } from "../../apps/auth/src/list-transaction-history.use-case";
import { MikroBundleAllocationRepository } from "../../apps/auth/src/mikro-bundle-allocation.repository";
import { MikroBundleCatalogRepository } from "../../apps/auth/src/mikro-bundle-catalog.repository";
import { MikroBundleTransactionRepository } from "../../apps/auth/src/mikro-bundle-transaction.repository";
import { MikroSpendingLimitRepository } from "../../apps/auth/src/mikro-spending-limit.repository";
import { MikroTenantWalletRepository } from "../../apps/auth/src/mikro-tenant-wallet.repository";
import { MikroTransactionHistoryRepository } from "../../apps/auth/src/mikro-transaction-history.repository";
import { MikroWalletLedgerRepository } from "../../apps/auth/src/mikro-wallet-ledger.repository";
import { SpendingLimitService } from "../../apps/auth/src/spending-limit.service";
import type { StoredBundleAllocation } from "../../apps/auth/src/bundle-allocation.repository";

const PRICE = 100_000;

class FailingAllocations extends MikroBundleAllocationRepository {
  saves = 0;
  constructor(config: any, private failOn: number) {
    super(config);
  }
  override async save(a: StoredBundleAllocation): Promise<void> {
    if (a.status === "active" && ++this.saves >= this.failOn) throw new Error("allocation persistence failed");
    return super.save(a);
  }
}

describe.skipIf(!dbEnabled)("transaction history (db)", () => {
  const config = { db: dbEnabled ? getConfig() : (undefined as never) } as any;
  const carrierId = uniqueId("txh-carrier");
  const bundleId = uniqueId("txh-bundle");
  const wallets = new MikroTenantWalletRepository(config);
  const transactions = new MikroBundleTransactionRepository(config);
  const catalog = new MikroBundleCatalogRepository(config);
  const history = new ListTransactionHistoryUseCase({} as any, {} as any, new MikroTransactionHistoryRepository(config), catalog);
  const carriers = { findById: async (id: string) => (id === carrierId ? { id, name: "MTN", active: true } : null) } as any;
  const sims = { findByMsisdns: async (_t: string, msisdns: string[]) => msisdns.map((msisdn) => ({ msisdn })) } as any;
  const limit = new SpendingLimitService(new MikroSpendingLimitRepository(config), { publish: async () => {} } as any);
  const allocate = (allocations = new MikroBundleAllocationRepository(config)) =>
    new AllocateBundleUseCase({} as any, {} as any, catalog, wallets, allocations, transactions, limit, carriers, sims, new MikroWalletLedgerRepository(config));
  const buy = (tenantId: string, mobileNumbers: string[], allocations?: MikroBundleAllocationRepository) =>
    allocate(allocations).execute(tenantId, { carrierId, planType: "monthly", bundleId, mobileNumbers, idempotencyKey: uniqueId("k") });

  let orm: Awaited<ReturnType<typeof getOrm>>;
  let tenantA: string;
  let tenantB: string;

  async function fundedTenant(prefix: string, amountKobo: number) {
    const tenantId = uniqueId(prefix);
    await wallets.ensure(tenantId);
    await wallets.credit(tenantId, amountKobo, {
      category: "top_up", quantity: 1, unitRateKobo: amountKobo, reason: "Wallet top-up via MTN MoMo", reference: uniqueId("momo"),
    });
    return tenantId;
  }

  beforeAll(async () => {
    orm = await getOrm();
    const now = new Date();
    await catalog.save({
      id: bundleId, code: `MTN-1GB-${bundleId.slice(-6)}`, name: "MTN 1GB Monthly", carrierId, dataAmountGb: 1, validityDays: 30,
      billingCycle: "monthly", priceKobo: PRICE, currency: "NGN", active: true, createdAt: now, updatedAt: now,
    });

    tenantA = await fundedTenant("txh-a", 100 * PRICE);
    await buy(tenantA, ["2348062181116"]);
    await buy(tenantA, ["2348000000002", "2348000000001"]);
    await expect(buy(tenantA, ["2348000000003", "2348000000004"], new FailingAllocations(config, 2))).rejects.toThrow();
    await wallets.debit(tenantA, 500, { category: "sms", quantity: 1, unitRateKobo: 500, reason: "SMS usage" });
    await transactions.save({
      id: crypto.randomUUID(), tenantId: tenantA, mobileNumber: "2348000000009", bundleId, amountKobo: PRICE,
      status: "failed", paymentReference: null, failureReason: "Carrier rejected", createdAt: new Date(Date.now() + 1000),
    });

    tenantB = await fundedTenant("txh-b", 50 * PRICE);
    await buy(tenantB, ["2348111111111"]);
  });

  afterAll(async () => {
    await orm.close();
  });

  const all = async (tenantId: string, query: Record<string, unknown> = {}) =>
    (await history.execute(tenantId, { limit: 100, ...query })).data;

  it("lists every wallet movement once and each bundle transaction exactly once", async () => {
    const { items, total } = await all(tenantA);
    const ledgerCount = (await orm.em.getConnection().execute<any[]>(
      "select count(*)::int as n from wallet_ledger_entries where tenant_id = ?", [tenantA],
    ))[0].n;
    const txIds = (await transactions.findAll({ tenantId: tenantA })).items.map((t) => t.id).sort();

    expect(total).toBe(ledgerCount + 1);
    expect(items.flatMap((i) => i.transactionIds).sort()).toEqual(txIds);
    expect(items.map((i) => i.type)).toEqual(["bundle", "message", "refund", "bundle", "bundle", "bundle", "top_up"]);

    const single = items.find((i) => i.mobileNumbers.includes("2348062181116"))!;
    expect(single).toMatchObject({
      description: "MTN 1GB Monthly", amount: 1000, balanceAfter: 99_000, status: "success", direction: "debit",
      bundle: { id: bundleId, carrier: carrierId },
    });
    expect(single.paymentReference).toBeTruthy();
    expect(items.find((i) => i.mobileNumbers.length === 2 && i.status === "success")).toMatchObject({
      mobileNumbers: ["2348000000001", "2348000000002"], amount: 2000, balanceAfter: 97_000,
    });
  });

  it("keeps failed attempts: a refunded purchase and one that never charged the wallet", async () => {
    const failed = (await all(tenantA, { status: "failed" })).items;
    expect(failed).toHaveLength(2);
    expect(failed[0]).toMatchObject({ mobileNumbers: ["2348000000009"], balanceAfter: null, failureReason: "Carrier rejected" });
    expect(failed[1]).toMatchObject({ mobileNumbers: ["2348000000003"], amount: 2000, balanceAfter: 95_000 });
    expect((await all(tenantA, { type: "refund" })).items[0]).toMatchObject({ direction: "credit", balanceAfter: 97_000 });
  });

  it("orders newest first and pages across both sources", async () => {
    const full = (await all(tenantA)).items;
    const times = full.map((i) => Date.parse(i.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);

    const paged = [];
    for (let page = 1; page <= 4; page++) {
      const res = await history.execute(tenantA, { page, limit: 2 });
      expect(res.data.total).toBe(full.length);
      paged.push(...res.data.items);
    }
    expect(paged.map((i) => i.id)).toEqual(full.map((i) => i.id));
  });

  it("filters by search, type and carrier", async () => {
    expect((await all(tenantA, { search: "62181116" })).items.map((i) => i.mobileNumbers)).toEqual([["2348062181116"]]);
    expect((await all(tenantA, { search: "1GB Month" })).total).toBe(5);
    expect((await all(tenantA, { search: "100%" })).total).toBe(0);
    expect((await all(tenantA, { type: "message" })).items.map((i) => i.amount)).toEqual([5]);
    expect((await all(tenantA, { carriers: [carrierId] })).items.every((i) => i.type === "bundle")).toBe(true);
    expect((await all(tenantA, { carriers: [carrierId] })).total).toBe(4);
    expect((await all(tenantA, { carriers: ["no-such-carrier"] })).total).toBe(0);
  });

  it("keeps tenants apart", async () => {
    const a = await all(tenantA);
    const b = await all(tenantB);
    expect(b.items.map((i) => i.type)).toEqual(["bundle", "top_up"]);
    expect(b.items[0]).toMatchObject({ mobileNumbers: ["2348111111111"], balanceAfter: 49_000 });
    const aIds = new Set(a.items.map((i) => i.id));
    expect(b.items.some((i) => aIds.has(i.id))).toBe(false);
    expect(a.items.some((i) => i.mobileNumbers.includes("2348111111111"))).toBe(false);
  });

  it("exports the filtered list", async () => {
    const file = await history.export(tenantA, { status: "failed" });
    const lines = Buffer.from(file.buffer).toString("utf8").trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Balance After (NGN)");
  });
});
