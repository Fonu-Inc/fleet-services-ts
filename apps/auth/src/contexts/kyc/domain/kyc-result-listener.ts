import type {
  KycStoredCheckResult,
  KycSubjectType,
  KycVerification,
} from './verification';

/**
 * Told the final state after it is saved, never before: a listener that ran on
 * an unsaved decision could approve on an answer the sweep then overwrites.
 *
 * It must be idempotent. A failed call or an auth restart makes the sweep hand
 * the same verification over again, and the second call must reach the same
 * place as the first.
 */
export interface KycResultListener {
  readonly subjectType: KycSubjectType;
  onFinal(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void>;
}
