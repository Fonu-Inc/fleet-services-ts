import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { errorMessage, orFallback } from "@shared/errors";

export type DeviceInsightsContext = { timezone: string | null; carrierBlocked: string[] };

/** The tenant's time zone and carrier-blocked trackers, as auth holds them. */
@Injectable()
export class DeviceInsightsContextReader {
  private readonly logger = new Logger(DeviceInsightsContextReader.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  /** Null when auth cannot answer, so a digest is not built on a guessed carrier state. */
  async read(tenantId: string, imeis: string[]): Promise<DeviceInsightsContext | null> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return null;
    return orFallback(async () => {
      const response = await axios.get<{ data?: DeviceInsightsContext }>(
        `${this.config.auth.serviceUrl}/auth/internal/device-insights-context`,
        { headers, timeout: 5000, validateStatus: () => true, params: imeis.length ? { imeis: imeis.join(",") } : undefined },
      );
      if (response.status !== 200 || !response.data?.data) return null;
      return { timezone: response.data.data.timezone ?? null, carrierBlocked: response.data.data.carrierBlocked ?? [] };
    }, null, (error) => this.logger.warn(`device_insights_context_failed:${tenantId}:${errorMessage(error)}`));
  }
}
