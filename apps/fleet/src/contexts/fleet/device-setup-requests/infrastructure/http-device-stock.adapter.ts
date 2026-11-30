import { Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import type { DeviceStockPort, StockReviewRecord } from "../domain/ports/device-stock.port";

@Injectable()
export class HttpDeviceStockAdapter implements DeviceStockPort {
  private readonly logger = new Logger(HttpDeviceStockAdapter.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  async recordReview({ tenantId, ...review }: StockReviewRecord): Promise<void> {
    await this.call<unknown>(tenantId, "post", "reviews", review);
  }

  async isStockManaged(requestId: string, tenantId: string): Promise<boolean> {
    const data = await this.call<{ managed?: boolean }>(tenantId, "get", `requests/${encodeURIComponent(requestId)}/managed`);
    return data.managed === true;
  }

  private async call<T>(tenantId: string, method: "get" | "post", path: string, body?: unknown): Promise<T> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) throw new ServiceUnavailableException("Device stock is not configured");
    const url = `${this.config.auth.serviceUrl}/auth/internal/device-stock/${path}`;
    const options = { headers, timeout: 8000, validateStatus: () => true };
    const response = await (method === "get" ? axios.get<{ data?: T }>(url, options) : axios.post<{ data?: T }>(url, body, options))
      .catch((error: unknown) => {
        this.logger.warn(`device_stock_${method}_failed:${path}:${error instanceof Error ? error.message : "unknown"}`);
        return null;
      });
    if (!response || response.status < 200 || response.status >= 300 || !response.data?.data) {
      if (response) this.logger.warn(`device_stock_${method}_refused:${path}:${response.status}`);
      throw new ServiceUnavailableException("Device stock could not be checked. Try again.");
    }
    return response.data.data;
  }
}
