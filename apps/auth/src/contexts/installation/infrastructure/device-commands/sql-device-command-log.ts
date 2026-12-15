import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  DeviceCheck,
  DeviceCommandLog,
  DeviceCommandSend,
  DeviceCommandStatus,
  DeviceCommandVia,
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
         mismatches = '[]', corrected = false, gprsset_reply = null, param_reply = null,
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
         mismatches = ?, corrected = ?, gprsset_reply = ?, param_reply = ?, finished_at = ?
       where assignment_id = ?`,
      [
        check.status, check.reason, check.online, check.gpsFix,
        check.readBack ? JSON.stringify(check.readBack) : null,
        check.expected ? JSON.stringify(check.expected) : null,
        JSON.stringify(check.mismatches), check.corrected,
        check.gprssetReply?.slice(0, 1000) ?? null, check.paramReply?.slice(0, 1000) ?? null,
        check.finishedAt, check.assignmentId,
      ],
    );
  }

  async claimLiveNotice(assignmentId: string, orderId: string): Promise<boolean> {
    if (!this.enabled) return false;
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into installation_live_notices (assignment_id, order_id) values (?, ?)
       on conflict (assignment_id) do nothing returning assignment_id`,
      [assignmentId, orderId],
    );
    return rows.length > 0;
  }
}
