import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { USER_REPOSITORY, TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { DEVICE_LINK, type DeviceLink } from '@auth/installation/domain/ports/device-link.port';
import { serverCommand } from '@auth/installation/domain/device-check';
import { DeviceCommandError } from '@auth/installation/domain/device-command';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { AccessResolver } from '../../../../access-resolver';
import { TrackerPortsService } from '../services/tracker-ports.service';
import { requireStaff } from './support/platform-staff';

/** Fonu staff's view of the tracker ports: the active set, pool use, rotating now, and moving a tracker to its pool port. */
@Injectable()
export class AdminTrackerPortsUseCases {
  constructor(
    @Inject(TrackerPortsService) private readonly ports: TrackerPortsService,
    @Inject(DEVICE_LINK) private readonly link: DeviceLink,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
  ) {}

  private staff(accessToken: string, permission: 'admin.installations.read' | 'admin.installations.manage') {
    return requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, accessToken, permission);
  }

  async view(accessToken: string) {
    await this.staff(accessToken, 'admin.installations.read');
    return this.withUsage(await this.ports.view());
  }

  async rotate(accessToken: string) {
    await this.staff(accessToken, 'admin.installations.manage');
    await this.ports.rotateNow();
    return this.withUsage(await this.ports.view());
  }

  /** Assigns the tracker its pool port and sends it the server setting over GPRS, for trackers fitted before the proxy. */
  async moveToPool(accessToken: string, imei: string) {
    await this.staff(accessToken, 'admin.installations.manage');
    const host = this.config.fleet.telemetryIngestHost;
    if (!host) throw new DeviceCommandError('TELEMETRY_INGEST_HOST is not set');
    const fleetDeviceId = await this.ports.fleetDeviceByImei(imei.trim());
    if (!fleetDeviceId) throw new InstallationJobNotFoundError('No fleet device has this IMEI');
    const poolPort = await this.ports.poolPortFor(fleetDeviceId, imei.trim());
    if (!poolPort) throw new DeviceCommandError('The tracker port settings are missing');
    const command = serverCommand(host, poolPort);
    const outcome = await this.link.send(imei.trim(), command);
    return { fleetDeviceId, poolPort, command, sent: outcome.sent, queued: outcome.queued ?? false, reason: outcome.reason };
  }

  private async withUsage<T extends object>(view: T | null) {
    if (!view) throw new InstallationJobNotFoundError('The tracker port settings are missing');
    return { ...view, poolUsage: await this.ports.poolUsage() };
  }
}
