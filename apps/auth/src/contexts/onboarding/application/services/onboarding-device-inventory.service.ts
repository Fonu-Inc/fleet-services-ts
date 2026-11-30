import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { tableExists } from '@shared/db';
import { freePlatformStockSql } from '@auth/device-stock/infrastructure/persistence/free-platform-stock.sql';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

type CountRow = { count?: number | string };

export type DeviceInventoryAvailability = {
  /** False only in in-memory mode, where there is no shared warehouse. */
  tracked: boolean;
  availableQuantity: number;
};

/**
 * The public onboarding flow needs only a count, never device serials or the
 * wider warehouse inventory. This deliberately keeps that information out of
 * the browser while using the same authoritative `fleet_devices` lifecycle
 * state as the platform inventory screen.
 */
@Injectable()
export class OnboardingDeviceInventoryService {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DeviceStockWaitlistRepository) private readonly waitlist?: DeviceStockWaitlistRepository) {}

  private async fleetDevicesExists(): Promise<boolean> {
    const connection = (await getAuthOrm(this.config.db)).em.getConnection();
    return tableExists(connection, 'fleet_devices');
  }

  async availability(model?: { manufacturer: string | null; model: string | null }): Promise<DeviceInventoryAvailability> {
    // In-memory mode has no shared warehouse. Do not turn local/test onboarding
    // into a fake stock-out; durable environments always perform the check.
    if (this.config.persistence.backend === 'in-memory') {
      return { tracked: false, availableQuantity: Number.MAX_SAFE_INTEGER };
    }

    if (!(await this.fleetDevicesExists())) {
      return { tracked: true, availableQuantity: 0 };
    }
    const connection = (await getAuthOrm(this.config.db)).em.getConnection();

    const filters = [freePlatformStockSql()];
    const params = [SYSTEM_TENANT_ID];
    if (model?.manufacturer) {
      filters.push('lower(trim(manufacturer)) = lower(trim(?))');
      params.push(model.manufacturer);
    }
    if (model?.model) {
      filters.push('lower(trim(model)) = lower(trim(?))');
      params.push(model.model);
    }
    const [row] = await connection.execute<CountRow[]>(
      `select count(*)::int as count from fleet_devices where ${filters.join(' and ')}`,
      params,
    );
    return { tracked: true, availableQuantity: Math.max(0, Number(row?.count ?? 0) || 0) };
  }

  /** Only devices already allocated to the tenant can back a new checkout. */
  async checkoutQuantity(tenantId: string | null | undefined, requested: number, applicationId?: string): Promise<number> {
    if (requested < 1) return 0;
    if (this.config.persistence.backend === 'in-memory') return requested;
    if (applicationId) {
      const reserved = await this.waitlist?.initialCount(applicationId);
      if (reserved != null) return Math.min(requested,reserved);
    }
    if (!tenantId || !(await this.fleetDevicesExists())) return 0;
    const connection = (await getAuthOrm(this.config.db)).em.getConnection();
    const [row] = await connection.execute<CountRow[]>(
      `select count(*)::int as count from fleet_devices
       where tenant_id = ? and hold_cause is null
         and lifecycle_status not in ('faulty', 'suspended', 'decommissioned')`,
      [tenantId],
    );
    const held = Math.max(0, Number(row?.count ?? 0) || 0);
    if (!applicationId) return Math.min(requested, held);
    const [allocation] = await connection.execute<{ initial_billable: number | null }[]>(
      'select initial_billable from onboarding_device_allocations where application_id = ? and tenant_id = ?',
      [applicationId, tenantId],
    );
    return Math.min(requested, held, allocation?.initial_billable ?? requested);
  }

  /** Devices a tenant holds that are still in service. */
  async heldBy(tenantId: string): Promise<number> {
    if (this.config.persistence.backend === 'in-memory') return 0;

    if (!(await this.fleetDevicesExists())) return 0;
    const connection = (await getAuthOrm(this.config.db)).em.getConnection();

    const [row] = await connection.execute<CountRow[]>(
      "select count(*)::int as count from fleet_devices where tenant_id = ? and lifecycle_status <> 'decommissioned'",
      [tenantId],
    );
    return Math.max(0, Number(row?.count ?? 0) || 0);
  }
}
