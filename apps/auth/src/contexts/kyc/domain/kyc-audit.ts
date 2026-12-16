import type { KybVerdict, KybVerificationCheck } from './kyc';
import type { PlatformUsageEvent } from '../../../platform-usage-events';

export const KYC_AUDIT_EVENTS = ['call', 'switch'] as const;
export type KycAuditEvent = (typeof KYC_AUDIT_EVENTS)[number];

export const KYC_AUDIT_OUTCOMES = ['answered', 'failed', 'skipped'] as const;
export type KycAuditOutcome = (typeof KYC_AUDIT_OUTCOMES)[number];

export const KYC_AUDIT_SUBJECT_TYPES = ['application', 'installer', 'partner'] as const;
export type KycAuditSubjectType = (typeof KYC_AUDIT_SUBJECT_TYPES)[number];

/** Lets a disputed approval be reconstructed without keeping vendor payloads. */
export type KycAuditLog = {
  /** Null until PR 2 ties rows to a verification. */
  verificationId: string | null;
  subjectType: KycAuditSubjectType | null;
  subjectId: string | null;
  /** Null on a switch, which has no single check. */
  check: KybVerificationCheck | null;
  provider: string;
  outcome: KycAuditOutcome;
  verdict: KybVerdict | null;
  /** Masked; the full identifier never enters the trail. */
  providerReference: string | null;
  latencyMs: number | null;
  reason: string | null;
  event: KycAuditEvent;
};

export type KycAuditEntry = KycAuditLog & {
  id: string;
  createdAt: Date;
};

/** No update or delete here, and the table refuses both. */
export interface KycAuditRepository {
  append(log: KycAuditLog): Promise<void>;
}

export const KYC_AUDIT_REPOSITORY = Symbol('KYC_AUDIT_REPOSITORY');

/** Filled by PR 2; null today. */
export type KycCallContext = {
  verificationId?: string | null;
  subjectType?: KycAuditSubjectType | null;
  subjectId?: string | null;
};

/** Only a call that reached a provider is billable; skips and switches are not. */
export function kycUsageEvent(auditId: string, occurredAt: Date, log: KycAuditLog): PlatformUsageEvent | null {
  if (log.event !== 'call' || log.outcome === 'skipped' || !log.check) return null;
  return {
    occurredAt,
    kind: 'kyc',
    purpose: log.check,
    tenantId: null,
    subjectType: log.subjectType,
    subjectId: log.subjectId,
    provider: log.provider,
    providerReference: log.providerReference,
    units: 1,
    recipientNetwork: null,
    outcome: log.outcome === 'answered' ? (log.verdict ?? 'answered') : 'failed',
    isRetry: false,
    sourceId: `kyc:${auditId}`,
  };
}
