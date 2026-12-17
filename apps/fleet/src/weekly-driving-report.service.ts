import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { MailerService } from "@shared/mailer";
import { InsightsHistoryUseCase } from "./contexts/fleet/reports/application/insights-history.use-case";
import {
  weekWindow,
  weeklyDrivingView,
  weeklyFigures,
  WEEKLY_DRIVING_REPORT_TEMPLATE,
  type WeeklyDrivingFigures,
} from "./weekly-driving-report.domain";

/** Insights history cuts days on Lagos time, so the week does too. */
const REPORT_TIME_ZONE = "Africa/Lagos";
/** This week and the one before it, with a day to spare for the zone offset. */
const HISTORY_DAYS = 15;

@Injectable()
export class WeeklyDrivingReportService {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(InsightsHistoryUseCase) private readonly insights: InsightsHistoryUseCase,
  ) {}

  async figures(tenantId: string, ownedVehicleIds: ReadonlySet<string> | null, now = new Date()): Promise<WeeklyDrivingFigures> {
    const { subjects, drivingIncomplete } = await this.insights.vehicleHistories(tenantId, HISTORY_DAYS, ownedVehicleIds);
    const histories = subjects.flatMap((s) => (s.history ? [s.history] : []));
    return weeklyFigures(histories, weekWindow(now, REPORT_TIME_ZONE), !drivingIncomplete);
  }

  variables(figures: WeeklyDrivingFigures): Record<string, string> {
    return {
      ...weeklyDrivingView(figures),
      link: `${this.config.app.tenantAppUrl.replace(/\/+$/, "")}/fleet/insights?insightPeriod=week`,
    };
  }

  async send(to: string, figures: WeeklyDrivingFigures): Promise<void> {
    const variables = this.variables(figures);
    await this.mailer.send({
      to,
      kind: "weekly_driving_report",
      subject: `Your weekly driving report, ${variables.range}`,
      template: WEEKLY_DRIVING_REPORT_TEMPLATE,
      variables,
    });
  }
}
