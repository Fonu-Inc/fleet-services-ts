import type { WalletLedgerCategory, WalletLedgerDirection } from './wallet-ledger.repository';

export const TRANSACTION_HISTORY_TYPES = ['top_up', 'bundle', 'message', 'refund', 'other'] as const;
export type TransactionHistoryType = (typeof TRANSACTION_HISTORY_TYPES)[number];

export const TRANSACTION_HISTORY_STATUSES = ['success', 'pending', 'failed'] as const;
export type TransactionHistoryStatus = (typeof TRANSACTION_HISTORY_STATUSES)[number];

const MESSAGE_CATEGORIES: readonly string[] = ['sms', 'whatsapp', 'voice', 'ai'];

export function historyTypeOf(category: string): TransactionHistoryType {
  if (category === 'top_up') return 'top_up';
  if (category === 'data_bundle') return 'bundle';
  if (category === 'refund') return 'refund';
  return MESSAGE_CATEGORIES.includes(category) ? 'message' : 'other';
}

/**
 * The bundle purchase debit and the per-SIM bundle_transactions rows it paid for share
 * the purchase key: the debit's idempotency key is `bundle:<tenant>:<key>` and each
 * transaction's payment_reference is `<key>`.
 */
export function bundleDebitKey(tenantId: string, paymentReference: string): string {
  return `bundle:${tenantId}:${paymentReference}`;
}

/**
 * One line of the tenant's transaction history: a wallet movement (with the bundle
 * transactions it paid for folded in), or a bundle attempt that never moved the wallet.
 */
export type TransactionHistoryRow = {
  id: string;
  ledgerEntryId: string | null;
  type: TransactionHistoryType;
  category: WalletLedgerCategory;
  direction: WalletLedgerDirection;
  amountKobo: number;
  /** Null when the wallet never moved. */
  balanceAfterKobo: number | null;
  status: TransactionHistoryStatus;
  reason: string | null;
  reference: string | null;
  bundleId: string | null;
  mobileNumbers: string[];
  transactionIds: string[];
  paymentReference: string | null;
  failureReason: string | null;
  createdAt: Date;
};

export type TransactionHistoryFilters = {
  search?: string;
  status?: TransactionHistoryStatus;
  type?: TransactionHistoryType;
  /** Bundle rows on these bundles only; an empty list matches nothing. */
  bundleIds?: string[];
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
};

export interface TransactionHistoryRepository {
  /** Newest first, one tenant only. */
  list(tenantId: string, filters?: TransactionHistoryFilters): Promise<{ items: TransactionHistoryRow[]; total: number }>;
}

export const TRANSACTION_HISTORY_REPOSITORY = Symbol('TRANSACTION_HISTORY_REPOSITORY');
