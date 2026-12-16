import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  DeviceCheck,
  DeviceCommandLog,
  DeviceCommandSend,
  DeviceCommandStatus,
  DeviceCommandVia,
  NoticeOutcome,
  UnitFacts,
  UnitNotice,
  UnitNoticeKind,
} from '@auth/installation/domain/ports/device-command-log.port';

type Row = Record<string, unknown>;

/** A running check older than this is treated as abandoned (the pod restarted mid-check). */
const STALE_CHECK_MS = 5 * 60_000;

const json = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return value as T;
};
const dateOrNull = (value: unknown) => (value ? new Date(value as string) : null);

const toSend = (r: Row): DeviceCommandSend => ({
  id: String(r.id),
  orderId: String(r.order_id),
  assignmentId: String(r.assignment_id),
  command: String(r.command),
  via: (r.sent_via as DeviceCommandVia) ?? 'sms',
  status: r.status as DeviceCommandStatus,
  reply: (r.reply as string | null) ?? null,
  replyAt: dateOrNull(r.reply_at),
  error: (r.error as string | null) ?? null,
  sentBy: (r.sent_by as string | null) ?? null,
  sentAt: new Date(r.sent_at as string),
});

const toCheck = (r: Row): DeviceCheck => ({
  assignmentId: String(r.assignment_id),
  orderId: String(r.order_id),
  status: r.status as DeviceCheck['status'],
  reason: (r.reason as string | null) ?? null,
  online: (r.online as boolean | null) ?? null,
  gpsFix: (r.gps_fix as boolean | null) ?? null,
  readBack: json(r.read_back, null),
  expected: json(r.expected, null),
  mismatches: json(r.mismatches, []),
  corrected: r.corrected === true,
  gprssetReply: (r.gprsset_reply as string | null) ?? null,
  paramReply: (r.param_reply as string | null) ?? null,
  startedAt: new Date(r.started_at as string),
  finishedAt: dateOrNull(r.finished_at),
  telemetry: json(r.telemetry, null),
});

/** A claim stuck in 'sending' this long (the pod died mid-send) may be taken again. */
const STALE_NOTICE_MS = 10 * 60_000;
export const MAX_NOTICE_ATTEMPTS = 5;

const toNotice = (r: Row): UnitNotice => ({
  assignmentId: String(r.assignment_id),
  orderId: String(r.order_id),
  kind: r.kind as UnitNoticeKind,
  status: r.status as UnitNotice['status'],
  attempts: Number(r.attempts ?? 0),
  error: (r.error as string | null) ?? null,
  channels: json(r.channels, {}),
  sentAt: dateOrNull(r.sent_at),
  updatedAt: new Date(r.updated_at as string),
});

@Injectable()
export class SqlDeviceCommandLog implements DeviceCommandLog {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private get enabled() {
    return this.config.persistence.backend === 'mikro-orm';
  }

  private async conn() {
    return (await getAuthOrm(this.config.db)).em.getConnection();
  }

  async simNumber(assignmentId: string, imei: string | null): Promise<string | null> {
    if (!this.enabled) return null;
    const rows = await (await this.conn()).execute<Row[]>(
      `select coalesce(
         (select nullif(btrim(a.sim_number), '') from installation_device_assignments a where a.id::text = ?),
         (select nullif(btrim(s.msisdn), '') from iot_sims s where ?::text is not null and s.device_imei = ? and nullif(btrim(s.msisdn), '') is not null order by s.updated_at desc limit 1),
         (select nullif(btrim(r.sim_number), '') from device_partner_restocks r where ?::text is not null and r.imei = ? and nullif(btrim(r.sim_number), '') is not null order by r.created_at desc limit 1)
       ) as sim_number`,
      [assignmentId, imei, imei, imei, imei],
    );
    return (rows[0]?.sim_number as string | null) ?? null;
  }

  async saveSimNumber(assignmentId: string, simNumber: string): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(`update installation_device_assignments set sim_number = ? where id::text = ?`, [simNumber, assignmentId]);
  }

  async sendsSince(assignmentId: string, since: Date): Promise<DeviceCommandSend[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select * from installation_device_commands where assignment_id = ? and sent_at >= ? order by sent_at desc`,
      [assignmentId, since],
    );
    return rows.map(toSend);
  }

  async record(send: DeviceCommandSend): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(
      `insert into installation_device_commands
         (id, order_id, assignment_id, command, sent_via, status, reply, reply_at, error, sent_by, sent_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [send.id, send.orderId, send.assignmentId, send.command, send.via, send.status, send.reply, send.replyAt, send.error, send.sentBy, send.sentAt],
    );
  }

  async settle(id: string, status: DeviceCommandStatus, reply: string | null, replyAt: Date | null): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(
      `update installation_device_commands set status = ?, reply = ?, reply_at = ? where id = ? and status = 'awaiting_reply'`,
      [status, reply?.slice(0, 1000) ?? null, replyAt, id],
    );
  }

  async forOrder(orderId: string): Promise<DeviceCommandSend[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select * from installation_device_commands where order_id = ? order by sent_at desc limit 100`,
      [orderId],
    );
    return rows.map(toSend);
  }

  async check(assignmentId: string): Promise<DeviceCheck | null> {
    if (!this.enabled) return null;
    const rows = await (await this.conn()).execute<Row[]>(`select * from installation_device_checks where assignment_id = ?`, [assignmentId]);
    return rows[0] ? toCheck(rows[0]) : null;
  }

  async checksForOrder(orderId: string): Promise<DeviceCheck[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(`select * from installation_device_checks where order_id = ?`, [orderId]);
    return rows.map(toCheck);
  }

  async startCheck(assignmentId: string, orderId: string, now: Date): Promise<boolean> {
    if (!this.enabled) return false;
    const stale = new Date(now.getTime() - STALE_CHECK_MS);
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into installation_device_checks (assignment_id, order_id, status, started_at)
       values (?, ?, 'running', ?)
       on conflict (assignment_id) do update set
         status = 'running', reason = null, online = null, gps_fix = null, read_back = null, expected = null,
         mismatches = '[]', corrected = false, gprsset_reply = null, param_reply = null, telemetry = null,
         started_at = excluded.started_at, finished_at = null
       where installation_device_checks.status <> 'running' or installation_device_checks.started_at < ?
       returning assignment_id`,
      [assignmentId, orderId, now, stale],
    );
    return rows.length > 0;
  }

  async saveCheck(check: DeviceCheck): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(
      `update installation_device_checks set status = ?, reason = ?, online = ?, gps_fix = ?, read_back = ?, expected = ?,
         mismatches = ?, corrected = ?, gprsset_reply = ?, param_reply = ?, telemetry = ?, finished_at = ?
       where assignment_id = ?`,
      [
        check.status, check.reason, check.online, check.gpsFix,
        check.readBack ? JSON.stringify(check.readBack) : null,
        check.expected ? JSON.stringify(check.expected) : null,
        JSON.stringify(check.mismatches), check.corrected,
        check.gprssetReply?.slice(0, 1000) ?? null, check.paramReply?.slice(0, 1000) ?? null,
        check.telemetry ? JSON.stringify(check.telemetry) : null,
        check.finishedAt, check.assignmentId,
      ],
    );
  }

  async claimLiveNotice(assignmentId: string, orderId: string): Promise<boolean> {
    return !!(await this.claimNotice(assignmentId, orderId, 'live', new Date()));
  }

  async claimNotice(assignmentId: string, orderId: string, kind: UnitNoticeKind, now: Date): Promise<{ sentChannels: string[] } | null> {
    if (!this.enabled) return null;
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into installation_unit_notices (assignment_id, kind, order_id, status, attempts, updated_at)
       values (?, ?, ?, 'sending', 1, ?)
       on conflict (assignment_id, kind) do update set status = 'sending', attempts = installation_unit_notices.attempts + 1,
         error = null, updated_at = excluded.updated_at
       where installation_unit_notices.attempts < ?
         and (installation_unit_notices.status = 'failed'
           or (installation_unit_notices.status = 'sending' and installation_unit_notices.updated_at < ?))
       returning channels`,
      [assignmentId, kind, orderId, now, MAX_NOTICE_ATTEMPTS, new Date(now.getTime() - STALE_NOTICE_MS)],
    );
    if (!rows[0]) return null;
    const channels = json<Record<string, string>>(rows[0].channels, {});
    return { sentChannels: Object.keys(channels).filter((c) => channels[c] === 'sent') };
  }

  async settleNotice(assignmentId: string, kind: UnitNoticeKind, outcome: NoticeOutcome, now: Date): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(
      `update installation_unit_notices set status = ?, error = ?, sent_at = ?, updated_at = ?,
         channels = coalesce(channels, '{}'::jsonb) || ?::jsonb
       where assignment_id = ? and kind = ?`,
      [
        outcome.sent ? 'sent' : 'failed', outcome.sent ? null : (outcome.error ?? 'unknown error').slice(0, 500), outcome.sent ? now : null, now,
        JSON.stringify(outcome.channels ?? {}), assignmentId, kind,
      ],
    );
  }

  async saveUnitFacts(assignmentId: string, orderId: string, facts: UnitFacts): Promise<void> {
    if (!this.enabled) return;
    await (await this.conn()).execute(
      `insert into installation_unit_facts (assignment_id, order_id, external_power, at, updated_at) values (?, ?, ?, ?, now())
       on conflict (assignment_id) do update set external_power = excluded.external_power, at = excluded.at, updated_at = now()
       where installation_unit_facts.at is null or excluded.at is null or installation_unit_facts.at <= excluded.at`,
      [assignmentId, orderId, facts.externalPower, facts.at],
    );
  }

  async unitFacts(orderId: string): Promise<Map<string, UnitFacts>> {
    if (!this.enabled) return new Map();
    const rows = await (await this.conn()).execute<Row[]>(
      `select assignment_id, external_power, at from installation_unit_facts where order_id = ?`, [orderId]);
    return new Map(rows.map((r) => [String(r.assignment_id), { externalPower: (r.external_power as boolean | null) ?? null, at: dateOrNull(r.at) }]));
  }

  async noticesForOrder(orderId: string): Promise<UnitNotice[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select * from installation_unit_notices where order_id = ? order by updated_at desc`, [orderId]);
    return rows.map(toNotice);
  }

  async ordersMissingLiveNotice(since: Date, limit: number): Promise<string[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select o.id from installation_orders o
         join installation_device_assignments a on a.order_id = o.id and a.fleet_device_id is not null
         join fleet_devices d on d.id::text = a.fleet_device_id::text and d.vehicle_id is not null
         left join installation_unit_notices n on n.assignment_id = a.id and n.kind = 'live'
        where o.status = 'completed' and o.completed_at >= ?
          and (n.assignment_id is null or (n.status = 'failed' and n.attempts < ?))
        group by o.id, o.completed_at
        order by o.completed_at asc
        limit ?`,
      [since, MAX_NOTICE_ATTEMPTS, limit],
    );
    return rows.map((r) => String(r.id));
  }
}
