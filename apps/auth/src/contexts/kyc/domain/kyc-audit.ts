import type { KybVerdict, KybVerificationCheck } from './kyc';

export const KYC_AUDIT_EVENTS = ['call', 'switch'] as const;
export type KycAuditEvent = (typeof KYC_AUDIT_EVENTS)[number];

export const KYC_AUDIT_OUTCOMES = ['answered', 'failed', 'skipped'] as const;
export type KycAuditOutcome = (typeof KYC_AUDIT_OUTCOMES)[number];

export const KYC_AUDIT_SUBJECT_TYPES = ['application', 'installer', 'partner'] as const;
export type KycAuditSubjectType = (typeof KYC_AUDIT_SUBJECT_TYPES)[number];

/**
 * One line of the registry trail.
 *
 * Written for every provider that was asked, every provider that was passed
 * over, and every time the platform changed which provider it leads with. It is
 * what lets a disputed approval be reconstructed months later without keeping
 * the vendor payloads themselves.
 */
export type KycAuditLog = {
  /** Null until PR 2 ties a row to a verification run. */
  verificationId: string | null;
  subjectType: KycAuditSubjectType | null;
  subjectId: string | null;
  /** Null on a switch, which is about providers rather than one check. */
  check: KybVerificationCheck | null;
  provider: string;
  outcome: KycAuditOutcome;
  verdict: KybVerdict | null;
  /** Masked. The full identifier stays on the result, never in the trail. */
  providerReference: string | null;
  latencyMs: number | null;
  reason: string | null;
  event: KycAuditEvent;
};

export type KycAuditEntry = KycAuditLog & {
  id: string;
  createdAt: Date;
};

/**
 * Append-only by construction: there is no update and no delete here, and the
 * table itself refuses both.
 */
export interface KycAuditRepository {
  append(log: KycAuditLog): Promise<void>;
}

export const KYC_AUDIT_REPOSITORY = Symbol('KYC_AUDIT_REPOSITORY');

/** Which run a call belongs to. PR 2 fills these; today they are all null. */
export type KycCallContext = {
  verificationId?: string | null;
  subjectType?: KycAuditSubjectType | null;
  subjectId?: string | null;
};
