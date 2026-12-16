import { randomUUID } from 'node:crypto';

export type PlatformUsageKind = 'sms' | 'kyc';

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
  recipientNetwork: string | null;
  outcome: string;
  isRetry: boolean;
  sourceId: string;
};

export interface PlatformUsageRepository {
  append(event: PlatformUsageEvent): Promise<void>;
  /** Fills in a later outcome (an SMS receipt); a final outcome is never overwritten. */
  recordOutcome(kind: PlatformUsageKind, provider: string, providerReference: string, outcome: string): Promise<boolean>;
}

export const PLATFORM_USAGE_REPOSITORY = Symbol('PLATFORM_USAGE_REPOSITORY');

export const FINAL_USAGE_OUTCOMES = ['delivered', 'failed', 'rejected'] as const;

type Execute = (sql: string, params: unknown[]) => Promise<unknown>;

/** Idempotent on source_id. Retry: flagged by the sender, or an earlier row for the same subject and purpose. */
export async function insertPlatformUsageEvent(execute: Execute, event: PlatformUsageEvent): Promise<void> {
  const occurredAt = event.occurredAt.toISOString();
  await execute(
    `with resolved as (
       select coalesce(?::varchar,
         (select a.tenant_id from onboarding_applications a where ?::varchar = 'application' and a.id = ?::varchar)) as tenant_id
     )
     insert into platform_usage_events
       (id, occurred_at, kind, purpose, tenant_id, subject_type, subject_id, licence_period_id, provider,
        provider_reference, units, recipient_network, outcome, is_retry, source_id)
     select ?, ?::timestamptz, ?, ?, r.tenant_id, ?, ?,
       (select p.id from tenant_licence_periods p
         where p.tenant_id = r.tenant_id
           and (?::timestamptz at time zone 'Africa/Lagos')::date between p.period_start and p.period_end
         order by p.period_start desc limit 1),
       ?, ?, ?, ?, ?,
       ?::boolean or (?::varchar is not null and exists (
         select 1 from platform_usage_events e
          where e.kind = ? and e.purpose = ? and e.subject_type = ?::varchar and e.subject_id = ?::varchar
            and e.occurred_at < ?::timestamptz)),
       ?
     from resolved r
     on conflict (source_id) do nothing`,
    [
      event.tenantId, event.subjectType, event.subjectId,
      randomUUID(), occurredAt, event.kind, event.purpose, event.subjectType, event.subjectId,
      occurredAt,
      event.provider, event.providerReference, event.units, event.recipientNetwork, event.outcome,
      event.isRetry, event.subjectId,
      event.kind, event.purpose, event.subjectType, event.subjectId, occurredAt,
      event.sourceId,
    ],
  );
}
