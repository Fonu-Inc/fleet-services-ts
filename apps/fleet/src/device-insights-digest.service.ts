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
  type DeviceInsightsDigest,
  type DigestTracker,
} from "./device-insights.domain";
import { NotificationPreferencesReader } from "./notification-preferences.reader";

export const DEVICE_INSIGHTS_LOCK_ID = 8_246_113_070_131;
const CHECK_INTERVAL_MS = 15 * 60 * 1000;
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

/**
 * Once a day, at 20:00 in the tenant's time zone, a summary of its trackers and vehicles.
 *
 * One row per tenant and day is the claim: whichever replica inserts it builds
 * the digest, and the push and email are stamped on the row so a retry within
 * the day resends neither.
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
    @Inject(TraccarCommandGateway) private readonly traccar: TraccarCommandGateway,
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
    const tenants = await (await this.connection()).execute<Array<{ tenant_id: string }>>(
      `select distinct tenant_id from fleet_devices
       where vehicle_id is not null and lifecycle_status not in ('suspended', 'decommissioned')`,
    );
    let delivered = 0;
    for (const { tenant_id: tenantId } of tenants) {
      try {
        if (await this.forTenant(tenantId, now)) delivered++;
      } catch (error) {
        this.logger.warn(`device_insights_digest_failed:${tenantId}:${errorMessage(error)}`);
      }
    }
    return delivered;
  }

  private async forTenant(tenantId: string, now: Date): Promise<boolean> {
    const settings = await this.context.read(tenantId, []);
    if (!settings) return false;
    const timeZone = digestTimeZone(settings.timezone);
    const { day, hour } = localClock(now, timeZone);
    if (hour < DIGEST_SEND_HOUR) return false;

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
    const rows = await (await this.connection()).execute<DeviceRow[]>(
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
      };
    });
    const reporting = trackers.filter((t) => t.heartbeat !== "never_reported");
    for (let i = 0; i < reporting.length; i += POWER_LOOKUPS_IN_PARALLEL) {
      await Promise.all(reporting.slice(i, i + POWER_LOOKUPS_IN_PARALLEL).map(async (t) => {
        t.externalPower = await this.traccar.externalPower(t.imei).catch(() => null);
      }));
    }

    const vehicleIds = [...new Set(trackers.map((t) => t.vehicleId))];
    const activity = (await this.driving.read(tenantId, vehicleIds, 1, timeZone)).filter((a) => a.date.slice(0, 10) === day);
    return buildDigest(day, timeZone, trackers, activity, now);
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
      },
    });
  }

  private async email(tenantId: string, digestId: string, digest: DeviceInsightsDigest): Promise<void> {
    const recipients = (await this.preferences.recipients(tenantId, DIGEST_ROLES))
      .filter((r) => r.email && r.preferences?.deviceInsights !== false);
    if (recipients.length === 0) return;
    const t = digest.totals;
    const variables = {
      day: digest.day,
      headline: escapeHtml(digestHeadline(digest)),
      issues: digest.issues.map((i) => emailTableRow([escapeHtml(i.vehicleLabel), escapeHtml(issueTitle(i.kind)), escapeHtml(i.detail)])).join(""),
      trackers: `${t.online} of ${t.trackers} online`,
      vehicles: `${t.vehiclesMoved} moved, ${t.vehiclesParked} parked`,
      distance: `${t.distanceKm} km over ${t.trips} ${t.trips === 1 ? "trip" : "trips"}`,
      link: `${this.config.app.tenantAppUrl.replace(/\/+$/, "")}/devices`,
    };
    const results = await Promise.allSettled(recipients.map((r) => this.mailer.send({
      to: r.email!,
      kind: "device_insights_digest",
      subject: `${digestHeadline(digest)} — FleetPro, ${digest.day}`,
      template: DEVICE_INSIGHTS_TEMPLATE,
      variables,
      dedupeKey: `device-insights:${digestId}:${r.email}`,
    })));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) throw new Error(`${failed} of ${recipients.length} digest emails failed`);
  }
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
    emailButton("View devices", "{{link}}"),
  ].join("\n"),
  note: "You get this email only on days a tracker needs attention. Turn it off under Settings → Notifications → Device Insights.",
});
