import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { tableExists } from '@shared/db';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { ensureSystemActor } from './system-authz';
import {
  FAILED_PROVISION_SQL,
  buildInventoryCte,
  type DeviceInventoryFilters,
  type AssignedStatus,
  type DeviceInventoryQuery,
  type InventoryBucket,
} from './system-device-inventory-query';

type DeviceInventoryRow = {
  id?: string;
  imei?: string;
  manufacturer?: string;
  model?: string;
  firmware_version?: string | null;
  protocol?: string | null;
  tenant_id?: string;
  status?: string;
  lifecycle_status?: string;
  signal_strength?: number | string | null;
  last_seen?: string | Date | null;
  vehicle_id?: string | null;
  assigned_at?: string | Date | null;
  created_at?: string | Date | null;
  updated_at?: string | Date | null;
  provision_status?: string | null;
  provision_attempts?: number | string | null;
  provision_next_attempt_at?: string | Date | null;
  provision_error?: string | null;
  tenant_name?: string | null;
  bucket?: string | null;
  assigned_status?: string | null;
};

type ModelCount = { manufacturer: string; model: string; available: number };

type CountsRow = {
  total?: number | string;
  all?: number | string;
  active?: number | string;
  inactive?: number | string;
  assigned?: number | string;
  unassigned?: number | string;
  failed_provision?: number | string;
  status_active?: number | string;
  status_inactive?: number | string;
  status_suspended?: number | string;
  status_failed?: number | string;
};

export type SystemDeviceInventorySummary = {
  all: number;
  active: number;
  inactive: number;
  assigned: number;
  unassigned: number;
  /** Fleet-wide, for the retry action; see FAILED_PROVISION_SQL. */
  failedProvision: number;
  /** Devices in scope per assigned status; the four add up to `all`. */
  byAssignedStatus: Record<AssignedStatus, number>;
};

const EMPTY_SUMMARY: SystemDeviceInventorySummary = {
  all: 0,
  active: 0,
  inactive: 0,
  assigned: 0,
  unassigned: 0,
  failedProvision: 0,
  byAssignedStatus: { active: 0, inactive: 0, suspended: 0, failed: 0 },
};

export type SystemDeviceInventoryListItem = {
  id: string;
  imei: string;
  manufacturer: string;
  model: string;
  firmwareVersion: string | null;
  protocol: string | null;
  tenantId: string;
  tenantName: string;
  isPlatformStock: boolean;
  bucket: InventoryBucket;
  assignedStatus: AssignedStatus;
  lifecycleStatus: string;
  operationalStatus: string;
  signalStrength: number | null;
  lastSeen: string | null;
  vehicleId: string | null;
  assignedAt: string | null;
  createdAt: string;
  updatedAt: string;
  provisionStatus: string | null;
  provisionAttempts: number;
  provisionNextAttemptAt: string | null;
  provisionError: string | null;
};

@Injectable()
export class ListSystemDeviceInventoryUseCase {
  constructor(
    @Inject(AppConfigService)
    private readonly config: AppConfigService,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepository: UserRepository,
  ) {}

  async execute(accessToken: string, query: DeviceInventoryQuery) {
    const { items, total, summary, availableByModel } = await this.query(
      accessToken,
      query.filters,
      { page: query.page, limit: query.limit },
    );
    return {
      status: true,
      message: 'success',
      data: {
        items,
        total,
        page: query.page,
        limit: query.limit,
        summary,
        ...(availableByModel ? { availableByModel } : {}),
      },
    };
  }

  // shortcut: unpaged rows are built in memory for the CSV export, switch to a streamed cursor past ~100k rows.
  async listAll(
    accessToken: string,
    filters: DeviceInventoryFilters,
  ): Promise<SystemDeviceInventoryListItem[]> {
    return (await this.query(accessToken, filters, null)).items;
  }

  private async query(
    accessToken: string,
    filters: DeviceInventoryFilters,
    paging: { page: number; limit: number } | null,
  ): Promise<{
    items: SystemDeviceInventoryListItem[];
    total: number;
    summary: SystemDeviceInventorySummary;
    availableByModel?: ModelCount[];
  }> {
    await ensureSystemActor(
      accessToken,
      this.tokenService,
      this.userRepository,
      {
        forbiddenMessage: 'You are not permitted to view device inventory',
      },
    );

    const empty = { items: [], total: 0, summary: { ...EMPTY_SUMMARY, byAssignedStatus: { ...EMPTY_SUMMARY.byAssignedStatus } } };
    if (this.config.persistence.backend === 'in-memory') {
      return empty;
    }

    const orm = await getAuthOrm(this.config.db);
    const connection = orm.em.getConnection();
    if (!(await tableExists(connection, 'fleet_devices'))) {
      return empty;
    }

    const cte = buildInventoryCte(filters, this.config.fleet.deviceOnlineThresholdSeconds);
    const pageSql = paging ? 'limit ? offset ?' : '';
    const pageParams = paging
      ? [paging.limit, (paging.page - 1) * paging.limit]
      : [];

    const [rows, counts, availableByModel] = await Promise.all([
      connection.execute<DeviceInventoryRow[]>(
        `${cte.sql}
        select id, imei, manufacturer, model, firmware_version, protocol, tenant_id,
          tenant_name, bucket, assigned_status, status, lifecycle_status, signal_strength, last_seen,
          vehicle_id, assigned_at, created_at, updated_at, provision_status,
          provision_attempts, provision_next_attempt_at, provision_error
        from flagged
        where matched
        order by created_at desc, id asc
        ${pageSql}`,
        [...cte.params, ...pageParams],
      ),
      paging
        ? connection.execute<CountsRow[]>(
            `${cte.sql}
            select
              (count(*) filter (where matched))::int as total,
              count(*)::int as "all",
              (count(*) filter (where bucket = 'active'))::int as active,
              (count(*) filter (where bucket = 'inactive'))::int as inactive,
              (count(*) filter (where bucket = 'assigned'))::int as assigned,
              (count(*) filter (where bucket = 'unassigned'))::int as unassigned,
              ${FAILED_PROVISION_SQL} as failed_provision,
              (count(*) filter (where assigned_status = 'active'))::int as status_active,
              (count(*) filter (where assigned_status = 'inactive'))::int as status_inactive,
              (count(*) filter (where assigned_status = 'suspended'))::int as status_suspended,
              (count(*) filter (where assigned_status = 'failed'))::int as status_failed
            from flagged`,
            cte.params,
          )
        : Promise.resolve([] as CountsRow[]),
      paging && filters.scope === 'available'
        ? connection.execute<ModelCount[]>(
            `${cte.sql}
            select manufacturer, model, count(*)::int as available
            from flagged
            group by manufacturer, model
            order by manufacturer, model`,
            cte.params,
          )
        : Promise.resolve(undefined),
    ]);

    const items = rows.map((row) => {
      const tenantId = row.tenant_id?.toString() ?? '';
      return {
        id: row.id?.toString() ?? '',
        imei: row.imei?.toString() ?? '',
        manufacturer: row.manufacturer?.toString() ?? '',
        model: row.model?.toString() ?? '',
        firmwareVersion: row.firmware_version?.toString() ?? null,
        protocol: row.protocol?.toString() ?? null,
        tenantId,
        tenantName: row.tenant_name?.toString() ?? 'Unknown tenant',
        isPlatformStock: tenantId === SYSTEM_TENANT_ID,
        bucket: (row.bucket?.toString() ?? 'unassigned') as InventoryBucket,
        assignedStatus: (row.assigned_status?.toString() ?? 'inactive') as AssignedStatus,
        lifecycleStatus: row.lifecycle_status?.toString() ?? 'registered',
        operationalStatus: row.status?.toString() ?? 'registered',
        signalStrength:
          row.signal_strength == null ? null : Number(row.signal_strength),
        lastSeen: this.toIsoString(row.last_seen),
        vehicleId: row.vehicle_id?.toString() ?? null,
        assignedAt: this.toIsoString(row.assigned_at),
        createdAt: this.toIsoString(row.created_at) ?? new Date().toISOString(),
        updatedAt: this.toIsoString(row.updated_at) ?? new Date().toISOString(),
        provisionStatus: row.provision_status?.toString() ?? null,
        provisionAttempts: Number(row.provision_attempts ?? 0),
        provisionNextAttemptAt: this.toIsoString(
          row.provision_next_attempt_at,
        ),
        provisionError: row.provision_error?.toString() ?? null,
      };
    });

    const c = counts[0];
    return {
      items,
      availableByModel,
      total: c ? Number(c.total ?? 0) : items.length,
      summary: c
        ? {
            all: Number(c.all ?? 0),
            active: Number(c.active ?? 0),
            inactive: Number(c.inactive ?? 0),
            assigned: Number(c.assigned ?? 0),
            unassigned: Number(c.unassigned ?? 0),
            failedProvision: Number(c.failed_provision ?? 0),
            byAssignedStatus: {
              active: Number(c.status_active ?? 0),
              inactive: Number(c.status_inactive ?? 0),
              suspended: Number(c.status_suspended ?? 0),
              failed: Number(c.status_failed ?? 0),
            },
          }
        : { ...EMPTY_SUMMARY },
    };
  }

  private toIsoString(value?: string | Date | null) {
    if (!value) {
      return null;
    }
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
}
