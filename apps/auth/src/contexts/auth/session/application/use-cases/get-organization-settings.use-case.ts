import { Inject, Injectable } from "@nestjs/common";
import {
  ORGANIZATION_SETTINGS_REPOSITORY,
  type OrganizationSettingsRepository,
  buildDefaultOrganizationSettings,
} from "../../domain/ports/organization-settings.repository.port";
import {
  TOKEN_SERVICE,
  type TokenService,
} from "../../domain/ports/token-service.port";
import {
  USER_REPOSITORY,
  type UserRepository,
} from "../../domain/ports/user-repository.port";
import {
  SESSION_POLICY_READER,
  type SessionPolicyReader,
} from "../../domain/ports/session-policy.port";
import { resolveActorUser } from "./support/resolve-actor-user";

@Injectable()
export class GetOrganizationSettingsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY)
    private readonly organizationRepo: OrganizationSettingsRepository,
    @Inject(SESSION_POLICY_READER)
    private readonly sessionPolicy: SessionPolicyReader,
  ) {}

  async execute(accessToken: string) {
    const actor = await resolveActorUser(
      accessToken,
      this.tokenService,
      this.userRepo,
    );

    const [settings, platformSessionTimeoutMinutes, effectiveSessionTimeoutMinutes] = await Promise.all([
      this.organizationRepo.findByTenantId(actor.tenantId),
      this.sessionPolicy.idleTimeoutMinutes(),
      this.sessionPolicy.idleTimeoutMinutes(actor.tenantId),
    ]);
    const stored = settings ?? buildDefaultOrganizationSettings(actor.tenantId);
    return {
      ...stored,
      security: { ...stored.security, platformSessionTimeoutMinutes, effectiveSessionTimeoutMinutes },
    };
  }
}
