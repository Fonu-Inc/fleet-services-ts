import { Inject, Injectable, Optional } from "@nestjs/common";
import { PIN_REPOSITORY, type PinRepository } from "../../../../../pin.repository";
import { TenantOrganizationTypeReader } from "../../../../../tenant-organization-type.reader";
import { InvalidAccessTokenError } from "../../domain/errors/invalid-access-token.error";
import { SESSION_POLICY_READER, type SessionPolicyReader } from "../../domain/ports/session-policy.port";
import {
  TOKEN_SERVICE,
  type TokenService,
} from "../../domain/ports/token-service.port";
import {
  USER_REPOSITORY,
  type UserRepository,
} from "../../domain/ports/user-repository.port";
import { resolveActorUser } from "./support/resolve-actor-user";

@Injectable()
export class GetMeUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Optional()
    @Inject(TenantOrganizationTypeReader)
    private readonly organizationTypes?: TenantOrganizationTypeReader,
    @Optional()
    @Inject(PIN_REPOSITORY)
    private readonly pins?: PinRepository,
    @Optional()
    @Inject(SESSION_POLICY_READER)
    private readonly policy?: SessionPolicyReader,
  ) {}

  async execute(authorizationHeader?: string) {
    const token = this.extractBearerToken(authorizationHeader);
    if (!token) {
      throw new InvalidAccessTokenError();
    }
    const caller = this.tokenService.resolveAccessToken(token);
    if (!caller) {
      throw new InvalidAccessTokenError();
    }
    const [actor, typeByToken, pinHash, idleMinutes] = await Promise.all([
      resolveActorUser(token, this.tokenService, this.userRepo),
      this.organizationTypes?.of(caller.tenantId),
      this.pins?.findHash(caller.id),
      this.policy?.mobileIdleTimeoutMinutes?.(),
    ]);
    // The stored account wins over a token issued before it moved organisation.
    const organizationType = actor.tenantId === caller.tenantId ? typeByToken : await this.organizationTypes?.of(actor.tenantId);

    return {
      id: actor.id,
      email: actor.email,
      fullName: actor.profile?.fullName ?? null,
      role: actor.role,
      tenantId: actor.tenantId,
      organizationType: organizationType ?? null,
      accountStatus: actor.accountStatus,
      hasPin: pinHash != null,
      // The mobile app signs out locally after this many idle days, matching the server.
      mobileSessionIdleDays: idleMinutes == null ? null : idleMinutes / (24 * 60),
      tokenPreview: authorizationHeader?.slice(0, 18) ?? null,
    };
  }

  private extractBearerToken(header?: string) {
    if (!header) {
      return null;
    }

    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) {
      return null;
    }

    return token;
  }
}
