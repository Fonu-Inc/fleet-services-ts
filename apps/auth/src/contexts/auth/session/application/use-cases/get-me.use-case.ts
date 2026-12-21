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
    const actor = await resolveActorUser(token, this.tokenService, this.userRepo);

    return {
      id: actor.id,
      email: actor.email,
      fullName: actor.profile?.fullName ?? null,
      role: actor.role,
      tenantId: actor.tenantId,
      organizationType: (await this.organizationTypes?.of(actor.tenantId)) ?? null,
      accountStatus: actor.accountStatus,
      hasPin: this.pins ? (await this.pins.findHash(actor.id)) !== null : false,
      // The mobile app signs out locally after this many idle days, matching the server.
      mobileSessionIdleDays: this.policy?.mobileIdleTimeoutMinutes ? (await this.policy.mobileIdleTimeoutMinutes()) / (24 * 60) : null,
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
