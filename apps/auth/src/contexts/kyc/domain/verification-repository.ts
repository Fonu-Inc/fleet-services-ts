import type {
  KycFinalState,
  KycIdentifier,
  KycStoredCheckResult,
  KycSubjectType,
  KycVerification,
  KycVerificationRequest,
  KycVerificationState,
  OcrOutcome,
} from './verification';

export type NewKycVerification = KycVerificationRequest & {
  id: string;
  idempotencyKey: string;
};

/** Everything a run may change; attempts are the claim's business. */
export type KycVerificationUpdate = {
  state?: KycVerificationState;
  identificationNumber?: KycIdentifier | null;
  ocrOutcome?: OcrOutcome;
  contradiction?: string | null;
  nextAttemptAt?: Date | null;
  leaseUntil?: Date | null;
};

export interface KycVerificationRepository {
  create(input: NewKycVerification, now: Date): Promise<KycVerification>;
  findById(id: string): Promise<KycVerification | null>;
  /** A replay with the same key answers the first row, whatever state it is in. */
  findByIdempotencyKey(key: string): Promise<KycVerification | null>;
  /** The row still running for this subject, so a second one is never started. */
  findLiveForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null>;
  /** The newest row for a subject, whatever state it reached. */
  findLatestForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null>;
  /** `for update skip locked`: two pods never run the same row, and a crashed pod's rows return when the lease expires. */
  claimDue(now: Date, limit: number, leaseMs: number): Promise<KycVerification[]>;
  /** The same claim for one named row, used by the fire-and-forget first attempt. */
  claim(id: string, now: Date, leaseMs: number): Promise<KycVerification | null>;
  /** Every write carries its lease: a runner whose lease expired changes nothing. */
  update(
    id: string,
    update: KycVerificationUpdate,
    now: Date,
    lease: Date,
  ): Promise<KycVerification | null>;
  /** Writes a final state once, and only under the claim that produced it. */
  saveFinal(
    id: string,
    state: KycFinalState,
    now: Date,
    lease: Date,
  ): Promise<boolean>;
  /** Gives a claimed, unfinished row back unrun: the attempt the claim counted is returned. */
  handBack(id: string, nextAttemptAt: Date, now: Date, lease: Date): Promise<boolean>;
  markDelivered(id: string, now: Date, lease: Date): Promise<boolean>;
  resultsFor(verificationId: string): Promise<KycStoredCheckResult[]>;
  /** Replaces the row for the same check and reference, so a retry does not stack. */
  saveResults(
    results: readonly KycStoredCheckResult[],
    lease: Date,
  ): Promise<boolean>;
  /** Drops a check's outage rows before its retry writes the real answer. */
  clearUnavailable(
    verificationId: string,
    check: KycStoredCheckResult['check'],
    lease: Date,
  ): Promise<void>;
}

export const KYC_VERIFICATION_REPOSITORY = Symbol('KYC_VERIFICATION_REPOSITORY');
