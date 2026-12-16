import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage } from '@shared/errors';
import {
  INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository, type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { JOB_DEVICE_LOOKUP, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog, type UnitFacts } from '@auth/installation/domain/ports/device-command-log.port';
import { SYSTEM_TICKER, autoTicks } from '@auth/installation/domain/installation-checklist';
import { carrierBlocked } from '@auth/installation/domain/tracker-connection';
import { TrackerConnectionsService } from './tracker-connections.service';

/** Ticks (and unticks) the system-owned checklist items from the units' verification, carrier and power data. */
@Injectable()
export class ChecklistAutoTicker {
  private readonly logger = new Logger(ChecklistAutoTicker.name);

  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Optional() @Inject(DEVICE_COMMAND_LOG) private readonly log?: DeviceCommandLog,
    @Optional() @Inject(TrackerConnectionsService) private readonly connections?: TrackerConnectionsService,
  ) {}

  /**
   * `latest` holds fresh readings per fleet device. Each is stored for its unit, and every unit is judged on its own
   * newest stored reading, so one unit's reading never stands in for another's.
   */
  async sync(order: StoredInstallationOrder, latest: Map<string, UnitFacts> = new Map(), now: Date = new Date()): Promise<void> {
    if (order.status !== 'in_progress') return;
    try {
      const units = (await this.orders.findAssignments(order.id)).filter((u) => u.fleetDeviceId);
      if (!units.length) return;
      for (const u of units) {
        const fresh = latest.get(u.fleetDeviceId!);
        if (fresh) await this.log?.saveUnitFacts?.(u.id, order.id, fresh);
      }
      const stored = (await this.log?.unitFacts?.(order.id)) ?? new Map<string, UnitFacts>();
      const found = await this.devices.forTenant(order.tenantId, units.map((u) => u.fleetDeviceId!));
      if (!found) return;
      const facts = await Promise.all(units.map(async (u) => {
        const device = found.get(u.fleetDeviceId!);
        const connection = device?.imei ? await this.connections?.get(device.imei) : null;
        const known = stored.get(u.id) ?? latest.get(u.fleetDeviceId!);
        const check = known ? null : await this.log?.check(u.id);
        return {
          verified: device?.verificationStatus === 'verified',
          blocked: carrierBlocked(connection ?? null),
          externalPower: known ? known.externalPower : check?.telemetry?.externalPower ?? null,
        };
      }));
      const wanted = autoTicks(facts);
      const ticked = new Map((await this.orders.findTicks(order.id)).map((t) => [t.itemKey, t]));
      for (const [key, on] of Object.entries(wanted)) {
        if (on && !ticked.has(key)) await this.orders.saveTick({ orderId: order.id, itemKey: key, checkedAt: now, checkedBy: SYSTEM_TICKER });
        if (!on && ticked.has(key)) await this.orders.deleteTick(order.id, key);
      }
    } catch (error) {
      this.logger.warn(`checklist_auto_tick_failed:${order.orderNumber}:${errorMessage(error)}`);
    }
  }

  async forFleetDevice(fleetDeviceId: string): Promise<void> {
    const unit = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (order) await this.sync(order);
  }
}
