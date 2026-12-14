import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "crypto";
import { AppConfigService } from "@shared/config";
import type { BudgetPeriodType } from "../domain/fuel-budget-period";
import type { FuelBudgetRepository, StoredFuelBudget } from "../domain/repositories/fuel-budget.repository";
import { getFleetOrm, FleetFuelBudgetRecord } from "../../shared/infrastructure/persistence/fleet-orm";

@Injectable()
export class MikroFuelBudgetRepository implements FuelBudgetRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findAll(tenantId: string): Promise<StoredFuelBudget[]> {
    const em = await this.em();
    return em.find(FleetFuelBudgetRecord, { tenantId });
  }

  async upsert(
    tenantId: string,
    vehicleId: string,
    data: { periodType: BudgetPeriodType; amountNgn: number },
  ): Promise<StoredFuelBudget> {
    const em = await this.em();
    const existing = await em.findOne(FleetFuelBudgetRecord, { tenantId, vehicleId });
    const record: FleetFuelBudgetRecord = {
      ...(existing ?? { id: randomUUID(), tenantId, vehicleId, createdAt: new Date() }),
      periodType: data.periodType,
      amountNgn: data.amountNgn,
      updatedAt: new Date(),
    } as FleetFuelBudgetRecord;
    await em.upsert(FleetFuelBudgetRecord, record);
    return record;
  }

  private async em() {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork();
  }
}
