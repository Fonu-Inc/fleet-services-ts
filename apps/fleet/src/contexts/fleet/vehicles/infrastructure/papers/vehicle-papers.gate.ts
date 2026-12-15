import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { vehiclePapersPendingSql } from "@shared/devices";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";
import { getFleetOrm } from "../../../shared/infrastructure/persistence/fleet-orm";

/** Refuses a vehicle added in the app for device work until its licence, proof of ownership and roadworthiness certificate clear. */
@Injectable()
export class VehiclePapersGate {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async assertCleared(tenantId: string, vehicleId: string): Promise<void> {
    if (this.config.persistence.backend !== "mikro-orm") return;
    const orm = await getFleetOrm(this.config.db);
    const [row] = await orm.em.fork().getConnection().execute<{ plate: string; pending: boolean }[]>(
      `select v.plate_number plate, ${vehiclePapersPendingSql("v")} pending from fleet_vehicles v where v.id = ? and v.tenant_id = ?`,
      [vehicleId, tenantId],
    );
    if (row?.pending) {
      throw new FleetRuleError(`The papers for ${row.plate} haven't cleared yet. Upload them from the vehicle, or wait for our team to verify them.`);
    }
  }
}
