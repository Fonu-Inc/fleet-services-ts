import { Inject, Injectable } from "@nestjs/common";
import {
  DEFAULT_FUEL_MONITORING_SETTINGS,
  FUEL_MONITORING_REPOSITORY,
  type FuelMonitoringRepository,
  type FuelMonitoringSettings,
  type FuelReading,
} from "./fuel-monitoring.repository";

const SETTINGS_TTL_MS = 60_000;
/** Longer than this between readings and a fall is ordinary consumption, not an anomaly. */
export const FUEL_DROP_WINDOW_MS = 30 * 60_000;

export type FuelDrop = { previousPercent: number; currentPercent: number; dropPercent: number; minutes: number };

export function fuelDrop(previous: FuelReading | null, current: FuelReading, settings: FuelMonitoringSettings): FuelDrop | null {
  if (!settings.fuelAnomalyAlertsEnabled || !previous) return null;
  const elapsed = current.recordedAt.getTime() - previous.recordedAt.getTime();
  if (elapsed <= 0 || elapsed > FUEL_DROP_WINDOW_MS) return null;
  const drop = previous.levelPercent - current.levelPercent;
  if (drop < settings.fuelDropThresholdPercent) return null;
  return {
    previousPercent: previous.levelPercent,
    currentPercent: current.levelPercent,
    dropPercent: Math.round(drop * 10) / 10,
    minutes: Math.max(1, Math.round(elapsed / 60_000)),
  };
}

@Injectable()
export class FuelMonitorService {
  private readonly cache = new Map<string, { settings: FuelMonitoringSettings; expiresAt: number }>();

  constructor(@Inject(FUEL_MONITORING_REPOSITORY) private readonly repository: FuelMonitoringRepository) {}

  async settings(tenantId: string): Promise<FuelMonitoringSettings> {
    const cached = this.cache.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.settings;
    const settings = (await this.repository.find(tenantId)) ?? DEFAULT_FUEL_MONITORING_SETTINGS;
    this.cache.set(tenantId, { settings, expiresAt: Date.now() + SETTINGS_TTL_MS });
    return settings;
  }

  forget(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  async onReading(tenantId: string, vehicleId: string, levelPercent: number, at: Date): Promise<FuelDrop | null> {
    if (!Number.isFinite(levelPercent) || levelPercent < 0 || levelPercent > 100) return null;
    const current = { levelPercent, recordedAt: at };
    const previous = await this.repository.swapReading(tenantId, vehicleId, current);
    return fuelDrop(previous, current, await this.settings(tenantId));
  }
}
