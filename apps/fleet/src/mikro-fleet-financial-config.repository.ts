import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm, FleetFinancialConfigRecord } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import type { FleetFinancialConfigRepository } from "./fleet-financial-config.repository";

@Injectable()
export class MikroFleetFinancialConfigRepository implements FleetFinancialConfigRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findAll(tenantId: string): Promise<FleetFinancialConfigRecord[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    return em.find(FleetFinancialConfigRecord, { tenantId });
  }

  async findOne(tenantId: string, vehicleId: string): Promise<FleetFinancialConfigRecord | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    return em.findOne(FleetFinancialConfigRecord, { tenantId, vehicleId });
  }

  async upsert(cfg: FleetFinancialConfigRecord): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    // The row is unique on (tenantId, vehicleId), not on the generated id, so
    // conflicting on the id would insert a second row for the same vehicle.
    await em.upsert(FleetFinancialConfigRecord, cfg, { onConflictFields: ["tenantId", "vehicleId"] });
    await em.flush();
  }
}
