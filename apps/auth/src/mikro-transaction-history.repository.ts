import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import type { WalletLedgerCategory, WalletLedgerDirection } from './wallet-ledger.repository';
import type {
  TransactionHistoryFilters,
  TransactionHistoryRepository,
  TransactionHistoryRow,
  TransactionHistoryStatus,
  TransactionHistoryType,
} from './transaction-history.repository';

type Raw = {
  id: string;
  ledger_entry_id: string | null;
  type: string;
  category: string;
  direction: string;
  amount_kobo: string;
  balance_after_kobo: string | null;
  status: string;
  reason: string | null;
  reference: string | null;
  bundle_id: string | null;
  mobile_numbers: string[] | null;
  transaction_ids: string[] | null;
  payment_reference: string | null;
  failure_reason: string | null;
  created_at: Date;
};

// Each wallet movement once, with the bundle transactions its debit paid for folded in,
// plus the bundle transactions no debit paid for (attempts that never charged the wallet).
const HISTORY = `
  with history as (
    select l.id, l.id as ledger_entry_id, l.seq, l.category, l.direction, l.amount_kobo, l.balance_after_kobo,
           l.reason, l.reference, l.created_at,
           case when p.linked then coalesce(p.bundle_id, l.reference) end as bundle_id,
           coalesce(p.mobile_numbers, '{}'::text[]) as mobile_numbers,
           coalesce(p.transaction_ids, '{}'::text[]) as transaction_ids,
           p.payment_reference, p.failure_reason,
           coalesce(p.status, case when p.linked and exists (
             select 1 from wallet_ledger_entries r
              where r.tenant_id = l.tenant_id and r.idempotency_key = 'bundle-refund:' || substr(l.idempotency_key, 8)
           ) then 'failed' else 'success' end) as status
      from wallet_ledger_entries l
      left join lateral (
        select true as linked,
               array_agg(t.mobile_number::text order by t.mobile_number) as mobile_numbers,
               array_agg(t.id::text order by t.mobile_number) as transaction_ids,
               min(t.bundle_id) as bundle_id,
               min(t.payment_reference) as payment_reference,
               min(t.failure_reason) as failure_reason,
               case when count(t.id) = 0 then null
                    when bool_or(t.status = 'failed') then 'failed'
                    when bool_or(t.status = 'pending') then 'pending'
                    else 'success' end as status
          from bundle_transactions t
         where t.tenant_id = l.tenant_id
           and left(l.idempotency_key, length('bundle:' || l.tenant_id || ':')) = 'bundle:' || l.tenant_id || ':'
           and t.payment_reference = substr(l.idempotency_key, length('bundle:' || l.tenant_id || ':') + 1)
      ) p on l.category = 'data_bundle' and l.direction = 'debit'
     where l.tenant_id = ?
    union all
    select t.id::text, null, null, 'data_bundle', 'debit', t.amount_kobo, null,
           null, null, t.created_at,
           t.bundle_id, array[t.mobile_number::text], array[t.id::text],
           t.payment_reference, t.failure_reason, t.status
      from bundle_transactions t
     where t.tenant_id = ?
       and not exists (
         select 1 from wallet_ledger_entries l
          where l.tenant_id = t.tenant_id and l.idempotency_key = 'bundle:' || t.tenant_id || ':' || t.payment_reference
       )
  ), typed as (
    select h.*,
           case when h.category = 'top_up' then 'top_up'
                when h.category = 'data_bundle' then 'bundle'
                when h.category = 'refund' then 'refund'
                when h.category in ('sms', 'whatsapp', 'voice', 'ai') then 'message'
                else 'other' end as type,
           b.code as bundle_code, b.name as bundle_name
      from history h
      left join bundle_catalog b on b.id = h.bundle_id
  )`;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function whereFrom(filters?: TransactionHistoryFilters): { sql: string; params: unknown[] } | null {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters?.status) { conditions.push('status = ?'); params.push(filters.status); }
  if (filters?.type) { conditions.push('type = ?'); params.push(filters.type); }
  if (filters?.bundleIds) {
    if (!filters.bundleIds.length) return null;
    conditions.push(`type = 'bundle' and bundle_id in (${filters.bundleIds.map(() => '?').join(', ')})`);
    params.push(...filters.bundleIds);
  }
  if (filters?.from) { conditions.push('created_at >= ?'); params.push(filters.from); }
  if (filters?.to) { conditions.push('created_at <= ?'); params.push(filters.to); }
  const search = filters?.search?.trim();
  if (search) {
    const q = `%${escapeLike(search)}%`;
    const fields = [
      'reason', 'reference', 'id', 'payment_reference', 'bundle_code', 'bundle_name',
      "array_to_string(mobile_numbers, ' ')", "array_to_string(transaction_ids, ' ')",
    ];
    conditions.push(`(${fields.map((f) => `${f} ilike ?`).join(' or ')})`);
    params.push(...fields.map(() => q));
  }
  return { sql: conditions.length ? `where ${conditions.join(' and ')}` : '', params };
}

function toRow(r: Raw): TransactionHistoryRow {
  return {
    id: r.id,
    ledgerEntryId: r.ledger_entry_id,
    type: r.type as TransactionHistoryType,
    category: r.category as WalletLedgerCategory,
    direction: r.direction as WalletLedgerDirection,
    amountKobo: Number(r.amount_kobo),
    balanceAfterKobo: r.balance_after_kobo == null ? null : Number(r.balance_after_kobo),
    status: r.status as TransactionHistoryStatus,
    reason: r.reason,
    reference: r.reference,
    bundleId: r.bundle_id,
    mobileNumbers: r.mobile_numbers ?? [],
    transactionIds: r.transaction_ids ?? [],
    paymentReference: r.payment_reference,
    failureReason: r.failure_reason,
    createdAt: new Date(r.created_at),
  };
}

@Injectable()
export class MikroTransactionHistoryRepository implements TransactionHistoryRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async list(tenantId: string, filters?: TransactionHistoryFilters): Promise<{ items: TransactionHistoryRow[]; total: number }> {
    const where = whereFrom(filters);
    if (!where) return { items: [], total: 0 };
    const connection = (await getAuthOrm(this.config.db)).em.getConnection();
    const base = [tenantId, tenantId, ...where.params];

    const page = filters?.page ?? 1;
    const limit = filters?.limit ?? 50;
    const [[{ count }], rows] = await Promise.all([
      connection.execute<Array<{ count: number }>>(
        `${HISTORY} select count(*)::int as count from typed ${where.sql}`,
        base,
      ),
      connection.execute<Raw[]>(
        `${HISTORY} select * from typed ${where.sql}
          order by created_at desc, seq desc nulls last, id desc
          limit ? offset ?`,
        [...base, limit, (page - 1) * limit],
      ),
    ]);
    return { items: rows.map(toRow), total: Number(count) };
  }
}
