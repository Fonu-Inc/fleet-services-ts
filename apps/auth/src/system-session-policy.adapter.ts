import { Inject, Injectable, Optional, Logger } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { FeatureFlagsService } from './feature-flags.service';
import { TenantOrganizationTypeReader } from './tenant-organization-type.reader';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';
import {
  ORGANIZATION_SETTINGS_REPOSITORY,
  type OrganizationSettingsRepository,
} from './contexts/auth/session/domain/ports/organization-settings.repository.port';
import type { SessionPolicyReader } from './contexts/auth/session/domain/ports/session-policy.port';
import type { RegistrationPolicy } from './contexts/onboarding/domain/ports/registration-policy.port';
import {
  DEFAULT_MOBILE_SESSION_IDLE_DAYS,
  SYSTEM_SETTINGS_REPOSITORY,
  type SystemSettingsRepository,
} from './system-settings.repository';
import { errorMessage, orFallback } from '@shared/errors';

const CACHE_TTL_MS = 10_000;

/**
 * Reads the idle timeout, maintenance and registration switches an administrator set.
 *
 * Cached briefly: every refresh asks, and the answer changes when somebody
 * opens a settings page. An unreadable settings row means no timeout and no
 * maintenance and open registration, because refusing every session on a storage blip would lock the
 * platform out of itself.
 */
@Injectable()
export class SystemSessionPolicyAdapter implements SessionPolicyReader, RegistrationPolicy {
  private readonly logger = new Logger(SystemSessionPolicyAdapter.name);

  private cached: { minutes: number | null; mobileDays: number; maintenance: boolean; registration: boolean; expiresAt: number } | null = null;

  constructor(
    @Inject(SYSTEM_SETTINGS_REPOSITORY)
    private readonly settings: SystemSettingsRepository,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY)
    private readonly organizations: OrganizationSettingsRepository,
    @Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService,
    @Optional() @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboarding?: TenantOnboardingRepository,
    @Optional() @Inject(TenantOrganizationTypeReader) private readonly organizationTypes?: TenantOrganizationTypeReader,
  ) {}

  /** An unreadable organisation counts as open: the access check still refuses it on every request. */
  async accountTypeOpen(tenantId: string): Promise<boolean> {
    if (!this.flags || tenantId === SYSTEM_TENANT_ID) return true;
    if (this.organizationTypes) return this.flags.accountTypeOpen(await this.organizationTypes.of(tenantId));
    const organizationType = await this.onboarding
      ?.findByTenantId(tenantId)
      .then((record) => record?.organizationType ?? null)
      .catch(() => null);
    return this.flags.accountTypeOpen(organizationType);
  }

  async applicantTypeOpen(applicantType: string): Promise<boolean> {
    return this.flags ? this.flags.accountTypeOpen(applicantType) : true;
  }

  async idleTimeoutMinutes(tenantId?: string): Promise<number | null> {
    const platform = (await this.read())?.minutes ?? null;
    if (!tenantId) return platform;
    const own = await this.organizations
      .findByTenantId(tenantId)
      .then((settings) => settings?.security?.sessionTimeoutMinutes ?? null)
      .catch(() => null);
    if (typeof own !== 'number' || own <= 0) return platform;
    return platform === null ? own : Math.min(platform, own);
  }

  async mobileIdleTimeoutMinutes(): Promise<number> {
    return ((await this.read())?.mobileDays ?? DEFAULT_MOBILE_SESSION_IDLE_DAYS) * 24 * 60;
  }

  async maintenanceMode(): Promise<boolean> {
    return (await this.read())?.maintenance ?? false;
  }

  async registrationOpen(): Promise<boolean> {
    return (await this.read())?.registration ?? true;
  }

  private async read() {
    const now = Date.now();
    if (this.cached && this.cached.expiresAt > now) return this.cached;

    return orFallback(
      async () => {
        const settings = await this.settings.get();
        const minutes = settings?.security?.sessionTimeoutMinutes ?? null;
        const mobileDays = settings?.security?.mobileSessionIdleDays;
        this.cached = {
          minutes: typeof minutes === 'number' && minutes > 0 ? minutes : null,
          mobileDays: typeof mobileDays === 'number' && mobileDays > 0 ? mobileDays : DEFAULT_MOBILE_SESSION_IDLE_DAYS,
          maintenance: settings?.features?.maintenanceMode === true,
          registration: settings?.features?.allowNewTenantRegistration !== false,
          expiresAt: now + CACHE_TTL_MS,
        };
        return this.cached;
      },
      null,
      (error) => this.logger.warn(`system_settings_read_failed:${errorMessage(error)}`),
    );
  }
}
