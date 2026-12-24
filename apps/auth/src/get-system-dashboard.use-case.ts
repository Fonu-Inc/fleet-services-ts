import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { tableExists } from "@shared/db";
import { Role, TENANT_ROLES } from "@shared/rbac";
import {
  TOKEN_SERVICE,
  USER_REPOSITORY,
  ForbiddenError,
} from "./contexts/auth/session";
import { resolveActorUser } from "./contexts/auth/session/application/use-cases/support/resolve-actor-user";
import type { TokenService } from "./contexts/auth/session/domain/ports/token-service.port";
import type { UserRepository } from "./contexts/auth/session/domain/ports/user-repository.port";
import { getAuthOrm } from "./contexts/auth/session/infrastructure/persistence/auth-orm";
import { ListSystemTenantsUseCase } from "./list-system-tenants.use-case";
import { SYSTEM_TENANT_ID } from "@shared/identity";

const SYSTEM_VIEWER_ROLES = new Set<string>([Role.SUPER_ADMIN, Role.SYSTEM_ADMIN]);
const UNAVAILABLE_METRICS = [
  "totalSimCards",
  "dataUsageTodayMb",
  "sensorGpsMessagesPerHour",
] as const;

type CountRow = {
  total?: number | string;
  this_month?: number | string;
  in_range?: number | string;
};
type FleetCount = { total: number; thisMonth: number; inRange: number };
type DbConnection =
  Awaited<ReturnType<typeof getAuthOrm>>["em"]["getConnection"] extends () => infer T
    ? T
    : never;

export type SystemDashboardChanges = {
  totalTenants: number | null;
  activeTenants: number | null;
  totalVehicles: number | null;
  totalDrivers: number | null;
  totalDevices: number | null;
};

export type SystemDashboardRange = { from: Date; to: Date };

/** Records created (devices: assigned to a tenant) inside the requested range. */
export type SystemDashboardPeriod = {
  from: string;
  to: string;
  tenantsAdded: number;
  /** Tenants whose own users did anything in the range (activity log). */
  activeTenants: number;
  vehiclesAdded: number;
  driversAdded: number;
  devicesAdded: number;
};

export type SystemDashboardData = {
  totalTenants: number;
  activeTenants: number;
  totalVehicles: number;
  totalDrivers: number;
  /** Every fleet_devices row, platform stock included. */
  totalSensors: number;
  /** Devices held by tenants: platform stock excluded. */
  totalTenantDevices: number;
  period: SystemDashboardPeriod | null;
  totalSimCards: number | null;
  dataUsageTodayMb: number | null;
  sensorGpsMessagesPerHour: number | null;
  changes: SystemDashboardChanges;
  unavailableMetrics: string[];
  generatedAt: string;
};

@Injectable()
export class GetSystemDashboardUseCase {
  constructor(
    @Inject(AppConfigService)
    private readonly config: AppConfigService,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepository: UserRepository,
    @Inject(ListSystemTenantsUseCase)
    private readonly listSystemTenantsUseCase: ListSystemTenantsUseCase,
  ) {}

  async execute(accessToken: string, range: SystemDashboardRange | null = null) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.userRepository);
    if (actor.tenantId !== SYSTEM_TENANT_ID || !SYSTEM_VIEWER_ROLES.has(actor.role)) {
      throw new ForbiddenError("You are not permitted to view the system dashboard");
    }

    // The dashboard and the Tenants page must agree on what a tenant is. The
    // list also includes tenant ids found only in settings, business info or
    // fleet rows, which the old auth_users/onboarding count missed.
    const inMemory = this.config.persistence.backend === "in-memory";
    const [tenants, fleet, activeIds] = await Promise.all([
      this.listSystemTenantsUseCase.list(accessToken, {}),
      inMemory
        ? { vehicles: ZERO, drivers: ZERO, devices: ZERO, allDevices: 0 }
        : this.getFleetCounts(range),
      inMemory || !range ? [] : this.tenantsActiveIn(range),
    ]);

    const monthStart = startOfCurrentMonth();
    const tenantsThisMonth = tenants.filter(
      (tenant) => toDate(tenant.createdAt) >= monthStart,
    ).length;
    const activeTenants = tenants.filter(
      (tenant) => tenant.status === "active",
    ).length;
    const activeThisMonth = tenants.filter(
      (tenant) =>
        tenant.status === "active" && toDate(tenant.createdAt) >= monthStart,
    ).length;

    let period: SystemDashboardPeriod | null = null;
    if (range) {
      const tenantIds = new Set(tenants.map((tenant) => tenant.id));
      period = {
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        tenantsAdded: countCreatedInRange(tenants, range),
        activeTenants: activeIds.filter((id) => tenantIds.has(id)).length,
        vehiclesAdded: fleet.vehicles.inRange,
        driversAdded: fleet.drivers.inRange,
        devicesAdded: fleet.devices.inRange,
      };
    }

    const data: SystemDashboardData = {
      totalTenants: tenants.length,
      activeTenants,
      totalVehicles: fleet.vehicles.total,
      totalDrivers: fleet.drivers.total,
      totalSensors: fleet.allDevices,
      totalTenantDevices: fleet.devices.total,
      period,
      totalSimCards: null,
      dataUsageTodayMb: null,
      sensorGpsMessagesPerHour: null,
      changes: {
        totalTenants: monthOverMonthPercent(tenants.length, tenantsThisMonth),
        activeTenants: monthOverMonthPercent(activeTenants, activeThisMonth),
        totalVehicles: monthOverMonthPercent(
          fleet.vehicles.total,
          fleet.vehicles.thisMonth,
        ),
        totalDrivers: monthOverMonthPercent(
          fleet.drivers.total,
          fleet.drivers.thisMonth,
        ),
        totalDevices: monthOverMonthPercent(
          fleet.devices.total,
          fleet.devices.thisMonth,
        ),
      },
      unavailableMetrics: [...UNAVAILABLE_METRICS],
      generatedAt: new Date().toISOString(),
    };

    return {
      status: true,
      message: "success",
      data,
    };
  }

  private async getFleetCounts(range: SystemDashboardRange | null) {
    const orm = await getAuthOrm(this.config.db);
    const connection = orm.em.getConnection();
    const [vehicles, drivers, devices, allDevices] = await Promise.all([
      this.countTenantRows(connection, "fleet_vehicles", "created_at", range),
      this.countTenantRows(connection, "fleet_drivers", "created_at", range),
      // Stock created long ago reaches a tenant when it is assigned.
      this.countTenantRows(connection, "fleet_devices", "coalesce(assigned_at, created_at)", range),
      this.countAll(connection, "fleet_devices"),
    ]);
    return { vehicles, drivers, devices, allDevices };
  }

  private async countTenantRows(
    connection: DbConnection,
    tableName: string,
    addedAt: string,
    range: SystemDashboardRange | null,
  ): Promise<FleetCount> {
    if (!(await tableExists(connection, tableName))) return ZERO;
    const rows = await connection.execute<CountRow[]>(
      `select
         count(*)::int as total,
         count(*) filter (where ${addedAt} >= date_trunc('month', now()))::int as this_month,
         count(*) filter (where ${addedAt} >= ? and ${addedAt} <= ?)::int as in_range
       from "${tableName}"
       where tenant_id <> ?`,
      [range?.from ?? new Date(0), range?.to ?? new Date(0), SYSTEM_TENANT_ID],
    );
    return {
      total: this.toNumber(rows[0]?.total),
      thisMonth: this.toNumber(rows[0]?.this_month),
      inRange: this.toNumber(rows[0]?.in_range),
    };
  }

  private async countAll(connection: DbConnection, tableName: string) {
    if (!(await tableExists(connection, tableName))) return 0;
    const rows = await connection.execute<CountRow[]>(
      `select count(*)::int as total from "${tableName}"`,
    );
    return this.toNumber(rows[0]?.total);
  }

  private async tenantsActiveIn(range: SystemDashboardRange): Promise<string[]> {
    const orm = await getAuthOrm(this.config.db);
    const connection = orm.em.getConnection();
    const roles = TENANT_ROLES.map(() => "?").join(", ");
    const rows = await connection.execute<Array<{ tenant_id?: string }>>(
      `select distinct tenant_id from activity_logs
       where occurred_at >= ? and occurred_at <= ? and actor_role in (${roles})`,
      [range.from, range.to, ...TENANT_ROLES],
    );
    return rows.map((row) => row.tenant_id?.toString() ?? "").filter(Boolean);
  }

  private toNumber(value: unknown) {
    return Number(value ?? 0) || 0;
  }
}

const ZERO: FleetCount = { total: 0, thisMonth: 0, inRange: 0 };

/**
 * The dashboard's "vs last month" figure. `total` is today's cumulative count
 * and `addedThisMonth` is what was created in the current calendar month, so
 * last month's closing total is `total - addedThisMonth`.
 */
export function monthOverMonthPercent(
  total: number,
  addedThisMonth: number,
): number | null {
  const previous = total - addedThisMonth;
  if (previous <= 0) return null;
  return Math.round((addedThisMonth / previous) * 100);
}

export function countCreatedInRange(
  rows: Array<{ createdAt: string }>,
  range: SystemDashboardRange,
): number {
  const from = range.from.getTime();
  const to = range.to.getTime();
  return rows.filter((row) => {
    const at = new Date(row.createdAt).getTime();
    return !Number.isNaN(at) && at >= from && at <= to;
  }).length;
}

/** Both bounds or neither; throws on a malformed or inverted range. */
export function parseDashboardRange(
  from?: string,
  to?: string,
): SystemDashboardRange | null {
  if (!from && !to) return null;
  if (!from || !to) throw new Error("from and to must be sent together");
  const range = { from: new Date(from), to: new Date(to) };
  if (Number.isNaN(range.from.getTime()) || Number.isNaN(range.to.getTime())) {
    throw new Error("from and to must be ISO dates");
  }
  if (range.from > range.to) throw new Error("from must not be after to");
  return range;
}

function startOfCurrentMonth(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Dates from the tenant list are ISO strings; an unparseable one counts as today. */
function toDate(value: string): Date {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}
