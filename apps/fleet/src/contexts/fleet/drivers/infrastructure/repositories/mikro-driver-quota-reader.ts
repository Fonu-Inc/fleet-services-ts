import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { readPlanQuotaLimit } from "../../../shared/infrastructure/persistence/plan-quota-limit";
import type { DriverQuotaReader } from "../../domain/ports/driver-quota-reader.port";

@Injectable()
export class MikroDriverQuotaReader implements DriverQuotaReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  findDriverLimit(tenantId: string): Promise<number | null> {
    return readPlanQuotaLimit(this.config.db, tenantId, "drivers");
  }
}

/** Used on the in-memory backend, where no plan data exists. */
@Injectable()
export class UnlimitedDriverQuotaReader implements DriverQuotaReader {
  async findDriverLimit(): Promise<number | null> {
    return null;
  }
}
