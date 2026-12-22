import { createHash } from "node:crypto";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { runIfLockFree } from "@shared/db";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { errorMessage } from "@shared/errors";
import { sweepSafely } from "@shared/observability";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { localClock, localHourToUtc, shiftDay } from "./device-insights.domain";
import { NotificationPreferencesReader, type NotificationRecipient } from "./notification-preferences.reader";
import { drivingInsight, periodWindow, weeklyDrivingView, type ReportPeriod, type WeeklyDrivingFigures } from "./weekly-driving-report.domain";
import { insightsPath, REPORT_TIME_ZONE, WeeklyDrivingReportService } from "./weekly-driving-report.service";

export const DRIVING_REPORT_LOCK_ID = 8_246_113_070_207;
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** Reports go out at the end of the day they cover, like the device digest. */
export const DRIVING_REPORT_SEND_HOUR = 20;
const TENANTS_PER_SWEEP = 200;
const MAX_ATTEMPTS = 5;
/** People who see the whole account, like the device digest. */
const REPORT_ROLES = ["OWNER_OPERATOR", "ENTERPRISE_ADMIN", "OPERATIONS_MANAGER"];

export type DrivingInsightsFrequency = "off" | "daily" | "weekly" | "monthly";
const FREQUENCY_OF: Record<ReportPeriod, DrivingInsightsFrequency> = { day: "daily", week: "weekly", month: "monthly" };

/** A user's frequency, weekly when auth has none stored. */
export function frequencyOf(recipient: Pick<NotificationRecipient, "drivingInsightsFrequency">): DrivingInsightsFrequency {
  const f = recipient.drivingInsightsFrequency;
  return f === "off" || f === "daily" || f === "monthly" ? f : "weekly";
}

/** Daily every day; weekly on Sundays, closing Monday to Sunday; monthly on the month's last day. */
export function periodsDueOn(day: string): ReportPeriod[] {
  const due: ReportPeriod[] = ["day"];
  if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) due.push("week");
  if (shiftDay(day, 1).endsWith("-01")) due.push("month");
  return due;
}

/** The local days whose 20:00 send has come, today and yesterday so a missed evening still goes out. */
export function dueDays(now: Date, timeZone: string): string[] {
  const today = localClock(now, timeZone).day;
  return [shiftDay(today, -1), today].filter((day) => now >= localHourToUtc(day, DRIVING_REPORT_SEND_HOUR, timeZone));
}

export function reportId(userId: string, period: ReportPeriod, from: string): string {
  return createHash("sha256").update(`${userId}|${period}|${from}`).digest("hex").slice(0, 32);
}

/** The in-app title and line for a report. */
export function reportNotice(figures: WeeklyDrivingFigures): { title: string; body: string } {
  const view = weeklyDrivingView(figures);
  const adjective = view.adjective.charAt(0).toUpperCase() + view.adjective.slice(1);
  return { title: `${adjective} driving report, ${view.range}`, body: drivingInsight(figures) };
}

/**
 * Sends each user's driving insights report as often as they chose (off, daily, weekly or monthly):
 * an email and an in-app notification, with a push event for the mobile app.
 */
@Injectable()
export class DrivingReportScheduleService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DrivingReportScheduleService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(NotificationPreferencesReader) private readonly preferences: Pick<NotificationPreferencesReader, "recipients">,
    @Inject(WeeklyDrivingReportService) private readonly report: WeeklyDrivingReportService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== "mikro-orm") return;
    this.timer = setInterval(() => sweepSafely(this.logger, "driving_report", () => this.run()), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    const orm = await getFleetOrm(this.config.db);
    const result = await runIfLockFree(orm, DRIVING_REPORT_LOCK_ID, () => this.sweep(now));
    return result.acquired ? result.value : 0;
  }

  private async connection() {
    return (await getFleetOrm(this.config.db)).em.fork().getConnection();
  }

  private async sweep(now: Date): Promise<number> {
    let sent = 0;
    for (const day of dueDays(now, REPORT_TIME_ZONE)) {
      const at = localHourToUtc(day, DRIVING_REPORT_SEND_HOUR, REPORT_TIME_ZONE);
      for (const period of periodsDueOn(day)) sent += await this.runPeriod(period, at);
    }
    return sent;
  }

  private async runPeriod(period: ReportPeriod, at: Date): Promise<number> {
    const connection = await this.connection();
    const { from } = periodWindow(period, at, REPORT_TIME_ZONE);
    const tenants = await connection.execute<Array<{ tenant_id: string }>>(
      `select distinct v.tenant_id from fleet_vehicles v
       where not exists (select 1 from fleet_driving_report_runs r
         where r.tenant_id = v.tenant_id and r.period = ? and r.period_from = ? and (r.status = 'done' or r.attempts >= ?))
       limit ${TENANTS_PER_SWEEP}`,
      [period, from, MAX_ATTEMPTS],
    );
    let sent = 0;
    for (const { tenant_id: tenantId } of tenants) {
      try {
        sent += await this.deliver(tenantId, period, at);
        await connection.execute(
          `insert into fleet_driving_report_runs (tenant_id, period, period_from, status, attempts, done_at) values (?, ?, ?, 'done', 1, now())
           on conflict (tenant_id, period, period_from) do update set status = 'done', attempts = fleet_driving_report_runs.attempts + 1, last_error = null, done_at = now()`,
          [tenantId, period, from],
        );
      } catch (error) {
        this.logger.warn(`driving_report_failed:${tenantId}:${period}:${from}:${errorMessage(error)}`);
        await connection.execute(
          `insert into fleet_driving_report_runs (tenant_id, period, period_from, attempts, last_error) values (?, ?, ?, 1, ?)
           on conflict (tenant_id, period, period_from) do update set attempts = fleet_driving_report_runs.attempts + 1, last_error = excluded.last_error`,
          [tenantId, period, from, errorMessage(error).slice(0, 500)],
        );
      }
    }
    return sent;
  }

  /** The signed-in user's in-app driving reports, newest first, with how many are unread. */
  async inbox(tenantId: string, userId: string, limit: number, role?: string) {
    const connection = await this.connection();
    const [rows, [{ unread }]] = await Promise.all([
      connection.execute<Array<{ id: string; period: ReportPeriod; figures: WeeklyDrivingFigures | string; created_at: Date; read_at: Date | null }>>(
        `select id, period, figures, created_at, read_at from fleet_driving_reports
         where tenant_id = ? and user_id = ? order by created_at desc limit ?`,
        [tenantId, userId, limit],
      ),
      connection.execute<Array<{ unread: number | string }>>(
        `select count(*)::int as unread from fleet_driving_reports where tenant_id = ? and user_id = ? and read_at is null`,
        [tenantId, userId],
      ),
    ]);
    return {
      unread: Number(unread),
      items: rows.map((row) => {
        const figures = typeof row.figures === "string" ? (JSON.parse(row.figures) as WeeklyDrivingFigures) : row.figures;
        return {
          id: row.id,
          period: row.period,
          from: figures.from,
          to: shiftDay(figures.to, -1),
          ...reportNotice(figures),
          link: insightsPath(role, row.period),
          createdAt: new Date(row.created_at).toISOString(),
          readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
          figures,
          view: weeklyDrivingView(figures),
        };
      }),
    };
  }

  /** Marks one of the user's reports read; false when it is not theirs. */
  async markRead(tenantId: string, userId: string, id: string): Promise<boolean> {
    const connection = await this.connection();
    const rows = await connection.execute<Array<{ id: string }>>(
      `update fleet_driving_reports set read_at = coalesce(read_at, now()) where tenant_id = ? and user_id = ? and id = ? returning id`,
      [tenantId, userId, id],
    );
    return rows.length > 0;
  }

  /** One tenant's reports for a period to everyone who chose that frequency; the stored row and email key stop a resend. */
  async deliver(tenantId: string, period: ReportPeriod, at: Date): Promise<number> {
    const recipients = (await this.preferences.recipients(tenantId, REPORT_ROLES))
      .filter((r) => r.id && frequencyOf(r) === FREQUENCY_OF[period]);
    if (recipients.length === 0) return 0;
    const figures = await this.report.figures(tenantId, null, at, period);
    if (!figures.drivingKnown) throw new Error("driving could not be read");
    if (!figures.trips && !figures.previousDrove) return 0;
    const connection = await this.connection();
    const notice = reportNotice(figures);
    let sent = 0;
    for (const recipient of recipients) {
      const id = reportId(recipient.id!, period, figures.from);
      await connection.execute(
        `insert into fleet_driving_reports (id, tenant_id, user_id, period, period_from, period_to, figures, created_at)
         values (?, ?, ?, ?, ?, ?, ?::jsonb, now()) on conflict (user_id, period, period_from) do nothing`,
        [id, tenantId, recipient.id, period, figures.from, shiftDay(figures.to, -1), JSON.stringify(figures)],
      );
      if (recipient.email) await this.report.send(recipient.email, figures, `driving-report:${id}`, recipient.role);
      await this.bus.publish(`tm.${tenantId}.driving.insights.ready`, {
        id,
        type: "driving.insights.ready",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: tenantId,
        data: {
          report_id: id,
          user_id: recipient.id,
          period,
          from: figures.from,
          to: shiftDay(figures.to, -1),
          title: notice.title,
          body: notice.body,
          link: insightsPath(recipient.role, period),
        },
      }, { requireAck: true });
      sent++;
    }
    this.logger.log(`driving_report:${JSON.stringify({ tenantId, period, from: figures.from, sent })}`);
    return sent;
  }
}
