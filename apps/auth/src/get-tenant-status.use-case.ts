import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  TOKEN_SERVICE,
  USER_REPOSITORY,
  InvalidAccessTokenError,
} from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { TENANT_SUSPENSION_REPOSITORY, type TenantSuspensionRepository } from './tenant-suspension.repository';
import { FirstPaymentReader } from './first-payment.reader';

export type TenantStatus = {
  tenantId: string;
  active: boolean;
  /** Suspended for non-payment: users still sign in, but only to pay. */
  paused: boolean;
  pausedSince: string | null;
  unpaidSince: string | null;
  /** Admin-onboarded and never paid: every screen waits for the first device request payment. */
  awaitingFirstPayment: boolean;
};

/**
 * Answers "is this tenant still active" for other services.
 *
 * Deliberately does not go through resolveActorUser, which throws on a disabled
 * account. A caller needs the answer as a value: a thrown 403 cannot be told
 * apart from auth being unreachable, and the two demand opposite handling.
 */
@Injectable()
export class GetTenantStatusUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Optional()
    @Inject(TENANT_SUSPENSION_REPOSITORY)
    private readonly suspensions?: TenantSuspensionRepository,
    @Optional()
    @Inject(FirstPaymentReader)
    private readonly firstPayment?: FirstPaymentReader,
  ) {}

  async execute(accessToken: string): Promise<TenantStatus> {
    const actor = this.tokenService.resolveAccessToken(accessToken);
    if (!actor) throw new InvalidAccessTokenError();

    const customer = !!actor.tenantId && actor.tenantId !== 'system';
    const [storedUser, suspension, awaitingFirstPayment] = await Promise.all([
      this.userRepository.findById(actor.id),
      actor.tenantId ? this.suspensions?.findOne(actor.tenantId) : null,
      customer ? this.firstPayment?.awaitingFirstPayment(actor.tenantId) : false,
    ]);
    const paused = suspension?.cause === 'non_payment';

    // A token whose user no longer exists is treated as inactive rather than as
    // an error. Suspension deletes nothing, but a deleted user must not keep
    // working in another service either.
    return {
      tenantId: actor.tenantId,
      active: storedUser !== null && storedUser.accountStatus !== 'disabled' && !paused,
      paused,
      pausedSince: paused && suspension ? suspension.suspendedAt.toISOString() : null,
      unpaidSince: paused && suspension ? suspension.unpaidSince : null,
      awaitingFirstPayment: !paused && awaitingFirstPayment === true,
    };
  }
}
