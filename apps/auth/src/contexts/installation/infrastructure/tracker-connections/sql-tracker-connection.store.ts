import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { inferPurpose, purposeOf, type CommandPurpose } from '@shared/devices';
import { overridesOf } from '@auth/installation/infrastructure/device-guides/sql-model-setup-values.store';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { MOVE_RESET, emptyConnection, type TrackerConnection } from '@auth/installation/domain/tracker-connection';
import type { ModelCommand, ServerSetupTemplate, TrackerConnectionStore } from '@auth/installation/domain/ports/tracker-connection-store.port';

type Row = Record<string, unknown>;

/** The tracker had moved (or was on a pool port) before this enrolment-port connection. */
const REFITTED = '(tracker_connections.moved_at is not null or tracker_connections.on_permanent_port is true)';

const COLUMNS: Record<keyof Omit<TrackerConnection, 'imei'>, string> = {
  port: 'port', at: 'at', onPermanentPort: 'on_permanent_port', movedAt: 'moved_at', moveAttempts: 'move_attempts',
  lastMoveAt: 'last_move_at', moveError: 'move_error', moveAlertedAt: 'move_alerted_at', carrier: 'carrier',
  carrierDetail: 'carrier_detail', carrierCheckedAt: 'carrier_checked_at', carrierBlockedAt: 'carrier_blocked_at',
  carrierBlockReason: 'carrier_block_reason', carrierBlockClearedBy: 'carrier_block_cleared_by',
  carrierBlockClearedAt: 'carrier_block_cleared_at', carrierBlockClearedReason: 'carrier_block_cleared_reason', apnProbeSentAt: 'apn_probe_sent_at', apnReported: 'apn_reported',
};

const date = (v: unknown) => (v ? new Date(v as string) : null);
const json = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; } }
  return [];
};

export function toConnection(r: Row): TrackerConnection {
  return {
    imei: String(r.imei),
    port: r.port === null || r.port === undefined ? null : Number(r.port),
    at: date(r.at),
    onPermanentPort: (r.on_permanent_port as boolean | null) ?? null,
    movedAt: date(r.moved_at),
    moveAttempts: Number(r.move_attempts ?? 0),
    lastMoveAt: date(r.last_move_at),
    moveError: (r.move_error as string | null) ?? null,
    moveAlertedAt: date(r.move_alerted_at),
    carrier: (r.carrier as TrackerConnection['carrier']) ?? null,
    carrierDetail: (r.carrier_detail as string | null) ?? null,
    carrierCheckedAt: date(r.carrier_checked_at),
    carrierBlockedAt: date(r.carrier_blocked_at),
    carrierBlockReason: (r.carrier_block_reason as string | null) ?? null,
    carrierBlockClearedBy: (r.carrier_block_cleared_by as string | null) ?? null,
    carrierBlockClearedAt: date(r.carrier_block_cleared_at),
    carrierBlockClearedReason: (r.carrier_block_cleared_reason as string | null) ?? null,
    apnProbeSentAt: date(r.apn_probe_sent_at),
    apnReported: (r.apn_reported as string | null) ?? null,
  };
}

/** The first command of a purpose in a model's list: partner commands carry one, catalogue strings are inferred. */
function commandFor(commands: unknown[], purposes: string[]): string | null {
  for (const purpose of purposes) {
    const found = commands.find((c) => typeof c === 'string'
      ? inferPurpose(c) === purpose
      : !!c && typeof (c as { command?: unknown }).command === 'string' && purposeOf(c as { command: string }) === purpose);
    if (found) return typeof found === 'string' ? found : String((found as { command: string }).command);
  }
  return null;
}

@Injectable()
export class SqlTrackerConnectionStore implements TrackerConnectionStore {
  private readonly memory = new Map<string, TrackerConnection>();

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private get enabled() {
    return this.config.persistence.backend === 'mikro-orm';
  }

  private async conn() {
    return (await getAuthOrm(this.config.db)).em.getConnection();
  }

  async get(imei: string): Promise<TrackerConnection | null> {
    if (!this.enabled) return this.memory.get(imei) ?? null;
    const [row] = await (await this.conn()).execute<Row[]>(`select * from tracker_connections where imei = ?`, [imei]);
    return row ? toConnection(row) : null;
  }

  async recordConnection(imei: string, port: number, at: Date, onPermanentPort: boolean): Promise<TrackerConnection> {
    if (!this.enabled) {
      const c = { ...(this.memory.get(imei) ?? emptyConnection(imei)) };
      if (c.at && c.at > at) return c;
      if (!onPermanentPort && (c.movedAt || c.onPermanentPort === true)) Object.assign(c, MOVE_RESET);
      Object.assign(c, { port, at, onPermanentPort, movedAt: c.movedAt ?? (onPermanentPort && c.moveAttempts > 0 ? at : null) });
      this.memory.set(imei, c);
      return c;
    }
    const [row] = await (await this.conn()).execute<Row[]>(
      `insert into tracker_connections (imei, port, at, on_permanent_port, updated_at) values (?, ?, ?, ?, now())
       on conflict (imei) do update set
         port = excluded.port, at = excluded.at, on_permanent_port = excluded.on_permanent_port,
         moved_at = case
           when not excluded.on_permanent_port then case when ${REFITTED} then null else tracker_connections.moved_at end
           when tracker_connections.moved_at is null and tracker_connections.move_attempts > 0 then excluded.at
           else tracker_connections.moved_at end,
         move_attempts = case when not excluded.on_permanent_port and ${REFITTED} then 0 else tracker_connections.move_attempts end,
         last_move_at = case when not excluded.on_permanent_port and ${REFITTED} then null else tracker_connections.last_move_at end,
         move_alerted_at = case when not excluded.on_permanent_port and ${REFITTED} then null else tracker_connections.move_alerted_at end,
         move_error = case when not excluded.on_permanent_port and ${REFITTED} then null else tracker_connections.move_error end,
         updated_at = now()
       where tracker_connections.at is null or tracker_connections.at <= excluded.at
       returning *`,
      [imei, port, at, onPermanentPort],
    );
    return row ? toConnection(row) : (await this.get(imei))!;
  }

  async patch(imei: string, fields: Partial<Omit<TrackerConnection, 'imei'>>): Promise<void> {
    const keys = (Object.keys(fields) as (keyof typeof COLUMNS)[]).filter((k) => k in COLUMNS);
    if (!keys.length) return;
    if (!this.enabled) {
      this.memory.set(imei, { ...(this.memory.get(imei) ?? emptyConnection(imei)), ...fields });
      return;
    }
    const cols = keys.map((k) => COLUMNS[k]);
    const values = keys.map((k) => fields[k] ?? null);
    await (await this.conn()).execute(
      `insert into tracker_connections (imei, ${cols.join(', ')}, updated_at) values (?, ${cols.map(() => '?').join(', ')}, now())
       on conflict (imei) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}, updated_at = now()`,
      [imei, ...values],
    );
  }

  async unmoved(since: Date, limit: number): Promise<TrackerConnection[]> {
    if (!this.enabled) {
      return [...this.memory.values()].filter((c) => c.onPermanentPort === false && !c.movedAt
        && ((c.at && c.at >= since) || (!c.at && c.lastMoveAt && c.lastMoveAt >= since))).slice(0, limit);
    }
    const rows = await (await this.conn()).execute<Row[]>(
      `select * from tracker_connections
        where on_permanent_port = false and moved_at is null
          and (at >= ? or (at is null and last_move_at >= ?))
        order by coalesce(at, last_move_at) desc limit ?`,
      [since, since, limit],
    );
    return rows.map(toConnection);
  }

  async claimBlock(imei: string, reason: string, now: Date): Promise<boolean> {
    if (!this.enabled) {
      const c = this.memory.get(imei) ?? emptyConnection(imei);
      if (c.carrierBlockedAt || c.carrierBlockClearedReason === reason) return false;
      this.memory.set(imei, { ...c, carrierBlockedAt: now, carrierBlockReason: reason });
      return true;
    }
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into tracker_connections (imei, carrier_blocked_at, carrier_block_reason, updated_at) values (?, ?, ?, now())
       on conflict (imei) do update set carrier_blocked_at = excluded.carrier_blocked_at,
         carrier_block_reason = excluded.carrier_block_reason, updated_at = now()
       where tracker_connections.carrier_blocked_at is null
         and tracker_connections.carrier_block_cleared_reason is distinct from excluded.carrier_block_reason
       returning imei`,
      [imei, now, reason],
    );
    return rows.length > 0;
  }

  async claimApnProbe(imei: string, now: Date): Promise<boolean> {
    if (!this.enabled) {
      const c = this.memory.get(imei) ?? emptyConnection(imei);
      if (c.apnProbeSentAt) return false;
      this.memory.set(imei, { ...c, apnProbeSentAt: now });
      return true;
    }
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into tracker_connections (imei, apn_probe_sent_at, updated_at) values (?, ?, now())
       on conflict (imei) do update set apn_probe_sent_at = excluded.apn_probe_sent_at, updated_at = now()
       where tracker_connections.apn_probe_sent_at is null
       returning imei`,
      [imei, now],
    );
    return rows.length > 0;
  }

  async awaitingApn(since: Date, limit: number): Promise<TrackerConnection[]> {
    if (!this.enabled) return [...this.memory.values()].filter((c) => c.apnProbeSentAt && c.apnProbeSentAt >= since && !c.apnReported).slice(0, limit);
    const rows = await (await this.conn()).execute<Row[]>(
      `select * from tracker_connections where apn_probe_sent_at >= ? and apn_reported is null order by apn_probe_sent_at limit ?`,
      [since, limit],
    );
    return rows.map(toConnection);
  }

  async serverSetupFor(imei: string): Promise<ServerSetupTemplate | null> {
    const found = await this.modelCommands(imei);
    if (!found) return null;
    return {
      ...found.template,
      serverSetup: commandFor(found.commands, ['server_setup']),
      settingsRead: commandFor(found.commands, ['settings_read']),
    };
  }

  async commandFor(imei: string, purpose: CommandPurpose): Promise<ModelCommand | null> {
    const found = await this.modelCommands(imei);
    return found ? { ...found.template, command: commandFor(found.commands, [purpose]) } : null;
  }

  /** The tracker's fleet device and its model's commands: the routed partner's approved model, else the catalogue's. */
  private async modelCommands(imei: string) {
    if (!this.enabled) return null;
    const conn = await this.conn();
    const [device] = await conn.execute<Row[]>(`select id, manufacturer, model from fleet_devices where imei = ? limit 1`, [imei]);
    if (!device) return null;
    const manufacturer = String(device.manufacturer ?? '');
    const model = String(device.model ?? '');
    const pair = `${manufacturer.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
    const [partner] = await conn.execute<Row[]>(
      `select m.partner_id, m.commands, c.interval_moving_seconds, c.interval_parked_seconds, c.heartbeat_minutes, c.apn
         from device_partner_models m
         left join device_partner_restocks r on r.partner_model_id = m.id and r.imei = ? and r.status <> 'rejected'
         left join system_device_models c on c.id::text = m.catalog_id::text
        where m.status = 'approved'
          and (r.id is not null
            or lower(btrim(m.manufacturer)) || '|' || lower(btrim(m.model)) = ?
            or lower(btrim(c.manufacturer)) || '|' || lower(btrim(c.model)) = ?)
        order by (r.id is not null) desc, m.updated_at desc
        limit 1`,
      [imei, pair, pair],
    );
    const [catalog] = partner ? [] : await conn.execute<Row[]>(
      `select sms_commands, interval_moving_seconds, interval_parked_seconds, heartbeat_minutes, apn from system_device_models where lower(btrim(manufacturer)) = ? and lower(btrim(model)) = ? limit 1`,
      [manufacturer.trim().toLowerCase(), model.trim().toLowerCase()],
    );
    return {
      commands: json(partner?.commands ?? catalog?.sms_commands),
      template: {
        fleetDeviceId: String(device.id),
        manufacturer,
        model,
        partnerId: partner?.partner_id ? String(partner.partner_id) : null,
        overrides: overridesOf(partner ?? catalog),
      },
    };
  }
}
