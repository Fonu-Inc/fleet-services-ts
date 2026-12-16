import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { NO_OVERRIDES, type ModelSetupOverrides } from '@auth/installation/domain/platform-values';

type Row = Record<string, unknown>;

const positive = (v: unknown) => (v !== null && v !== undefined && Number(v) > 0 ? Number(v) : null);

export function overridesOf(row: Row | null | undefined): ModelSetupOverrides {
  if (!row) return NO_OVERRIDES;
  return {
    intervalMovingSeconds: positive(row.interval_moving_seconds),
    intervalParkedSeconds: positive(row.interval_parked_seconds),
    heartbeatMinutes: positive(row.heartbeat_minutes),
    apn: typeof row.apn === 'string' && row.apn.trim() ? row.apn.trim() : null,
  };
}

/** Per-model setup values on system_device_models; in-memory runs keep them in a map. */
@Injectable()
export class SqlModelSetupValuesStore {
  private readonly memory = new Map<string, ModelSetupOverrides>();

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private get enabled() {
    return this.config.persistence.backend === 'mikro-orm';
  }

  private async conn() {
    return (await getAuthOrm(this.config.db)).em.getConnection();
  }

  /** Null when the catalogue model does not exist. */
  async get(catalogId: string): Promise<ModelSetupOverrides | null> {
    if (!this.enabled) return this.memory.get(catalogId) ?? NO_OVERRIDES;
    const [row] = await (await this.conn()).execute<Row[]>(
      `select interval_moving_seconds, interval_parked_seconds, heartbeat_minutes, apn from system_device_models where id::text = ?`, [catalogId]);
    return row ? overridesOf(row) : null;
  }

  async many(catalogIds: string[]): Promise<Map<string, ModelSetupOverrides>> {
    const ids = [...new Set(catalogIds)];
    if (!ids.length) return new Map();
    if (!this.enabled) return new Map(ids.map((id) => [id, this.memory.get(id) ?? NO_OVERRIDES]));
    const rows = await (await this.conn()).execute<Row[]>(
      `select id::text as id, interval_moving_seconds, interval_parked_seconds, heartbeat_minutes, apn
         from system_device_models where id::text in (${ids.map(() => '?').join(',')})`, ids);
    return new Map(rows.map((r) => [String(r.id), overridesOf(r)]));
  }

  async save(catalogId: string, next: ModelSetupOverrides): Promise<boolean> {
    if (!this.enabled) {
      this.memory.set(catalogId, next);
      return true;
    }
    const rows = await (await this.conn()).execute<Row[]>(
      `update system_device_models set interval_moving_seconds = ?, interval_parked_seconds = ?, heartbeat_minutes = ?, apn = ?, updated_at = now()
        where id::text = ? returning id`,
      [next.intervalMovingSeconds, next.intervalParkedSeconds, next.heartbeatMinutes, next.apn, catalogId]);
    return rows.length > 0;
  }
}
