import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { MailerService } from "@shared/mailer";
import { InsightsHistoryUseCase } from "./contexts/fleet/reports/application/insights-history.use-case";
import {
  periodWindow,
  weeklyDrivingView,
  weeklyFigures,
  WEEKLY_DRIVING_REPORT_TEMPLATE,
  type ReportPeriod,
  type WeeklyDrivingFigures,
} from "./weekly-driving-report.domain";

/** Insights history cuts days on Lagos time, so the report periods do too. */
export const REPORT_TIME_ZONE = "Africa/Lagos";
/** This period and the one before it, with a day to spare for the zone offset. */
const HISTORY_DAYS: Record<ReportPeriod, number> = { day: 4, week: 15, month: 64 };

/** Owner operators read their driving on Driver Insights; everyone else on Vehicle Insights. */
export function insightsPath(role: string | undefined, period: ReportPeriod = "week"): string {
  return `${role === "OWNER_OPERATOR" ? "/driver-insights" : "/fleet/insights"}?insightPeriod=${period}`;
}

@Injectable()
export class WeeklyDrivingReportService {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(InsightsHistoryUseCase) private readonly insights: InsightsHistoryUseCase,
  ) {}

  async figures(
    tenantId: string,
    ownedVehicleIds: ReadonlySet<string> | null,
    now = new Date(),
    period: ReportPeriod = "week",
  ): Promise<WeeklyDrivingFigures> {
    const { subjects, drivingIncomplete } = await this.insights.vehicleHistories(tenantId, HISTORY_DAYS[period], ownedVehicleIds);
    const histories = subjects.flatMap((s) => (s.history ? [s.history] : []));
    return weeklyFigures(histories, periodWindow(period, now, REPORT_TIME_ZONE), !drivingIncomplete, period);
  }

  link(figures: WeeklyDrivingFigures, role?: string): string {
    return `${this.config.app.tenantAppUrl.replace(/\/+$/, "")}${insightsPath(role, figures.period)}`;
  }

  variables(figures: WeeklyDrivingFigures, role?: string): Record<string, string> {
    return { ...weeklyDrivingView(figures), link: this.link(figures, role) };
  }

  subject(figures: WeeklyDrivingFigures): string {
    const view = weeklyDrivingView(figures);
    return `Your ${view.adjective} driving report, ${view.range}`;
  }

  async send(to: string, figures: WeeklyDrivingFigures, dedupeKey?: string, role?: string): Promise<void> {
    await this.mailer.send({
      to,
      kind: "weekly_driving_report",
      subject: this.subject(figures),
      template: WEEKLY_DRIVING_REPORT_TEMPLATE,
      variables: this.variables(figures, role),
      ...(dedupeKey ? { dedupeKey } : {}),
    });
  }
}
