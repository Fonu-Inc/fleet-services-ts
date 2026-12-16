import { Inject, Injectable } from '@nestjs/common';
import { USER_REPOSITORY, TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository } from '@auth/installation/domain/installation-order.repository';
import { JOB_DEVICE_LOOKUP, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog } from '@auth/installation/domain/ports/device-command-log.port';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { AccessResolver } from '../../../../access-resolver';
import { toCheckView } from './device-check.use-cases';
import { toAdminSendView } from './installer-device-commands.use-cases';
import { devicesForJobs } from './support/installation-job.views';
import { requireStaff } from './support/platform-staff';

/** Fonu staff's full record of the commands sent to each unit of a job and its latest device check. */
@Injectable()
export class AdminDeviceCommandsUseCases {
  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(DEVICE_COMMAND_LOG) private readonly log: DeviceCommandLog,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
  ) {}

  async forOrder(accessToken: string, orderId: string) {
    await requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, accessToken, 'admin.installations.read');
    const order = await this.orders.findById(orderId);
    if (!order) throw new InstallationJobNotFoundError();
    const [assignments, sends, checks, notices] = await Promise.all([
      this.orders.findAssignments(order.id),
      this.log.forOrder(order.id),
      this.log.checksForOrder(order.id),
      this.log.noticesForOrder?.(order.id) ?? Promise.resolve([]),
    ]);
    const devices = await devicesForJobs(this.devices, assignments.map((a) => ({ tenantId: order.tenantId, deviceId: a.fleetDeviceId })));
    return {
      units: assignments.map((a) => {
        const device = a.fleetDeviceId ? devices.get(a.fleetDeviceId) : undefined;
        return {
          index: a.deviceIndex,
          manufacturer: device?.manufacturer ?? a.expectedManufacturer ?? null,
          model: device?.model ?? a.expectedModel ?? null,
          imei: device?.imei ?? null,
          sends: sends.filter((s) => s.assignmentId === a.id).map(toAdminSendView),
          check: toCheckView(checks.find((c) => c.assignmentId === a.id) ?? null),
          // Customer notices for the unit; a failed one shows its error and is retried by the sweep.
          notices: notices.filter((n) => n.assignmentId === a.id).map((n) => ({
            kind: n.kind, status: n.status, attempts: n.attempts, error: n.error, channels: n.channels,
            sentAt: n.sentAt?.toISOString() ?? null, updatedAt: n.updatedAt.toISOString(),
          })),
        };
      }),
    };
  }
}
