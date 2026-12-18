import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { REDIS_CLIENT } from "@shared/rbac";
import { errorMessage, orFallback } from "@shared/errors";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import type { Device } from "./contexts/fleet/devices/domain/entities/device.entity";
import { DEVICE_REPOSITORY, type DeviceRepository } from "./contexts/fleet/devices/domain/repositories/device.repository";

const SWEEP_BATCH = 500;
/** How far back a silence is still raised, so a sweep missed during a restart is caught by the next. */
const LOOKBACK_MS = 60 * 60 * 1000;

type ClaimRedis = {
  set(key: string, value: string, mode: "PX", ttlMs: number, flag: "NX"): Promise<unknown>;
};

/**
 * Raises "Tracker offline" when a fitted tracker sends nothing at all, fix or heartbeat,
 * for as long as the live map waits before calling it offline. One alert per silence:
 * the id is the device and its last contact, so a tracker that reconnects and drops
 * again raises a new one.
 */
@Injectable()
export class TrackerSilenceSweepService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TrackerSilenceSweepService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository,
    @Inject(ALERT_REPOSITORY) private readonly alerts: AlertRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: ClaimRedis | null,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep(), this.config.liveTracking.sweepIntervalSeconds * 1000);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sweep(now = new Date()): Promise<number> {
    let raised = 0;
    await orFallback(async () => {
      const upTo = new Date(now.getTime() - this.config.liveTracking.offlineAfterMinutes * 60_000);
      const silent = await this.devices.findFallenSilent(new Date(upTo.getTime() - LOOKBACK_MS), upTo, SWEEP_BATCH);
      const byTenant = new Map<string, Device[]>();
      for (const device of silent) byTenant.set(device.tenantId, [...(byTenant.get(device.tenantId) ?? []), device]);

      for (const [tenantId, devices] of byTenant) {
        const ids = devices.map(alertIdFor);
        const raisedBefore = new Set((await this.alerts.findByIds(tenantId, ids)).map((alert) => alert.id));
        for (const device of devices) {
          const id = alertIdFor(device);
          if (raisedBefore.has(id) || !(await this.claim(id))) continue;
          await this.publish(tenantId, id, device);
          raised += 1;
        }
      }
    }, undefined, (error) => this.logger.warn(`tracker_silence_sweep_failed:${errorMessage(error)}`));
    return raised;
  }

  /** Every fleet pod sweeps; only the one that claims the silence raises it. */
  private async claim(id: string): Promise<boolean> {
    if (!this.redis) return true;
    return orFallback(
      async () => (await this.redis!.set(`tracker-offline:${id}`, "1", "PX", 2 * LOOKBACK_MS, "NX")) === "OK",
      false,
      (error) => this.logger.warn(`tracker_silence_claim_failed:${errorMessage(error)}`),
    );
  }

  private async publish(tenantId: string, id: string, device: Device): Promise<void> {
    await this.bus.publish(`tm.${tenantId}.alert.triggered`, {
      id,
      type: "alert.triggered",
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: tenantId,
      data: {
        alert_type: "tracker_offline",
        severity: "medium",
        vehicle_id: device.vehicleId,
        device_id: device.id,
        imei: device.imei,
        last_seen: device.lastSeen,
      },
    });
  }
}

function alertIdFor(device: Device): string {
  return `tracker_offline:${device.id}:${device.lastSeen}`;
}
