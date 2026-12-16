import { Inject, Injectable, Optional } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { USER_REPOSITORY, TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { AccessResolver } from '../../../../access-resolver';
import { ActivityLogService } from '../../../../activity-log.service';
import { TrackerPortsService } from '../services/tracker-ports.service';
import { TrackerConnectionsService } from '../services/tracker-connections.service';
import { requireStaff } from './support/platform-staff';

/** Fonu staff's view of the tracker ports: the active set, pool use, rotating now, and moving a tracker to its pool port. */
@Injectable()
export class AdminTrackerPortsUseCases {
  constructor(
    @Inject(TrackerPortsService) private readonly ports: TrackerPortsService,
    @Inject(TrackerConnectionsService) private readonly connections: TrackerConnectionsService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Optional() @Inject(ActivityLogService) private readonly activity?: ActivityLogService,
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

  /** Sends the tracker its model's server-setup command with its pool port over data, for trackers fitted before the proxy. */
  async moveToPool(accessToken: string, imei: string) {
    await this.staff(accessToken, 'admin.installations.manage');
    const fleetDeviceId = await this.ports.fleetDeviceByImei(imei.trim());
    if (!fleetDeviceId) throw new InstallationJobNotFoundError('No fleet device has this IMEI');
    return { fleetDeviceId, ...(await this.connections.moveNow(imei.trim())) };
  }

  /** The tracker's latest proxy connection, its move to the pool port and its carrier state. */
  async connection(accessToken: string, imei: string) {
    await this.staff(accessToken, 'admin.installations.read');
    return this.connections.adminView(imei);
  }

  async clearCarrierBlock(accessToken: string, imei: string) {
    const staff = await this.staff(accessToken, 'admin.installations.manage');
    return this.connections.clearBlock(imei, staff.id);
  }

  /** Sends a read-only command (settings or location) to the tracker over data, so staff can watch its reply. */
  async query(accessToken: string, imei: string, purpose: unknown) {
    const staff = await this.staff(accessToken, 'admin.installations.manage');
    const { fleetDeviceId, ...result } = await this.connections.query(imei.trim(), purpose);
    await this.activity?.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'system.device.query_sent', entityType: 'fleet_device', entityId: fleetDeviceId,
      summary: `Sent ${String(purpose)} command to tracker ending ${imei.trim().slice(-4)}`, actorId: staff.id, actorRole: staff.role,
      actorEmail: staff.email, metadata: { purpose, command: result.command, sent: result.sent, queued: result.queued, reason: result.reason },
    });
    return result;
  }

  async replies(accessToken: string, imei: string, since: unknown) {
    await this.staff(accessToken, 'admin.installations.read');
    return this.connections.replies(imei.trim(), since);
  }

  private async withUsage<T extends object>(view: T | null) {
    if (!view) throw new InstallationJobNotFoundError('The tracker port settings are missing');
    return { ...view, poolUsage: await this.ports.poolUsage() };
  }
}
