import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { runIfLockFree } from "@shared/db";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { errorMessage } from "@shared/errors";
import { emailButton, emailLayout, emailParagraph, emailTable, emailTableRow, MailerService } from "@shared/mailer";
import { sweepSafely } from "@shared/observability";
import { deviceHeartbeat, heartbeatWindow } from "./contexts/fleet/devices/domain/device-heartbeat";
import { TraccarCommandGateway } from "./contexts/fleet/devices/infrastructure/traccar/traccar-command.gateway";
import { HttpDailyDrivingReader } from "./contexts/fleet/reports/infrastructure/http-daily-driving.reader";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { DeviceInsightsContextReader } from "./device-insights-context.reader";
import {
  buildDigest,
  digestHeadline,
  digestTimeZone,
  DIGEST_SEND_HOUR,
  issueTitle,
  localClock,
  localHourToUtc,
  shiftDay,
  type DeviceInsightsDigest,
  type DeviceIssueKind,
  type DigestEvents,
  type DigestTracker,
} from "./device-insights.domain";
import { NotificationPreferencesReader } from "./notification-preferences.reader";
import { VIOLATIONS_REPOSITORY, type ViolationsRepository } from "./violations.repository";

export const DEVICE_INSIGHTS_LOCK_ID = 8_246_113_070_131;
const CHECK_INTERVAL_MS = 60 * 1000;
const RETRY_AFTER_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A send missed by a restart or an outage still goes out this many days later. */
const LATE_SEND_DAYS = 2;
const DUE_PER_SWEEP = 200;
const POWER_LOOKUPS_IN_PARALLEL = 5;
/** People who see the whole account; auth already leaves out anyone without tenant access. */
const DIGEST_ROLES = ["OWNER_OPERATOR", "ENTERPRISE_ADMIN", "FLEET_ADMIN", "OPERATIONS_MANAGER"];

type DeviceRow = {
  id: string;
  imei: string;
  vehicle_id: string;
  last_seen: Date | string | null;
  battery_level: number | null;
  verification_status: string | null;
  plate_number: string;
  make: string | null;
  model: string | null;
};

type DigestRow = { id: string; summary: DeviceInsightsDigest | string; published_at: Date | null; emailed_at: Date | null };

type Execute = { execute(sql: string, params: unknown[]): Promise<unknown> };

/** The app page that shows one day's digest in full. */
export function digestPath(day: string): string {
  return `/device-insights?day=${encodeURIComponent(day)}`;
}

/** Tracker alarms per vehicle and type in [from, to); violations are counted on their own, so they are left out here. */
export async function countAlarms(db: Execute, tenantId: string, from: Date, to: Date): Promise<Array<{ vehicleId: string; type: string; count: number }>> {
  const rows = (await db.execute(
    `select vehicle_id, type, count(*)::int as count from fleet_alerts
     where tenant_id = ? and vehicle_id is not null and type <> 'violation' and triggered_at >= ? and triggered_at < ?
     group by vehicle_id, type`,
    [tenantId, from, to],
  )) as Array<{ vehicle_id: string; type: string; count: number | string }>;
  return rows.map((r) => ({ vehicleId: r.vehicle_id, type: r.type, count: Number(r.count) }));
}

/**
 * Once a day, at 20:00 in the tenant's time zone, a summary of its trackers and vehicles.
 *
 * Each send is a stored job due at 20:00 local, so a restart or outage delays it instead of
 * skipping it. The digest row carries push and email stamps, so a retried job resends neither.
 */
@Injectable()
export class DeviceInsightsDigestService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceInsightsDigestService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(NotificationPreferencesReader) private readonly preferences: NotificationPreferencesReader,
    @Inject(DeviceInsightsContextReader) private readonly context: DeviceInsightsContextReader,
    @Inject(HttpDailyDrivingReader) private readonly driving: HttpDailyDrivingReader,
    @Inject(TraccarCommandGateway) private readonly traccar: Pick<TraccarCommandGateway, "powerAndFix">,
    @Inject(VIOLATIONS_REPOSITORY) private readonly violations: Pick<ViolationsRepository, "dailyCounts">,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== "mikro-orm") return;
    this.timer = setInterval(() => sweepSafely(this.logger, "device_insights_digest", () => this.run()), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    const orm = await getFleetOrm(this.config.db);
    const result = await runIfLockFree(orm, DEVICE_INSIGHTS_LOCK_ID, () => this.sweep(now));
    return result.acquired ? result.value : 0;
  }

  private async connection() {
    return (await getFleetOrm(this.config.db)).em.fork().getConnection();
  }

  private async sweep(now: Date): Promise<number> {
    await this.schedule(now);
    return this.runDue(now);
  }

  /** Stores yesterday's, today's and tomorrow's send for every tenant with a fitted tracker. */
  private async schedule(now: Date): Promise<void> {
    const connection = await this.connection();
    const tenants = await connection.execute<Array<{ tenant_id: string }>>(
      `select distinct d.tenant_id from fleet_devices d
       where d.vehicle_id is not null and d.lifecycle_status not in ('suspended', 'decommissioned')
         and not exists (select 1 from fleet_device_insight_jobs j where j.tenant_id = d.tenant_id and j.run_at > ?)`,
      [new Date(now.getTime() + DAY_MS)],
    );
    for (const { tenant_id: tenantId } of tenants) {
      const settings = await this.context.read(tenantId, []);
      if (!settings) continue;
      const timeZone = digestTimeZone(settings.timezone);
      const today = localClock(now, timeZone).day;
      for (const day of [shiftDay(today, -1), today, shiftDay(today, 1)]) {
        await connection.execute(
          `insert into fleet_device_insight_jobs (tenant_id, day, time_zone, run_at) values (?, ?, ?, ?)
           on conflict (tenant_id, day) do nothing`,
          [tenantId, day, timeZone, localHourToUtc(day, DIGEST_SEND_HOUR, timeZone)],
        );
      }
    }
  }

  private async runDue(now: Date): Promise<number> {
    const connection = await this.connection();
    const due = await connection.execute<Array<{ tenant_id: string; day: string | Date; time_zone: string; attempts: number }>>(
      `select tenant_id, day, time_zone, attempts from fleet_device_insight_jobs
       where status = 'pending' and run_at <= ? and day >= ?::date
       order by run_at limit ${DUE_PER_SWEEP}`,
      [now, shiftDay(now.toISOString().slice(0, 10), -LATE_SEND_DAYS)],
    );
    let delivered = 0;
    for (const job of due) {
      const day = typeof job.day === "string" ? job.day.slice(0, 10) : localClock(job.day, "UTC").day;
      try {
        if (await this.sendDay(job.tenant_id, day, job.time_zone, now)) delivered++;
        await connection.execute(
          `update fleet_device_insight_jobs set status = 'done', done_at = now(), attempts = attempts + 1, last_error = null
           where tenant_id = ? and day = ?`,
          [job.tenant_id, day],
        );
      } catch (error) {
        this.logger.warn(`device_insights_digest_failed:${job.tenant_id}:${day}:${errorMessage(error)}`);
        await connection.execute(
          `update fleet_device_insight_jobs set attempts = attempts + 1, last_error = ?, run_at = ?
           where tenant_id = ? and day = ?`,
          [errorMessage(error).slice(0, 500), new Date(now.getTime() + RETRY_AFTER_MS), job.tenant_id, day],
        );
      }
    }
    return delivered;
  }

  /** Builds, pushes and emails one tenant's digest for a local day; the digest row's stamps stop a resend. */
  private async sendDay(tenantId: string, day: string, timeZone: string, now: Date): Promise<boolean> {
    const connection = await this.connection();
    let [row] = await connection.execute<DigestRow[]>(
      `select id, summary, published_at, emailed_at from fleet_device_insight_digests where tenant_id = ? and day = ?`,
      [tenantId, day],
    );
    if (!row) {
      const digest = await this.build(tenantId, day, timeZone, now);
      if (!digest) return false;
      await connection.execute(
        `insert into fleet_device_insight_digests (id, tenant_id, day, time_zone, issue_count, summary, created_at)
         values (?, ?, ?, ?, ?, ?::jsonb, now()) on conflict (tenant_id, day) do nothing`,
        [randomUUID(), tenantId, day, timeZone, digest.issues.length, JSON.stringify(digest)],
      );
      [row] = await connection.execute<DigestRow[]>(
        `select id, summary, published_at, emailed_at from fleet_device_insight_digests where tenant_id = ? and day = ?`,
        [tenantId, day],
      );
      if (!row) return false;
    }
    if (row.published_at && row.emailed_at) return false;

    const digest = typeof row.summary === "string" ? (JSON.parse(row.summary) as DeviceInsightsDigest) : row.summary;
    if (!row.published_at) {
      await this.publish(tenantId, row.id, digest);
      await connection.execute(`update fleet_device_insight_digests set published_at = now() where id = ?`, [row.id]);
    }
    if (!row.emailed_at) {
      if (digest.issues.length > 0) await this.email(tenantId, row.id, digest);
      await connection.execute(`update fleet_device_insight_digests set emailed_at = now() where id = ?`, [row.id]);
    }
    this.logger.log(`device_insights_digest:${JSON.stringify({ tenantId, day, issues: digest.issues.length })}`);
    return true;
  }

  private async build(tenantId: string, day: string, timeZone: string, now: Date): Promise<DeviceInsightsDigest | null> {
    const connection = await this.connection();
    const rows = await connection.execute<DeviceRow[]>(
      `select d.id, d.imei, d.vehicle_id, d.last_seen, d.battery_level, d.verification_status, v.plate_number, v.make, v.model
       from fleet_devices d join fleet_vehicles v on v.id = d.vehicle_id and v.tenant_id = d.tenant_id
       where d.tenant_id = ? and d.lifecycle_status not in ('suspended', 'decommissioned')`,
      [tenantId],
    );
    if (rows.length === 0) return null;
    const context = await this.context.read(tenantId, rows.map((r) => r.imei));
    if (!context) return null;
    const blocked = new Set(context.carrierBlocked);
    const window = heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds, now.getTime());

    const trackers: DigestTracker[] = rows.map((r) => {
      const lastSeen = r.last_seen ? new Date(r.last_seen).toISOString() : null;
      return {
        deviceId: r.id,
        imei: r.imei,
        vehicleId: r.vehicle_id,
        vehicleLabel: [r.make, r.model, r.plate_number].filter(Boolean).join(" "),
        heartbeat: deviceHeartbeat(lastSeen, window),
        lastSeen,
        batteryLevel: r.battery_level ?? null,
        verificationStatus: r.verification_status ?? null,
        carrierBlocked: blocked.has(r.imei),
        externalPower: null,
        gpsFix: null,
      };
    });
    const reporting = trackers.filter((t) => t.heartbeat !== "never_reported");
    for (let i = 0; i < reporting.length; i += POWER_LOOKUPS_IN_PARALLEL) {
      await Promise.all(reporting.slice(i, i + POWER_LOOKUPS_IN_PARALLEL).map(async (t) => {
        const state = await this.traccar.powerAndFix(t.imei).catch(() => null);
        t.externalPower = state?.externalPower ?? null;
        t.gpsFix = state?.gpsFix ?? null;
      }));
    }

    const vehicleIds = [...new Set(trackers.map((t) => t.vehicleId))];
    const activity = (await this.driving.read(tenantId, vehicleIds, LATE_SEND_DAYS + 1, timeZone)).filter((a) => a.date.slice(0, 10) === day);
    const from = localHourToUtc(day, 0, timeZone);
    const to = localHourToUtc(shiftDay(day, 1), 0, timeZone);
    const [violations, alarms] = await Promise.all([
      this.violations.dailyCounts(tenantId, from, to, timeZone),
      countAlarms(connection, tenantId, from, to),
    ]);
    const events = new Map<string, DigestEvents>();
    const eventsOf = (vehicleId: string) => events.get(vehicleId) ?? events.set(vehicleId, { vehicleId, violations: {}, alarms: {} }).get(vehicleId)!;
    for (const v of violations) {
      if (!v.vehicleId || v.day !== day) continue;
      const own = eventsOf(v.vehicleId).violations;
      own[v.type] = (own[v.type] ?? 0) + v.count;
    }
    for (const a of alarms) {
      const own = eventsOf(a.vehicleId).alarms;
      own[a.type] = (own[a.type] ?? 0) + a.count;
    }
    return buildDigest(day, timeZone, trackers, activity, now, [...events.values()]);
  }

  private async publish(tenantId: string, digestId: string, digest: DeviceInsightsDigest): Promise<void> {
    await this.bus.publish(`tm.${tenantId}.device.insights.ready`, {
      id: digestId,
      type: "device.insights.ready",
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: tenantId,
      data: {
        digest_id: digestId,
        day: digest.day,
        issue_count: digest.issues.length,
        title: "Today's device insights",
        body: digestHeadline(digest),
        link: digestPath(digest.day),
      },
    }, { requireAck: true });
  }

  private async email(tenantId: string, digestId: string, digest: DeviceInsightsDigest): Promise<void> {
    const recipients = (await this.preferences.recipients(tenantId, DIGEST_ROLES))
      .filter((r) => r.email && r.preferences?.deviceInsights !== false);
    if (recipients.length === 0) return;
    const t = digest.totals;
    const results = await Promise.allSettled(recipients.map((r) => {
      const own = { ...digest, issues: digest.issues.filter((i) => wantsIssue(r.preferences, i.kind)) };
      return this.mailer.send({
        to: r.email!,
        kind: "device_insights_digest",
        subject: `${digestHeadline(own)} — FleetPro, ${digest.day}`,
        template: DEVICE_INSIGHTS_TEMPLATE,
        variables: {
          day: digest.day,
          headline: escapeHtml(digestHeadline(own)),
          issues: own.issues.map((i) => emailTableRow([escapeHtml(i.vehicleLabel), escapeHtml(issueTitle(i.kind)), escapeHtml(i.detail)])).join(""),
          trackers: `${t.online} of ${t.trackers} online`,
          vehicles: `${t.vehiclesMoved} moved, ${t.vehiclesParked} parked`,
          distance: `${t.distanceKm} km over ${t.trips} ${t.trips === 1 ? "trip" : "trips"}`,
          link: `${this.config.app.tenantAppUrl.replace(/\/+$/, "")}${digestPath(digest.day)}`,
        },
        dedupeKey: `device-insights:${digestId}:${r.email}`,
      });
    }));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) throw new Error(`${failed} of ${recipients.length} digest emails failed`);
  }
}

/** Offline and low-battery rows follow the recipient's own alert switches. */
export function wantsIssue(preferences: Record<string, boolean> | undefined, kind: DeviceIssueKind): boolean {
  if (kind === "offline") return preferences?.deviceOffline !== false;
  if (kind === "low_battery") return preferences?.deviceBattery !== false;
  return true;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const DEVICE_INSIGHTS_TEMPLATE = emailLayout({
  title: "Today's device insights",
  subtitle: "{{day}}",
  preheader: "{{headline}}",
  body: [
    emailParagraph("<strong>{{headline}}</strong>. These trackers need a look:"),
    emailTable(["Vehicle", "Issue", "Detail"], "{{issues}}"),
    emailTable(["Today", ""], [
      emailTableRow(["Trackers", "{{trackers}}"], true),
      emailTableRow(["Vehicles", "{{vehicles}}"], true),
      emailTableRow(["Distance", "{{distance}}"], true),
    ].join(""), true),
    emailButton("View the full summary", "{{link}}"),
  ].join("\n"),
  note: "You get this email only on days a tracker needs attention. Turn it off under Settings → Notifications → Device Insights.",
});
