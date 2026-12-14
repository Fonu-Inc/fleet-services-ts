import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { readPlanQuotaLimit } from "../../../shared/infrastructure/persistence/plan-quota-limit";
import type { DeviceQuotaReader } from "../../domain/ports/device-quota-reader.port";

@Injectable()
export class MikroDeviceQuotaReader implements DeviceQuotaReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  findDeviceLimit(tenantId: string): Promise<number | null> {
    return readPlanQuotaLimit(this.config.db, tenantId, "devices");
  }
}

/** Used on the in-memory backend, where no plan data exists. */
@Injectable()
export class UnlimitedDeviceQuotaReader implements DeviceQuotaReader {
  async findDeviceLimit(): Promise<number | null> {
    return null;
  }
}
