import { Inject, Injectable } from '@nestjs/common';
import {
  ORGANIZATION_SETTINGS_REPOSITORY,
  type OrganizationSettingsRepository,
} from './contexts/auth/session/domain/ports/organization-settings.repository.port';
import type { SessionPolicyReader } from './contexts/auth/session/domain/ports/session-policy.port';
import type { RegistrationPolicy } from './contexts/onboarding/domain/ports/registration-policy.port';
import {
  SYSTEM_SETTINGS_REPOSITORY,
  type SystemSettingsRepository,
} from './system-settings.repository';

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
  private cached: { minutes: number | null; maintenance: boolean; registration: boolean; expiresAt: number } | null = null;

  constructor(
    @Inject(SYSTEM_SETTINGS_REPOSITORY)
    private readonly settings: SystemSettingsRepository,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY)
    private readonly organizations: OrganizationSettingsRepository,
  ) {}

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

  async maintenanceMode(): Promise<boolean> {
    return (await this.read())?.maintenance ?? false;
  }

  async registrationOpen(): Promise<boolean> {
    return (await this.read())?.registration ?? true;
  }

  private async read() {
    const now = Date.now();
    if (this.cached && this.cached.expiresAt > now) return this.cached;

    try {
      const settings = await this.settings.get();
      const minutes = settings?.security?.sessionTimeoutMinutes ?? null;
      this.cached = {
        minutes: typeof minutes === 'number' && minutes > 0 ? minutes : null,
        maintenance: settings?.features?.maintenanceMode === true,
        registration: settings?.features?.allowNewTenantRegistration !== false,
        expiresAt: now + CACHE_TTL_MS,
      };
      return this.cached;
    } catch {
      return null;
    }
  }
}
