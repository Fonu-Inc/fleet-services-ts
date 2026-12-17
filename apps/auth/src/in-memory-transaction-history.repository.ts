import { Inject, Injectable } from '@nestjs/common';
import { BUNDLE_CATALOG_REPOSITORY, findBundlesByIds, type BundleCatalogRepository } from './bundle-catalog.repository';
import {
  BUNDLE_TRANSACTION_REPOSITORY,
  type BundleTransactionRepository,
  type StoredBundleTransaction,
} from './bundle-transaction.repository';
import { WALLET_LEDGER_REPOSITORY, type WalletLedgerRepository } from './wallet-ledger.repository';
import {
  bundleDebitKey,
  historyTypeOf,
  type TransactionHistoryFilters,
  type TransactionHistoryRepository,
  type TransactionHistoryRow,
  type TransactionHistoryStatus,
} from './transaction-history.repository';

function purchaseStatus(transactions: StoredBundleTransaction[]): TransactionHistoryStatus | null {
  if (!transactions.length) return null;
  if (transactions.some((t) => t.status === 'failed')) return 'failed';
  if (transactions.some((t) => t.status === 'pending')) return 'pending';
  return 'success';
}

/** Same merge as the SQL one, over the in-memory ledger and bundle transactions. */
@Injectable()
export class InMemoryTransactionHistoryRepository implements TransactionHistoryRepository {
  constructor(
    @Inject(WALLET_LEDGER_REPOSITORY) private readonly ledger: WalletLedgerRepository,
    @Inject(BUNDLE_TRANSACTION_REPOSITORY) private readonly transactions: BundleTransactionRepository,
    @Inject(BUNDLE_CATALOG_REPOSITORY) private readonly catalog: BundleCatalogRepository,
  ) {}

  async list(tenantId: string, filters?: TransactionHistoryFilters): Promise<{ items: TransactionHistoryRow[]; total: number }> {
    const { items: entries } = await this.ledger.list(tenantId, { page: 1, limit: Number.MAX_SAFE_INTEGER });
    const { items: transactions } = await this.transactions.findAll({ tenantId });
    const keys = new Set(entries.map((e) => e.idempotencyKey).filter(Boolean));
    const byKey = new Map<string, StoredBundleTransaction[]>();
    for (const t of transactions) {
      if (!t.paymentReference) continue;
      const key = bundleDebitKey(tenantId, t.paymentReference);
      byKey.set(key, [...(byKey.get(key) ?? []), t]);
    }

    const seqOf = new Map<string, number>();
    const rows: TransactionHistoryRow[] = entries.map((e) => {
      seqOf.set(e.id, e.seq);
      const isPurchase = e.category === 'data_bundle' && e.direction === 'debit';
      const linked = isPurchase && e.idempotencyKey ? [...(byKey.get(e.idempotencyKey) ?? [])] : [];
      linked.sort((a, b) => a.mobileNumber.localeCompare(b.mobileNumber));
      const refunded = isPurchase && !!e.idempotencyKey && keys.has(`bundle-refund:${e.idempotencyKey.slice('bundle:'.length)}`);
      return {
        id: e.id,
        ledgerEntryId: e.id,
        type: historyTypeOf(e.category),
        category: e.category,
        direction: e.direction,
        amountKobo: e.amountKobo,
        balanceAfterKobo: e.balanceAfterKobo,
        status: purchaseStatus(linked) ?? (refunded ? 'failed' : 'success'),
        reason: e.reason,
        reference: e.reference ?? null,
        bundleId: isPurchase ? linked[0]?.bundleId ?? e.reference ?? null : null,
        mobileNumbers: linked.map((t) => t.mobileNumber),
        transactionIds: linked.map((t) => t.id),
        paymentReference: linked[0]?.paymentReference ?? null,
        failureReason: linked.find((t) => t.failureReason)?.failureReason ?? null,
        createdAt: e.createdAt,
      };
    });
    for (const t of transactions) {
      if (t.paymentReference && keys.has(bundleDebitKey(tenantId, t.paymentReference))) continue;
      rows.push({
        id: t.id,
        ledgerEntryId: null,
        type: 'bundle',
        category: 'data_bundle',
        direction: 'debit',
        amountKobo: t.amountKobo,
        balanceAfterKobo: null,
        status: t.status as TransactionHistoryStatus,
        reason: null,
        reference: null,
        bundleId: t.bundleId,
        mobileNumbers: [t.mobileNumber],
        transactionIds: [t.id],
        paymentReference: t.paymentReference,
        failureReason: t.failureReason,
        createdAt: t.createdAt,
      });
    }

    const bundles = await findBundlesByIds(this.catalog, rows.map((r) => r.bundleId).filter((id): id is string => !!id));
    const q = filters?.search?.trim().toLowerCase();
    const matching = rows
      .filter((r) => {
        if (filters?.status && r.status !== filters.status) return false;
        if (filters?.type && r.type !== filters.type) return false;
        if (filters?.bundleIds && (r.type !== 'bundle' || !r.bundleId || !filters.bundleIds.includes(r.bundleId))) return false;
        if (filters?.from && r.createdAt < filters.from) return false;
        if (filters?.to && r.createdAt > filters.to) return false;
        if (!q) return true;
        const bundle = r.bundleId ? bundles.get(r.bundleId) : undefined;
        return [r.reason, r.reference, r.id, r.paymentReference, bundle?.code, bundle?.name, ...r.mobileNumbers, ...r.transactionIds]
          .some((v) => !!v && v.toLowerCase().includes(q));
      })
      .sort((a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime()
        || (seqOf.get(b.id) ?? -Infinity) - (seqOf.get(a.id) ?? -Infinity)
        || b.id.localeCompare(a.id));

    const page = filters?.page ?? 1;
    const limit = filters?.limit ?? 50;
    return { items: matching.slice((page - 1) * limit, page * limit), total: matching.length };
  }
}
