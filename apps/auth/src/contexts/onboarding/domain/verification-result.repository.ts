import type { KybCheckResult } from '@auth/kyc';

/** A registry answer kept against its application, so an automated decision can still be explained months later. */
export type StoredVerificationResult = KybCheckResult & {
  id: string;
  applicationId: string;
};

export interface VerificationResultRepository {
  replaceForApplication(
    applicationId: string,
    results: StoredVerificationResult[],
  ): Promise<void>;
  findByApplicationId(
    applicationId: string,
  ): Promise<StoredVerificationResult[]>;
  deleteForApplication(applicationId: string): Promise<void>;
}

export const VERIFICATION_RESULT_REPOSITORY = Symbol(
  'VERIFICATION_RESULT_REPOSITORY',
);
