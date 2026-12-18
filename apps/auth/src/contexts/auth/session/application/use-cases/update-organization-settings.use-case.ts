import { Inject, Injectable } from "@nestjs/common";
import { optionalFullAddressLine, requireCity, requireState } from "@shared/nigeria";
import { Role } from "@shared/rbac";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import {
  ORGANIZATION_SETTINGS_REPOSITORY,
  type OrganizationBranding,
  type OrganizationDefaults,
  type OrganizationSettings,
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
import { InvalidSettingsError } from "../../domain/errors/invalid-settings.error";
import {
  SESSION_POLICY_READER,
  type SessionPolicyReader,
} from "../../domain/ports/session-policy.port";
import { resolveActorUser } from "./support/resolve-actor-user";
import {
  ORGANIZATION_NAME_REGISTRY,
  sameOrganizationName,
  type OrganizationNameRegistry,
} from "@auth/onboarding/domain/organization-name-registry";

/** Each organisation type's owner; a guest owner operator is refused by the route's permission. */
const SETTINGS_OWNER_ROLES: readonly string[] = [Role.ENTERPRISE_ADMIN, Role.AGGREGATOR_ADMIN, Role.OWNER_OPERATOR];
import { assertValidBrandingColors, assertValidTimezone } from "./support/settings-validation";

export type UpdateOrganizationSettingsCommand = {
  accessToken: string;
  branding?: Partial<OrganizationBranding>;
  defaults?: Partial<OrganizationDefaults>;
  security?: { sessionTimeoutMinutes?: number | null };
};

@Injectable()
export class UpdateOrganizationSettingsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY)
    private readonly organizationRepo: OrganizationSettingsRepository,
    @Inject(SESSION_POLICY_READER)
    private readonly sessionPolicy: SessionPolicyReader,
    @Inject(ORGANIZATION_NAME_REGISTRY)
    private readonly organizationNames?: OrganizationNameRegistry,
  ) {}

  async execute(command: UpdateOrganizationSettingsCommand) {
    const actor = await resolveActorUser(
      command.accessToken,
      this.tokenService,
      this.userRepo,
    );

    if (!SETTINGS_OWNER_ROLES.includes(actor.role)) {
      throw new ForbiddenError(
        "Only the organisation's owner can update organization settings",
      );
    }

    const current =
      (await this.organizationRepo.findByTenantId(actor.tenantId)) ??
      buildDefaultOrganizationSettings(actor.tenantId);

    const merged: OrganizationSettings = {
      tenantId: actor.tenantId,
      branding: {
        organizationName:
          command.branding?.organizationName === undefined
            ? current.branding.organizationName
            : command.branding.organizationName,
        contactEmail:
          command.branding?.contactEmail === undefined
            ? current.branding.contactEmail
            : command.branding.contactEmail,
        billingEmail:
          command.branding?.billingEmail === undefined
            ? (current.branding.billingEmail ?? null)
            : command.branding.billingEmail,
        phoneNumber:
          command.branding?.phoneNumber === undefined
            ? current.branding.phoneNumber
            : command.branding.phoneNumber,
        address:
          command.branding?.address === undefined
            ? current.branding.address
            : optionalFullAddressLine(command.branding.address, "address", current.branding.address),
        ...placeOf(command.branding, current.branding),
        logoUrl:
          command.branding?.logoUrl === undefined
            ? current.branding.logoUrl
            : command.branding.logoUrl,
        profilePictureUrl:
          command.branding?.profilePictureUrl === undefined
            ? current.branding.profilePictureUrl
            : command.branding.profilePictureUrl,
        primaryColor:
          command.branding?.primaryColor === undefined
            ? current.branding.primaryColor
            : command.branding.primaryColor,
        secondaryColor:
          command.branding?.secondaryColor === undefined
            ? current.branding.secondaryColor
            : command.branding.secondaryColor,
        accentColor:
          command.branding?.accentColor === undefined
            ? current.branding.accentColor
            : command.branding.accentColor,
        successColor:
          command.branding?.successColor === undefined
            ? current.branding.successColor
            : command.branding.successColor,
        warningColor:
          command.branding?.warningColor === undefined
            ? current.branding.warningColor
            : command.branding.warningColor,
        destructiveColor:
          command.branding?.destructiveColor === undefined
            ? current.branding.destructiveColor
            : command.branding.destructiveColor,
        sidebarBackground:
          command.branding?.sidebarBackground === undefined
            ? current.branding.sidebarBackground
            : command.branding.sidebarBackground,
        sidebarText:
          command.branding?.sidebarText === undefined
            ? current.branding.sidebarText
            : command.branding.sidebarText,
        sidebarAccent:
          command.branding?.sidebarAccent === undefined
            ? current.branding.sidebarAccent
            : command.branding.sidebarAccent,
      },
      defaults: {
        timezone: command.defaults?.timezone ?? current.defaults.timezone,
        language: command.defaults?.language ?? current.defaults.language,
        currency: command.defaults?.currency ?? current.defaults.currency,
        dateFormat: command.defaults?.dateFormat ?? current.defaults.dateFormat,
        weekStartsOn:
          command.defaults?.weekStartsOn ?? current.defaults.weekStartsOn,
      },
      security: {
        sessionTimeoutMinutes:
          command.security?.sessionTimeoutMinutes === undefined
            ? (current.security?.sessionTimeoutMinutes ?? null)
            : command.security.sessionTimeoutMinutes,
      },
    };

    const own = command.security?.sessionTimeoutMinutes;
    if (typeof own === "number") {
      const platform = await this.sessionPolicy.idleTimeoutMinutes();
      if (platform !== null && own > platform) {
        throw new InvalidSettingsError(`Session timeout cannot be longer than the platform's ${platform} minutes`);
      }
    }

    assertValidTimezone(merged.defaults.timezone);
    assertValidBrandingColors(merged.branding);

    const renamed = !sameOrganizationName(merged.branding.organizationName, current.branding.organizationName);
    if (renamed) await this.organizationNames?.claim({ kind: "tenant", id: actor.tenantId }, merged.branding.organizationName);
    await this.organizationRepo.save(merged);
    if (renamed) await this.organizationNames?.syncTenant(actor.tenantId);
    return merged;
  }
}

/** State and city change together: a new state drops a city that was only checked against the old one. */
function placeOf(
  input: Partial<OrganizationBranding> | undefined,
  current: OrganizationBranding,
): Pick<OrganizationBranding, "state" | "city"> {
  const stateGiven = input?.state !== undefined;
  const state = stateGiven ? (input.state ? requireState(input.state) : null) : (current.state ?? null);
  if (input?.city !== undefined) return { state, city: input.city ? requireCity(input.city, state, false) : null };
  const city = stateGiven && state !== (current.state ?? null) ? null : (current.city ?? null);
  return { state, city };
}
