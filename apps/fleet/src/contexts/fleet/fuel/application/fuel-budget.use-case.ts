import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "crypto";
import { AppConfigService } from "@shared/config";
import { FUEL_RECORD_REPOSITORY, type FuelRecordRepository } from "../domain/repositories/fuel-record.repository";
import { getFleetOrm, FleetFuelBudgetRecord } from "../../shared/infrastructure/persistence/fleet-orm";
import { FUEL_BUDGET_PERIODS, type BudgetPeriodType } from "../domain/fuel-budget-period";

export type { BudgetPeriodType };

const FLEET_SCOPE = "";
const DAY_MS = 86_400_000;

export type FuelBudgetView = {
  id: string;
  vehicleId: string;
  scope: "vehicle" | "fleet";
  periodType: BudgetPeriodType;
  amountNgn: number;
};

export type BudgetVsActualRow = {
  vehicleId: string;
  periodType: BudgetPeriodType;
  budgetedNgn: number;
  actualNgn: number;
  variance: number;
  utilizationPct: number | null;
};

@Injectable()
export class FuelBudgetUseCase {
  constructor(
    @Inject(FUEL_RECORD_REPOSITORY) private readonly fuelRepo: FuelRecordRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  private async em() {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork();
  }

  /**
   * allowedVehicleIds limits the answer to those vehicles' budgets. The
   * fleet-wide budget covers every vehicle on the account, so a limited caller
   * does not see it.
   */
  async list(tenantId: string, allowedVehicleIds?: ReadonlySet<string> | null): Promise<FuelBudgetView[]> {
    const em = await this.em();
    const records = await em.find(FleetFuelBudgetRecord, { tenantId });
    const views = records.map((r) => this.toView(r));
    if (!allowedVehicleIds) return views;
    return views.filter((view) => view.scope === "vehicle" && allowedVehicleIds.has(view.vehicleId));
  }

  async upsert(
    tenantId: string,
    vehicleId: string,
    data: { periodType: BudgetPeriodType; amountNgn: number },
  ): Promise<FuelBudgetView> {
    const scopeId = this.normalizeScope(vehicleId);
    const em = await this.em();
    const existing = await em.findOne(FleetFuelBudgetRecord, { tenantId, vehicleId: scopeId });
    const record: FleetFuelBudgetRecord = {
      ...(existing ?? { id: randomUUID(), tenantId, vehicleId: scopeId, createdAt: new Date() }),
      periodType: data.periodType,
      amountNgn: data.amountNgn,
      updatedAt: new Date(),
    } as FleetFuelBudgetRecord;
    await em.upsert(FleetFuelBudgetRecord, record);
    return this.toView(record);
  }

  async budgetVsActual(
    tenantId: string,
    opts: { from?: string; to?: string },
    allowedVehicleIds?: ReadonlySet<string> | null,
  ) {
    const windowEnd = opts.to ? new Date(opts.to) : new Date();
    const windowStart = opts.from
      ? new Date(opts.from)
      : new Date(windowEnd.getFullYear(), windowEnd.getMonth(), 1);
    const windowDays = Math.max(1, (windowEnd.getTime() - windowStart.getTime()) / DAY_MS);

    const [budgets, allRecords] = await Promise.all([
      this.list(tenantId, allowedVehicleIds),
      this.fuelRepo
        .findAll({ tenantId, from: windowStart.toISOString(), to: windowEnd.toISOString() })
        .then((rs) => rs.map((r) => r.toPrimitives())),
    ]);
    const records = allowedVehicleIds
      ? allRecords.filter((record) => allowedVehicleIds.has(record.vehicleId))
      : allRecords;

    const actualByVehicle = new Map<string, number>();
    let actualTotal = 0;
    for (const r of records) {
      actualByVehicle.set(r.vehicleId, (actualByVehicle.get(r.vehicleId) ?? 0) + r.totalCost);
      actualTotal += r.totalCost;
    }

    const vehicles = budgets
      .filter((b) => b.scope === "vehicle")
      .map((b) => this.row(b.vehicleId, b.periodType, b.amountNgn, windowDays, actualByVehicle.get(b.vehicleId) ?? 0));

    const fleetBudget = budgets.find((b) => b.scope === "fleet") ?? null;
    const fleet = fleetBudget
      ? this.row(FLEET_SCOPE, fleetBudget.periodType, fleetBudget.amountNgn, windowDays, actualTotal)
      : null;

    return {
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      windowDays: Math.round(windowDays * 10) / 10,
      vehicles,
      fleet,
    };
  }

  private row(
    vehicleId: string,
    periodType: BudgetPeriodType,
    amountNgn: number,
    windowDays: number,
    actualNgn: number,
  ): BudgetVsActualRow {
    const budgetedNgn = Math.round(this.scaleBudget(amountNgn, periodType, windowDays));
    const actual = Math.round(actualNgn);
    return {
      vehicleId,
      periodType,
      budgetedNgn,
      actualNgn: actual,
      variance: budgetedNgn - actual,
      utilizationPct: budgetedNgn > 0 ? Math.round((actual / budgetedNgn) * 1000) / 10 : null,
    };
  }

  private scaleBudget(amountNgn: number, periodType: BudgetPeriodType, windowDays: number): number {
    const perDay = periodType === "daily" ? amountNgn : periodType === "weekly" ? amountNgn / 7 : amountNgn / 30;
    return perDay * windowDays;
  }

  private normalizeScope(vehicleId: string): string {
    const v = vehicleId.trim();
    return v === "" || v.toLowerCase() === "all" || v.toLowerCase() === "fleet" ? FLEET_SCOPE : v;
  }

  private toView(record: FleetFuelBudgetRecord): FuelBudgetView {
    return {
      id: record.id,
      vehicleId: record.vehicleId,
      scope: record.vehicleId === FLEET_SCOPE ? "fleet" : "vehicle",
      periodType: FUEL_BUDGET_PERIODS.find((period) => period === record.periodType) ?? "monthly",
      amountNgn: Number(record.amountNgn),
    };
  }
}
