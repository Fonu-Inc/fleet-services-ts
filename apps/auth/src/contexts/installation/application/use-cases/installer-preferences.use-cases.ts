import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { Role } from '@shared/rbac';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import {
  changedDisplayPreferences,
  displayPreferencesOf,
  installerSetAvailability,
  type InstallerDisplayPreferences,
  type PreferenceChange,
} from '@auth/installation/domain/installer-preferences';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { INSTALLER_PROFILES, type InstallerProfiles } from '@auth/installation/domain/ports/installer-profiles.port';
import { ActivityLogService } from '../../../../activity-log.service';
import { availabilityHistoryPage } from './support/installer-admin.support';
import { currentInstaller } from './support/current-installer';

const availabilityView = ({ availability, availabilityChangedAt }: Pick<StoredInstaller, 'availability' | 'availabilityChangedAt'>) => ({
  availability,
  availabilityChangedAt: availabilityChangedAt?.toISOString() ?? null,
});

/** Settings > Display Preferences, and the installer's own online switch. Days, hours and areas are shown, never set, here. */
@Injectable()
export class InstallerPreferencesUseCases {
  private readonly logger = new Logger(InstallerPreferencesUseCases.name);

  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    // Optional only for direct construction in tests; Nest always supplies them.
    @Optional() @Inject(INSTALLER_PROFILES) private readonly profiles?: InstallerProfiles,
    @Optional() @Inject(ActivityLogService) private readonly activity?: ActivityLogService,
  ) {}

  async display(accessToken: string): Promise<InstallerDisplayPreferences> {
    return displayPreferencesOf((await this.installer(accessToken)).displayPreferences);
  }

  async updateDisplay(accessToken: string, change: PreferenceChange<InstallerDisplayPreferences>) {
    const installer = await this.installer(accessToken);
    const displayPreferences = changedDisplayPreferences(installer.displayPreferences, change);
    await this.installers.save({ ...installer, displayPreferences, updatedAt: new Date() });
    return displayPreferences;
  }

  async work(accessToken: string) {
    const installer = await this.installer(accessToken);
    const profile = (await this.profiles?.profiles([installer.id]))?.get(installer.id);
    return {
      ...availabilityView(installer),
      workingDays: profile?.workingDays ?? [],
      timeSlots: profile?.timeSlots ?? [],
      serviceAreas: installer.serviceAreas,
    };
  }

  /** The only way the status changes. Asking for the status they already have changes and logs nothing. */
  async setAvailability(accessToken: string, value: unknown) {
    const installer = await this.installer(accessToken);
    const availability = installerSetAvailability(value);
    const changedAt = new Date();
    const switched = await this.installers.setAvailability({
      id: randomUUID(),
      installerId: installer.id,
      availability,
      changedAt,
      changedBy: { id: installer.userId!, name: installer.fullName, role: Role.INSTALLER },
    });
    if (!switched) return availabilityView((await this.installers.findById(installer.id)) ?? installer);
    // The installer's own history is already saved; this copy is for the platform's activity log.
    await orFallback(
      async () => {
        await this.activity?.record({
          tenantId: SYSTEM_TENANT_ID,
          service: 'auth',
          action: 'installer.availability.changed',
          entityType: 'installer',
          entityId: installer.id,
          summary: `${installer.code} went ${availability === 'available' ? 'online' : 'offline'}`,
          actorId: installer.userId,
          actorRole: Role.INSTALLER,
          actorName: installer.fullName,
          actorEmail: installer.email,
          metadata: { code: installer.code, availability },
        });
      },
      undefined,
      (error) => this.logger.warn(`availability_activity_failed:${installer.id}:${errorMessage(error)}`),
    );
    return availabilityView({ availability, availabilityChangedAt: changedAt });
  }

  async availabilityHistory(accessToken: string, query: { page?: number; limit?: number }) {
    return availabilityHistoryPage(this.installers, (await this.installer(accessToken)).id, query);
  }

  async security(accessToken: string) {
    return { sessionTimeoutMinutes: (await this.display(accessToken)).sessionTimeoutMinutes };
  }

  async updateSecurity(accessToken: string, change: { sessionTimeoutMinutes?: unknown }) {
    const { sessionTimeoutMinutes } = await this.updateDisplay(accessToken, { sessionTimeoutMinutes: change.sessionTimeoutMinutes });
    return { sessionTimeoutMinutes };
  }

  private installer(accessToken: string): Promise<StoredInstaller> {
    return currentInstaller({ tokens: this.tokens, installers: this.installers }, accessToken);
  }
}
