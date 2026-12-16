import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm } from "../../../shared/infrastructure/persistence/fleet-orm";
import { OWNER_OPERATOR_ORGANISATION_TYPE, ROLE_IDS, Role } from "@shared/rbac";
import type { TenantOwnerOperatorReader, VehicleQuotaReader } from "../../domain/ports/vehicle-quota-reader.port";

/**
 * Reads the plan allowance owned by the auth service. Both services share one
 * database, so this is a plain join rather than a network call: if it fails the
 * database is unreachable, in which case the vehicle write fails anyway.
 */
@Injectable()
export class MikroVehicleQuotaReader implements VehicleQuotaReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findActiveVehicleLimit(tenantId: string): Promise<number | null> {
    const orm = await getFleetOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<Array<{ max_active_vehicles: number | null }>>(
      `select p.max_active_vehicles
         from system_tenant_onboardings o
         join system_subscription_plans p
           on p.code = o.subscription->>'planCode'
        where o.tenant_id = ?
        limit 1`,
      [tenantId],
    );

    const limit = rows[0]?.max_active_vehicles;
    // No onboarding row, no plan, or an explicitly unlimited plan all mean
    // "do not restrict". Only a real number caps the tenant.
    if (limit === undefined || limit === null) return null;
    return Number(limit);
  }
}

@Injectable()
export class MikroTenantOwnerOperatorReader implements TenantOwnerOperatorReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async ownerOperatorOf(tenantId: string): Promise<string | null> {
    if (this.config.persistence.backend === "in-memory") return null;
    const orm = await getFleetOrm(this.config.db);
    const rows = await orm.em.getConnection().execute<Array<{ id: string }>>(
      `select u.id
         from system_tenant_onboardings o
         join auth_users u on u.tenant_id::text = o.tenant_id::text and u.role_id = ?
        where o.tenant_id::text = ? and o.organization_type = ?
        order by u.created_at
        limit 1`,
      [ROLE_IDS[Role.OWNER_OPERATOR], tenantId, OWNER_OPERATOR_ORGANISATION_TYPE],
    );
    return rows[0]?.id ?? null;
  }
}

/** Used when the service runs on the in-memory backend, where no plan data exists. */
@Injectable()
export class UnlimitedVehicleQuotaReader implements VehicleQuotaReader {
  async findActiveVehicleLimit(): Promise<number | null> {
    return null;
  }
}
