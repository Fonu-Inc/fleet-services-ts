import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { DeviceCommandLog, DeviceCommandSend } from '@auth/installation/domain/ports/device-command-log.port';

type Row = Record<string, unknown>;

const toSend = (r: Row): DeviceCommandSend => ({
  id: String(r.id),
  orderId: String(r.order_id),
  assignmentId: String(r.assignment_id),
  command: String(r.command),
  status: r.status === 'failed' ? 'failed' : 'sent',
  messageId: (r.message_id as string | null) ?? null,
  providerMessageId: (r.provider_message_id as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  sentBy: String(r.sent_by),
  sentAt: new Date(r.sent_at as string),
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
         (id, order_id, assignment_id, command, status, message_id, provider_message_id, error, sent_by, sent_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [send.id, send.orderId, send.assignmentId, send.command, send.status, send.messageId, send.providerMessageId, send.error, send.sentBy, send.sentAt],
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
}
