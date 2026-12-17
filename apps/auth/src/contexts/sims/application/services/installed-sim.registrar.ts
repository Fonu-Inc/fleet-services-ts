import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SIM_REPOSITORY, type SimRepository, type StoredSim } from '../../domain/sim.repository';
import {
  SIM_CHANGED_EVENT_PUBLISHER,
  type SimChangedEventPublisher,
  emitSimChanged,
} from '../../domain/sim-changed-event.publisher';

export type InstalledSim = {
  tenantId: string;
  msisdn: string;
  fleetDeviceId: string;
  imei: string | null;
  fleetVehicleId: string | null;
  deviceName: string | null;
  now?: Date;
};

/**
 * The subscription's MTN SIM, recorded once its tracker is fitted, so the customer can see it and
 * top it up. The installer knows the number, not the ICCID, which stays empty until it is read.
 */
@Injectable()
export class InstalledSimRegistrar {
  constructor(
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Inject(SIM_CHANGED_EVENT_PUBLISHER) private readonly simEvents: SimChangedEventPublisher,
  ) {}

  async register(input: InstalledSim): Promise<void> {
    const msisdn = input.msisdn.replace(/\s+/g, '');
    if (!msisdn) return;
    const now = input.now ?? new Date();
    const [byDevice] = await this.sims.findByDeviceIds([input.fleetDeviceId]);
    const existing = byDevice ?? (await this.sims.findByMsisdns(input.tenantId, [msisdn]))[0];
    if (existing) {
      const next: StoredSim = {
        ...existing,
        msisdn: existing.msisdn ?? msisdn,
        tenantId: input.tenantId,
        deviceId: input.fleetDeviceId,
        deviceImei: input.imei ?? existing.deviceImei,
        deviceName: input.deviceName ?? existing.deviceName,
        vehicleId: input.fleetVehicleId ?? existing.vehicleId,
        status: existing.status === 'registered' || existing.status === 'unassigned' ? 'active' : existing.status,
        activationDate: existing.activationDate ?? now,
      };
      const same = (['msisdn', 'tenantId', 'deviceId', 'deviceImei', 'deviceName', 'vehicleId', 'status'] as const)
        .every((key) => next[key] === existing[key]);
      if (same) return;
      await this.sims.save({ ...next, updatedAt: now });
      if (existing.deviceId && existing.deviceId !== next.deviceId) {
        await emitSimChanged(this.simEvents, existing, 'unassigned');
      }
      await emitSimChanged(this.simEvents, next, 'assigned');
      return;
    }
    const created: StoredSim = {
      id: randomUUID(),
      iccid: null,
      imsi: null,
      msisdn,
      carrier: 'MTN',
      plan: 'iot_basic',
      status: 'active',
      tenantId: input.tenantId,
      deviceId: input.fleetDeviceId,
      deviceName: input.deviceName,
      deviceImei: input.imei,
      deviceType: 'gps_tracker',
      vehicleId: input.fleetVehicleId,
      suspensionReason: null,
      notes: null,
      dataUsageMb: 0,
      dataLimitMb: 0,
      smsUsage: 0,
      smsLimit: 0,
      monthlyCostNgn: 0,
      activationDate: now,
      expiryDate: null,
      lastActivity: null,
      signalStrength: null,
      networkType: null,
      roaming: false,
      fonuSimId: null,
      fonuStatus: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.sims.save(created);
    await emitSimChanged(this.simEvents, created, 'assigned');
  }
}
