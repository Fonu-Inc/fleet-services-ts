import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { TrackerPortSettings } from '@auth/installation/domain/tracker-ports';
import type { TrackerPortStore } from '@auth/installation/domain/ports/tracker-port-store.port';

type Row = Record<string, unknown>;

const intArray = (values: number[]) => `{${values.map((v) => Math.trunc(v)).join(',')}}`;
const ports = (value: unknown): number[] =>
  (Array.isArray(value) ? value : String(value ?? '').replace(/[{}]/g, '').split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const portOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));

@Injectable()
export class SqlTrackerPortStore implements TrackerPortStore {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private get enabled() {
    return this.config.persistence.backend === 'mikro-orm';
  }

  private async conn() {
    return (await getAuthOrm(this.config.db)).em.getConnection();
  }

  async settings(): Promise<TrackerPortSettings | null> {
    if (!this.enabled) return null;
    const [r] = await (await this.conn()).execute<Row[]>(`select * from tracker_port_settings where id = 1`);
    if (!r) return null;
    return {
      rangeStart: Number(r.range_start),
      rangeEnd: Number(r.range_end),
      poolPorts: ports(r.pool_ports),
      enrolmentPort: portOrNull(r.enrolment_port),
      previousEnrolmentPort: portOrNull(r.previous_enrolment_port),
      rotatedAt: r.rotated_at ? new Date(r.rotated_at as string) : null,
      rotationIntervalMinutes: Number(r.rotation_interval_minutes),
      graceMinutes: Number(r.grace_minutes),
    };
  }

  async saveRotation(next: TrackerPortSettings, seenRotatedAt: Date | null): Promise<boolean> {
    if (!this.enabled) return false;
    const rows = await (await this.conn()).execute<Row[]>(
      `update tracker_port_settings
          set enrolment_port = ?, previous_enrolment_port = ?, rotated_at = ?, updated_at = now()
        where id = 1 and rotated_at is not distinct from ?::timestamptz
       returning id`,
      [next.enrolmentPort, next.previousEnrolmentPort, next.rotatedAt, seenRotatedAt],
    );
    return rows.length > 0;
  }

  async assignPoolPort(fleetDeviceId: string, imei: string | null, poolPorts: number[]): Promise<number | null> {
    if (!this.enabled || !poolPorts.length) return null;
    const pool = intArray(poolPorts);
    const rows = await (await this.conn()).execute<Row[]>(
      `insert into tracker_pool_assignments (fleet_device_id, imei, pool_port)
       select ?, ?, p.port
         from unnest(?::int[]) as p(port)
         left join (select pool_port, count(*) as n from tracker_pool_assignments group by pool_port) u on u.pool_port = p.port
        order by coalesce(u.n, 0), p.port
        limit 1
       on conflict (fleet_device_id) do update
         set imei = coalesce(excluded.imei, tracker_pool_assignments.imei),
             pool_port = case when tracker_pool_assignments.pool_port = any(?::int[]) then tracker_pool_assignments.pool_port else excluded.pool_port end,
             assigned_at = case when tracker_pool_assignments.pool_port = any(?::int[]) then tracker_pool_assignments.assigned_at else now() end
       returning pool_port`,
      [fleetDeviceId, imei, pool, pool, pool],
    );
    return rows[0] ? Number(rows[0].pool_port) : null;
  }

  async poolUsage(): Promise<{ port: number; devices: number }[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select pool_port, count(*) as devices from tracker_pool_assignments group by pool_port order by pool_port`,
    );
    return rows.map((r) => ({ port: Number(r.pool_port), devices: Number(r.devices) }));
  }

  async fleetDeviceByImei(imei: string): Promise<string | null> {
    if (!this.enabled) return null;
    const rows = await (await this.conn()).execute<Row[]>(`select id from fleet_devices where imei = ? limit 1`, [imei]);
    return rows[0] ? String(rows[0].id) : null;
  }

  async unmovedPorts(since: Date): Promise<number[]> {
    if (!this.enabled) return [];
    const rows = await (await this.conn()).execute<Row[]>(
      `select distinct port from tracker_connections
        where port is not null and moved_at is null and on_permanent_port is not true and at >= ?`, [since]);
    return rows.map((r) => Number(r.port));
  }
}
