import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { pgTextArray } from "@shared/db";
import { getFleetOrm } from "../../shared/infrastructure/persistence/fleet-orm";
import type { AlertInboxRepository, AlertInboxState } from "../domain/alert-inbox.repository";

// Shares the geofence feed's read table, so an alert read in the bell reads as read there too.
@Injectable()
export class MikroAlertInboxRepository implements AlertInboxRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findStates(tenantId: string, userId: string, alertIds: readonly string[]) {
    const states = new Map<string, AlertInboxState>();
    if (alertIds.length === 0) return states;
    const rows = await this.execute<Array<{ alert_id: string; read_at: Date; cleared_at: Date | null }>>(
      `select alert_id, read_at, cleared_at
         from fleet_geofence_alert_reads
        where tenant_id = ? and read_by = ? and alert_id = any(?::text[])`,
      [tenantId, userId, pgTextArray([...alertIds])],
    );
    for (const row of rows) {
      states.set(row.alert_id, { alertId: row.alert_id, readAt: new Date(row.read_at), clearedAt: row.cleared_at ? new Date(row.cleared_at) : null });
    }
    return states;
  }

  async markRead(tenantId: string, userId: string, alertIds: readonly string[], at: Date) {
    await this.upsert(tenantId, userId, alertIds, at, null, "do nothing");
  }

  async markCleared(tenantId: string, userId: string, alertIds: readonly string[], at: Date) {
    await this.upsert(
      tenantId,
      userId,
      alertIds,
      at,
      at,
      "do update set cleared_at = coalesce(fleet_geofence_alert_reads.cleared_at, excluded.cleared_at)",
    );
  }

  private async upsert(
    tenantId: string,
    userId: string,
    alertIds: readonly string[],
    readAt: Date,
    clearedAt: Date | null,
    onConflict: string,
  ) {
    const ids = [...new Set(alertIds)];
    if (ids.length === 0) return;
    await this.execute<unknown>(
      `insert into fleet_geofence_alert_reads (id, tenant_id, alert_id, read_by, read_at, cleared_at)
       select unnest(?::text[]), ?, unnest(?::text[]), ?, ?, ?
       on conflict (tenant_id, alert_id, read_by) ${onConflict}`,
      [pgTextArray(ids.map(() => randomUUID())), tenantId, pgTextArray(ids), userId, readAt, clearedAt],
    );
  }

  private async execute<T>(sql: string, params: unknown[]): Promise<T> {
    const orm = await getFleetOrm(this.config.db);
    return (await orm.em.fork().getConnection().execute(sql, params)) as T;
  }
}
