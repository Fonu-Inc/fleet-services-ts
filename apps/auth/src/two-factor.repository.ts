/**
 * An account's authenticator, and the recovery codes it shares with the
 * account's passkeys. With passkeys alone the row has codes and no authenticator.
 */
export type StoredTwoFactorEnrolment = {
  userId: string;
  /** Encrypted at rest. A leaked row must not yield working codes. Empty when no authenticator was set up. */
  secretCiphertext: string;
  /** Null until the first correct code proves the app was set up. */
  confirmedAt: Date | null;
  /** Hashed, single-use. Used when the authenticator is lost. */
  recoveryCodeHashes: string[];
  /** The time step of the last code accepted at sign-in, so it is not accepted twice. */
  lastUsedStep: number | null;
  /** Moves on whenever the enrolment is used or replaced; a challenge names the version it expects. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type CodeAttemptPolicy = { limit: number; cooldownMs: number; dailyLimit: number; windowMs: number };

export interface TwoFactorRepository {
  findByUserId(userId: string): Promise<StoredTwoFactorEnrolment | null>;
  save(enrolment: StoredTwoFactorEnrolment): Promise<void>;
  /** Writes only if the stored version is still `expectedVersion`. False when another use got there first. */
  saveIfVersion(enrolment: StoredTwoFactorEnrolment, expectedVersion: number): Promise<boolean>;
  deleteByUserId(userId: string): Promise<void>;
  /**
   * Claims one code attempt atomically, leaving the version alone so a
   * challenge outlives it. Every `limit`th attempt blocks codes for the
   * cooldown; the attempt that reaches `dailyLimit` blocks them until the
   * window that began with the first counted attempt ends. Null when claimed,
   * otherwise when codes are accepted again.
   */
  claimCodeAttempt(userId: string, now: Date, policy: CodeAttemptPolicy): Promise<Date | null>;
  /** A correct code: nothing counted, nothing blocked. */
  clearCodeAttempts(userId: string): Promise<void>;
}

export const TWO_FACTOR_REPOSITORY = Symbol('TWO_FACTOR_REPOSITORY');

/** The row of an account with no authenticator. */
export function withoutAuthenticator(
  existing: StoredTwoFactorEnrolment | null,
  userId: string,
  recoveryCodeHashes: string[],
): StoredTwoFactorEnrolment {
  const now = new Date();
  return {
    userId,
    secretCiphertext: '',
    confirmedAt: null,
    recoveryCodeHashes,
    lastUsedStep: null,
    version: (existing?.version ?? 0) + 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** Whether an authenticator is on, so its codes can satisfy a login. */
export function isTwoFactorActive(
  enrolment: StoredTwoFactorEnrolment | null,
): enrolment is StoredTwoFactorEnrolment {
  return enrolment !== null && enrolment.confirmedAt !== null;
}
