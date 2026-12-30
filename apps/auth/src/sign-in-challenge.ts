import { createHmac, timingSafeEqual } from 'node:crypto';
import { AuthUser } from './contexts/auth/session/domain/entities/auth-user.entity';
import type { LoginAudience, LoginUseCase } from './contexts/auth/session/application/use-cases/login.use-case';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';

/**
 * The short-lived ticket between the password and the installer app's PIN step.
 * Signed rather than stored; the version makes it single use. Not an access token: it carries no role.
 */
export const CHALLENGE_TTL_SECONDS = 300;

export type SignInChallenge = { userId: string; audience: string; version: number; expiresAt: number };

export type Session = Awaited<ReturnType<LoginUseCase['issueSession']>>;

/** The installer app's own second step: enter the PIN, or choose one the first time. */
export type PinChallenge = { kind: 'pin'; step: 'pin' | 'set_pin'; challengeToken: string };

export class InvalidChallengeError extends Error {
  readonly code = 'sign_in_expired';

  constructor() {
    super('This sign-in has expired; start again');
  }
}

// Kept as it was, so tickets issued before this release still read. Access tokens share the secret; the label keeps them apart.
const SIGNING_LABEL = 'two-factor-challenge:';

export function issueChallengeToken(
  challenge: Omit<SignInChallenge, 'expiresAt'>,
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = CHALLENGE_TTL_SECONDS,
): string {
  const payload: SignInChallenge = { ...challenge, expiresAt: Math.floor(nowMs / 1000) + ttlSeconds };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded, secret)}`;
}

export function readChallengeToken(token: string, secret: string, nowMs = Date.now()): SignInChallenge | null {
  const [encoded, signature, ...rest] = token.split('.');
  if (!encoded || !signature || rest.length > 0) return null;
  if (!signatureMatches(encoded, signature, secret)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as Partial<SignInChallenge>;
    if (!isChallenge(payload) || payload.expiresAt * 1000 <= nowMs) return null;
    return payload;
  } catch {
    return null;
  }
}

/** The account as it is now: disabled, unverified or moved off this portal since the password step ends it. */
export async function admitAgain(
  users: UserRepository,
  login: LoginUseCase,
  audience: LoginAudience,
  userId: string,
): Promise<AuthUser> {
  const stored = await users.findById(userId);
  if (!stored || stored.accountStatus === 'disabled' || stored.emailVerificationToken) throw new InvalidChallengeError();
  const user = AuthUser.create({ id: stored.id, email: stored.email, role: stored.role, tenantId: stored.tenantId });
  if (!login.admits(user, audience)) throw new InvalidChallengeError();
  return user;
}

/** What the installer app's sign-in answers while the PIN is still owed. */
export function pinChallengeBody({ step, challengeToken }: PinChallenge) {
  return { pinRequired: true as const, step, challengeToken };
}

function isChallenge(payload: Partial<SignInChallenge>): payload is SignInChallenge {
  return typeof payload.userId === 'string'
    && typeof payload.audience === 'string'
    && Number.isInteger(payload.version)
    && typeof payload.expiresAt === 'number';
}

function sign(encoded: string, secret: string): string {
  return createHmac('sha256', secret).update(SIGNING_LABEL + encoded).digest('base64url');
}

function signatureMatches(encoded: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(sign(encoded, secret));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
