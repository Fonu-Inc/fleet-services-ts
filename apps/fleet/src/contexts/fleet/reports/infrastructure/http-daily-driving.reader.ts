import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { errorMessage, orFallback } from "@shared/errors";

export type DailyDriving = {
  vehicleId: string;
  date: string;
  distanceKm: number;
  drivingMinutes: number;
  idleMinutes: number;
  trips: number;
  nightTrips: number;
};

/** `incomplete` is set when a tracking read failed, so callers can avoid caching a partial result. */
export type DailyDrivingRows = DailyDriving[] & { incomplete?: true };

type Row = {
  vehicle_id: string;
  date: string;
  distance_km: number;
  driving_minutes: number;
  idle_minutes: number;
  trips: number;
  night_trips: number;
};

const CHUNK = 500;
const PARALLEL = 4;

/** Per-day driving summed by the tracking service from recorded positions. */
@Injectable()
export class HttpDailyDrivingReader {
  private readonly logger = new Logger(HttpDailyDrivingReader.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  async read(tenantId: string, vehicleIds: string[], days: number, tz = "Africa/Lagos"): Promise<DailyDrivingRows> {
    const headers = this.caller.headers("tracking", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers || vehicleIds.length === 0) return [];
    const baseUrl = this.config.overview.trackingServiceUrl.replace(/\/+$/, "");
    const chunks: string[][] = [];
    for (let i = 0; i < vehicleIds.length; i += CHUNK) chunks.push(vehicleIds.slice(i, i + CHUNK));
    const out: DailyDrivingRows = [];
    for (let i = 0; i < chunks.length; i += PARALLEL) {
      const rows = await Promise.all(chunks.slice(i, i + PARALLEL).map((ids) => this.readChunk(baseUrl, headers, ids, days, tz)));
      for (const chunk of rows) {
        if (chunk) out.push(...chunk);
        else out.incomplete = true;
      }
    }
    return out;
  }

  private async readChunk(baseUrl: string, headers: Record<string, string>, vehicleIds: string[], days: number, tz: string): Promise<DailyDriving[] | null> {
    return orFallback(async () => {
      const res = await axios.get<{ data?: Row[] | null }>(`${baseUrl}/tracking/insights/daily`, {
        headers,
        // Reports are cut on Lagos days unless a caller names a zone; the tracking service defaults to UTC.
        params: { vehicle_ids: vehicleIds.join(","), days, tz },
        timeout: 15_000,
        validateStatus: () => true,
      });
      if (res.status < 200 || res.status >= 300 || !Array.isArray(res.data?.data)) {
        this.logger.warn(`daily driving read returned ${res.status}`);
        return null;
      }
      return res.data.data.map((r) => ({
        vehicleId: r.vehicle_id,
        date: r.date,
        distanceKm: r.distance_km,
        drivingMinutes: r.driving_minutes,
        idleMinutes: r.idle_minutes,
        trips: r.trips,
        nightTrips: r.night_trips,
      }));
    }, null, (error) => this.logger.warn(`daily driving read failed: ${errorMessage(error)}`));
  }
}
