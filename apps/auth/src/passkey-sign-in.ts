import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { AuthUser } from './contexts/auth/session/domain/entities/auth-user.entity';
import type { PasskeyRepository, StoredPasskey } from './passkey.repository';
import { CHALLENGE_TTL_SECONDS } from './two-factor-login';
import { PasskeyRejectedError, answeredChallenge, readCredential, verifyPasskeySignature, type RelyingParty } from './webauthn';

const logger = new Logger('PasskeySignIn');

/** Carries whose sign-in it was for the audit trail, as a wrong code does. */
export class PasskeyRefusedError extends Error {
  constructor(readonly user: AuthUser) {
    super('That passkey did not work. Try again or use another way.');
  }
}

export const userHandle = (userId: string) => Buffer.from(userId).toString('base64url');

/** Derived from the ticket the password step signed, so a passkey answers that sign-in only and dies with it. */
const challengeFor = (challengeToken: string) => createHash('sha256').update(challengeToken).digest('base64url');

/** What the browser needs to use one of these passkeys as the second step. */
export function passkeyRequestOptions(challengeToken: string, passkeys: StoredPasskey[], rp: RelyingParty) {
  return {
    challenge: challengeFor(challengeToken),
    timeout: CHALLENGE_TTL_SECONDS * 1000,
    rpId: rp.id,
    allowCredentials: passkeys.map((p) => ({ type: 'public-key', id: p.credentialId })),
    userVerification: 'required',
  };
}

export type PasskeyRequestOptions = ReturnType<typeof passkeyRequestOptions>;

/** Throws unless one of the user's own passkeys signed this sign-in. */
export async function checkPasskey(
  repository: PasskeyRepository,
  input: { user: AuthUser; passkeys: StoredPasskey[]; challengeToken: string; credential: unknown; rp: RelyingParty },
): Promise<void> {
  const { user, passkeys, challengeToken, rp } = input;
  try {
    const credential = readCredential(input.credential);
    if (answeredChallenge(credential, 'webauthn.get', rp) !== challengeFor(challengeToken)) {
      throw new PasskeyRejectedError('answers another sign-in');
    }
    const id = Buffer.from(credential.id, 'base64url').toString('base64url');
    const passkey = passkeys.find((p) => p.credentialId === id);
    // Only a passkey the device can offer by itself names its account.
    const handle = credential.response.userHandle;
    if (!passkey || (handle && handle !== userHandle(user.id))) throw new PasskeyRejectedError('not on this account');
    const signCount = verifyPasskeySignature(credential, passkey.publicKey, rp);
    if (!(await repository.markUsed(passkey.id, signCount, new Date()))) throw new PasskeyRejectedError('sign count went back');
  } catch (error) {
    if (!(error instanceof PasskeyRejectedError)) throw error;
    logger.warn(`passkey_sign_in_rejected:${error.message}`);
    throw new PasskeyRefusedError(user);
  }
}
