import { Inject, Injectable, Optional } from '@nestjs/common';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import {
  changedDisplayPreferences,
  displayPreferencesOf,
  type InstallerDisplayPreferences,
  type PreferenceChange,
} from '@auth/installation/domain/installer-preferences';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { INSTALLER_PROFILES, type InstallerProfiles } from '@auth/installation/domain/ports/installer-profiles.port';
import { currentInstaller } from './support/current-installer';

/** Settings > Display Preferences. Days, hours and areas are shown, never set, here. */
@Injectable()
export class InstallerPreferencesUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    // Optional only for direct construction in tests; Nest always supplies it.
    @Optional() @Inject(INSTALLER_PROFILES) private readonly profiles?: InstallerProfiles,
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
      workingDays: profile?.workingDays ?? [],
      timeSlots: profile?.timeSlots ?? [],
      serviceAreas: installer.serviceAreas,
    };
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
