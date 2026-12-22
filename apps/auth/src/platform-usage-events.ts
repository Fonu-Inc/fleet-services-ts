import { randomUUID } from 'node:crypto';

export const COST_KINDS = ['sms', 'kyc', 'whatsapp', 'email', 'storage', 'servers', 'ingest_ip'] as const;
export type CostKind = (typeof COST_KINDS)[number];
export type PlatformUsageKind = CostKind | 'invoice' | 'reconciliation';

export type UsageActorType = 'user' | 'system' | 'job';
export type UsagePaidFrom = 'subscription' | 'm2m_licence' | 'tenant_wallet' | 'fonu';

/** tenant_id may be null: an application's tenant and the licence period are resolved on insert. */
export type PlatformUsageEvent = {
  occurredAt: Date;
  kind: PlatformUsageKind;
  purpose: string;
  tenantId: string | null;
  subjectType: string | null;
  subjectId: string | null;
  provider: string;
  providerReference: string | null;
  units: number;
  unitName: string;
  recipientNetwork?: string | null;
  outcome: string | null;
  isRetry: boolean;
  /** Unique across the log; a repeat adds nothing. */
  sourceId: string;
  /** Defaults to system. */
  actorType?: UsageActorType;
  actorId?: string | null;
  /** Left out, it follows the wallet charge, then whether there is a tenant. */
  paidFrom?: UsagePaidFrom;
  /** The reference the tenant's wallet was charged under. */
  chargeReference?: string | null;
  reversesEventId?: string | null;
  billedAmountKobo?: number | null;
  details?: Record<string, unknown>;
};

export interface PlatformUsageRepository {
  append(event: PlatformUsageEvent): Promise<{ id: string; created: boolean }>;
  /** Fills in a later outcome (a delivery receipt); a final outcome is never overwritten. */
  recordOutcome(kind: PlatformUsageKind, provider: string, providerReference: string, outcome: string): Promise<boolean>;
}

export const PLATFORM_USAGE_REPOSITORY = Symbol('PLATFORM_USAGE_REPOSITORY');

export const FINAL_USAGE_OUTCOMES = ['delivered', 'failed', 'rejected'] as const;

/** Kinds where a second row for the same subject and purpose means the send or check was repeated. */
export const RETRY_BY_SUBJECT: readonly PlatformUsageKind[] = ['sms', 'kyc'];

type Execute = (sql: string, params: unknown[]) => Promise<unknown>;

/** Idempotent on source_id: returns the new row's id, or nothing for a repeat. */
export async function insertPlatformUsageEvent(execute: Execute, event: PlatformUsageEvent): Promise<string | null> {
  const occurredAt = event.occurredAt.toISOString();
  const retrySubject = RETRY_BY_SUBJECT.includes(event.kind) ? event.subjectId : null;
  const rows = (await execute(
    `with resolved as (
       select coalesce(?::varchar,
         (select a.tenant_id from onboarding_applications a where ?::varchar = 'application' and a.id = ?::varchar)) as tenant_id
     ),
     charge as (
       select w.id from wallet_ledger_entries w join resolved r on r.tenant_id = w.tenant_id
        where w.idempotency_key = 'usage:' || ?::varchar and w.amount_kobo > 0
     )
     insert into platform_usage_events
       (id, occurred_at, kind, purpose, tenant_id, subject_type, subject_id, licence_period_id, provider,
        provider_reference, units, unit_name, recipient_network, outcome, is_retry, source_id,
        actor_type, actor_id, paid_from, wallet_ledger_entry_id, reverses_event_id, billed_amount_kobo, details)
     select ?, ?::timestamptz, ?, ?, r.tenant_id, ?, ?,
       (select p.id from tenant_licence_periods p
         where p.tenant_id = r.tenant_id
           and (?::timestamptz at time zone 'Africa/Lagos')::date between p.period_start and p.period_end
         order by p.period_start desc limit 1),
       ?, ?, ?, ?, ?, ?,
       ?::boolean or (?::varchar is not null and exists (
         select 1 from platform_usage_events e
          where e.kind = ? and e.purpose = ? and e.subject_type = ?::varchar and e.subject_id = ?::varchar
            and e.occurred_at < ?::timestamptz)),
       ?, ?, ?,
       coalesce(?::varchar, case when exists (select 1 from charge) then 'tenant_wallet'
                                 when r.tenant_id is null then 'fonu' else 'subscription' end),
       -- A resend rides on the first charge, so the amount the tenant paid is counted once.
       (select c.id from charge c where not exists (select 1 from platform_usage_events e where e.wallet_ledger_entry_id = c.id)),
       ?::uuid, ?::bigint, ?::jsonb
     from resolved r
     on conflict (source_id) do nothing
     returning id`,
    [
      event.tenantId, event.subjectType, event.subjectId, event.chargeReference ?? null,
      randomUUID(), occurredAt, event.kind, event.purpose, event.subjectType, event.subjectId,
      occurredAt,
      event.provider, event.providerReference, event.units, event.unitName, event.recipientNetwork ?? null, event.outcome,
      event.isRetry, retrySubject,
      event.kind, event.purpose, event.subjectType, retrySubject, occurredAt,
      event.sourceId, event.actorType ?? 'system', event.actorId ?? null,
      event.paidFrom ?? null,
      event.reversesEventId ?? null, event.billedAmountKobo ?? null, JSON.stringify(event.details ?? {}),
    ],
  )) as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}
