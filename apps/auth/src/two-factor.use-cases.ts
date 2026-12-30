import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SecretCipherService, generateTotpSecret, matchTotpStep, totpEnrolmentUri, verifyTotp } from '@shared/crypto';
import { Role, normalizeRole } from '@shared/rbac';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { PASSKEY_REPOSITORY, type PasskeyRepository } from './passkey.repository';
import {
  isTwoFactorActive,
  TWO_FACTOR_REPOSITORY,
  withoutAuthenticator,
  type TwoFactorRepository,
} from './two-factor.repository';
import {
  SYSTEM_SETTINGS_REPOSITORY,
  type SystemSettingsRepository,
} from './system-settings.repository';
import { checkCodeAttempt } from './two-factor-attempts';

export const RECOVERY_CODE_COUNT = 8;
export const TOTP_ISSUER = 'FleetPro';

const ADMIN_ROLES: string[] = [
  Role.SUPER_ADMIN, Role.SYSTEM_ADMIN, Role.PLATFORM_ADMIN, Role.GOVERNANCE_OFFICER, Role.ORDER_MANAGER, Role.CUSTOMER_SUPPORT_PARTNER,
];

/** The authenticator entry's title: one email can hold several profiles, and each gets its own entry. */
export function totpIssuer(role: string): string {
  const r = normalizeRole(role) ?? role;
  const profile = r === Role.INSTALLER ? 'Installer'
    : r === Role.DEVICE_PARTNER ? 'Device partner'
    : r === Role.OWNER_OPERATOR ? 'Owner operator'
    : ADMIN_ROLES.includes(r) ? 'Admin'
    : 'Enterprise';
  return `${TOTP_ISSUER} ${profile}`;
}

export class TwoFactorAlreadyEnrolledError extends Error {
  constructor() {
    super('Two-factor is already set up for this account');
  }
}

export class TwoFactorNotEnrolledError extends Error {
  constructor() {
    super('Two-factor has not been set up for this account');
  }
}

export class InvalidTwoFactorCodeError extends Error {
  constructor() {
    super('That code is not valid');
  }
}

export class TwoFactorRequiredError extends Error {
  constructor() {
    super('Two-factor is required for this account and cannot be turned off');
  }
}

/**
 * Starts enrolment. Returns the secret once, as a QR-scannable URI.
 *
 * The enrolment is stored unconfirmed: until a correct code proves the
 * authenticator was actually set up, the account is not treated as protected.
 * Enrolling and then closing the tab must not lock anybody out.
 */
@Injectable()
export class BeginTwoFactorEnrolmentUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly repository: TwoFactorRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(PASSKEY_REPOSITORY) private readonly passkeys: PasskeyRepository,
  ) {}

  async execute(accessToken: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);

    const [existing, passkeys] = await Promise.all([this.repository.findByUserId(actor.id), this.passkeys.listFor(actor.id)]);
    if (existing !== null && existing.confirmedAt !== null) {
      throw new TwoFactorAlreadyEnrolledError();
    }

    const secret = generateTotpSecret();
    const now = new Date();
    await this.repository.save({
      userId: actor.id,
      secretCiphertext: this.cipher.encrypt(secret).ciphertext,
      confirmedAt: null,
      // Issued at confirmation, not now: codes shown before the app is proven
      // to work would be written down for an enrolment that never completed.
      // An account with a passkey already has its codes, and keeps them.
      recoveryCodeHashes: passkeys.length > 0 ? (existing?.recoveryCodeHashes ?? []) : [],
      lastUsedStep: null,
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    return {
      status: true,
      message: 'Scan this with your authenticator app, then confirm a code',
      data: {
        // The only time either is readable. Neither is stored in the clear.
        secret,
        otpauthUri: totpEnrolmentUri({ secret, accountName: actor.email, issuer: totpIssuer(actor.role) }),
      },
    };
  }
}

@Injectable()
export class ConfirmTwoFactorEnrolmentUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly repository: TwoFactorRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
  ) {}

  async execute(accessToken: string, code: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);

    const enrolment = await this.repository.findByUserId(actor.id);
    if (!enrolment?.secretCiphertext) throw new TwoFactorNotEnrolledError();
    if (enrolment.confirmedAt !== null) throw new TwoFactorAlreadyEnrolledError();

    const secret = this.cipher.decrypt(enrolment.secretCiphertext);
    const step = await checkCodeAttempt(this.repository, actor.id, () => matchTotpStep(secret, code));
    if (step === null) throw new InvalidTwoFactorCodeError();

    const recoveryCodes = enrolment.recoveryCodeHashes.length > 0 ? [] : mintRecoveryCodes();
    const saved = await this.repository.saveIfVersion({
      ...enrolment,
      confirmedAt: new Date(),
      recoveryCodeHashes: [...enrolment.recoveryCodeHashes, ...recoveryCodes.map(hashRecoveryCode)],
      lastUsedStep: step,
      version: enrolment.version + 1,
      updatedAt: new Date(),
    }, enrolment.version);
    if (!saved) throw new TwoFactorAlreadyEnrolledError();

    return {
      status: true,
      message: 'Two-factor is now on for this account',
      data: {
        // Shown once. Only hashes are kept, so they cannot be listed again. Empty when the account already has some.
        recoveryCodes,
      },
    };
  }
}

@Injectable()
export class DisableTwoFactorUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly repository: TwoFactorRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(SYSTEM_SETTINGS_REPOSITORY) private readonly settings: SystemSettingsRepository,
    @Inject(PASSKEY_REPOSITORY) private readonly passkeys: PasskeyRepository,
  ) {}

  async execute(accessToken: string, code: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);

    const enrolment = await this.repository.findByUserId(actor.id);
    if (!isTwoFactorActive(enrolment)) throw new TwoFactorNotEnrolledError();

    // A current code is required to turn it off. Otherwise a stolen session is
    // enough to remove the control that exists to contain a stolen session.
    const secret = this.cipher.decrypt(enrolment.secretCiphertext);
    const valid = await checkCodeAttempt(this.repository, actor.id, () => verifyTotp(secret, code) || null);
    if (!valid) throw new InvalidTwoFactorCodeError();

    const platform = await this.settings.get();
    if (platform?.security?.requireTwoFactor) throw new TwoFactorRequiredError();

    // The recovery codes serve the passkeys too, so they go only with the last of the two.
    if ((await this.passkeys.listFor(actor.id)).length > 0) {
      await this.repository.save(withoutAuthenticator(enrolment, actor.id, enrolment.recoveryCodeHashes));
    } else {
      await this.repository.deleteByUserId(actor.id);
    }
    return { status: true, message: 'Two-factor is off for this account', data: null };
  }
}

@Injectable()
export class GetTwoFactorStatusUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly repository: TwoFactorRepository,
    @Inject(SYSTEM_SETTINGS_REPOSITORY) private readonly settings: SystemSettingsRepository,
  ) {}

  async execute(accessToken: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);
    const [enrolment, platform] = await Promise.all([
      this.repository.findByUserId(actor.id),
      this.settings.get(),
    ]);

    return {
      status: true,
      message: 'success',
      data: {
        enrolled: isTwoFactorActive(enrolment),
        pendingConfirmation: Boolean(enrolment?.secretCiphertext) && enrolment?.confirmedAt === null,
        requiredByPlatform: platform?.security?.requireTwoFactor ?? false,
        recoveryCodesRemaining: enrolment?.recoveryCodeHashes.length ?? 0,
      },
    };
  }
}

/**
 * Groups of five, so a person reading one aloud or typing it from paper does
 * not lose their place.
 */
export function mintRecoveryCode(): string {
  const raw = randomBytes(8).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
}

export function mintRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, mintRecoveryCode);
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(code.trim().toLowerCase()).digest('hex');
}

/**
 * Finds and consumes a recovery code, returning the remaining hashes.
 *
 * Single use: a code that has been used is removed, so a written-down list
 * cannot be replayed. Returns null when nothing matched.
 */
export function consumeRecoveryCode(
  candidate: string,
  hashes: string[],
): string[] | null {
  const target = Buffer.from(hashRecoveryCode(candidate), 'hex');
  const remaining: string[] = [];
  let matched = false;

  for (const hash of hashes) {
    const stored = Buffer.from(hash, 'hex');
    if (
      !matched
      && stored.length === target.length
      && timingSafeEqual(stored, target)
    ) {
      matched = true;
      continue;
    }
    remaining.push(hash);
  }

  return matched ? remaining : null;
}
