import { Inject, Injectable, Optional } from '@nestjs/common';
import { TOKEN_SERVICE } from '@auth/session';
import { JOB_DEVICE_GUIDES, type JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog } from '@auth/installation/domain/ports/device-command-log.port';
import { AppConfigService } from '@shared/config';
import { commandSetupView, withInputs } from './installer-device-commands.use-cases';
import { TrackerPortsService } from '../services/tracker-ports.service';
import { ServerDetailsAlert } from '../services/server-details-alert.service';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import {
  INSTALLATION_ORDER_STATUSES,
  OPEN_JOB_STATUSES,
  type InstallationOrderStatus,
} from '@auth/installation/domain/installation-order';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLATION_JOB_READER,
  type ActivityMeasure,
  type InstallationJobReader,
  type JobFilters,
} from '@auth/installation/domain/installation-job.reader';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import {
  JOB_DEVICE_LOOKUP,
  type JobDeviceLookup,
} from '@auth/installation/domain/ports/job-device-lookup.port';
import { lagosDayBounds, lagosToday, nextCalendarDay } from '@shared/devices';
import { INSTALLATION_JOB_CONTEXT } from '@auth/installation/domain/installer-support';
import { SIM_REPOSITORY, type SimRepository } from '@auth/sims/domain/sim.repository';
import { SUPPORT_TICKET_REPOSITORY, type SupportTicketRepository } from '@auth/support/domain/support-ticket.repository';
import { currentInstaller, installerJob } from './support/current-installer';
import { installerOptions } from './support/job-execution.views';
import { pageOf } from './support/paging';
import { contactHeldBack, devicesForJobs, toDashboardJob, toFeedbackView, toInstallerJobItem, toJobDetail, type JobKnown } from './support/installation-job.views';
import { HISTORY_EXPORT_CAP, exportTimeZone, historyCsv } from './support/installation-history-export';
import {
  activitySeries,
  dashboardCounters,
  jobsPageCounters,
  lagosMonths,
  lagosMonthsBetween,
  toActivityView,
  type StatusCounts,
} from './support/installer-dashboard';
import { installerSupportOptions, toJobIssueView } from './support/installer-ticket.views';

export type JobScope = 'active' | 'history' | 'all';

export type ListJobsQuery = {
  scope?: JobScope;
  /** Any of these, within the scope. */
  statuses?: InstallationOrderStatus[];
  search?: string;
  completedFrom?: string;
  completedTo?: string;
  /** Booked Lagos days, inclusive. */
  scheduledFrom?: string;
  scheduledTo?: string;
  page?: number;
  limit?: number;
};

export type ExportHistoryQuery = Pick<ListJobsQuery, 'search' | 'completedFrom' | 'completedTo'> & {
  /** IANA zone the completion date and time are written in. */
  timezone?: string;
};

export type DashboardWindow = { from?: string; to?: string };
export type ActivityQuery = DashboardWindow & { page?: number; limit?: number };

const DASHBOARD_SECTION_LIMIT = 5;
const MAX_ACTIVITY_MONTHS = 24;
const OFFER_SUMMARY_CAP = 2000;
const RECENT_ACTIVITY_LIMIT = 10;
const ACTIVITY_MONTHS = 6;
const TODAY_STATUSES: InstallationOrderStatus[] = ['scheduled', 'en_route', 'in_progress', 'overdue', 'issue_reported'];

const SCOPES: Record<JobScope, readonly InstallationOrderStatus[]> = {
  active: OPEN_JOB_STATUSES,
  history: ['completed', 'cancelled'],
  all: INSTALLATION_ORDER_STATUSES,
};

function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function calendarDay(field: string, value: string): string {
  if (!isCalendarDay(value)) {
    throw new OnboardingValidationError(field, `${field} must be a date (YYYY-MM-DD)`);
  }
  return value;
}

function completionRange(query: ListJobsQuery): Pick<JobFilters, 'completedFrom' | 'completedBefore'> {
  return {
    completedFrom: query.completedFrom ? lagosDayBounds(calendarDay('completedFrom', query.completedFrom)).start : undefined,
    completedBefore: query.completedTo ? lagosDayBounds(calendarDay('completedTo', query.completedTo)).end : undefined,
  };
}

function scopedStatuses(scope: JobScope, statuses?: InstallationOrderStatus[]): InstallationOrderStatus[] {
  const inScope = SCOPES[scope];
  return statuses?.length ? inScope.filter((s) => statuses.includes(s)) : [...inScope];
}

function jobFilters(installerId: string, query: ListJobsQuery): JobFilters {
  const scope = query.scope ?? 'active';
  return {
    installerId,
    statuses: scopedStatuses(scope, query.statuses),
    scheduledFrom: query.scheduledFrom ? new Date(`${calendarDay('scheduledFrom', query.scheduledFrom)}T00:00:00Z`) : undefined,
    scheduledBefore: query.scheduledTo ? nextCalendarDay(new Date(`${calendarDay('scheduledTo', query.scheduledTo)}T00:00:00Z`)) : undefined,
    search: query.search,
    ...completionRange(query),
    sort: scope === 'history' ? 'completion' : 'scheduled',
  };
}

/** What an installer reads about their own jobs: the dashboard, the lists and one job. */
@Injectable()
export class InstallerJobsUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLATION_JOB_READER) private readonly jobs: InstallationJobReader,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Optional() @Inject(JOB_DEVICE_GUIDES) private readonly guides?: JobDeviceGuides,
    @Optional() @Inject(DEVICE_COMMAND_LOG) private readonly commandLog?: DeviceCommandLog,
    @Optional() @Inject(AppConfigService) private readonly config?: AppConfigService,
    @Optional() @Inject(TrackerPortsService) private readonly ports?: TrackerPortsService,
    @Optional() @Inject(ServerDetailsAlert) private readonly serverAlert?: ServerDetailsAlert,
  ) {}

  /**
   * Offers, today's and upcoming jobs, monthly activity and recent events, on Lagos days and months. With a window
   * (from/to, Lagos days) the counters cover jobs booked in it, completions and cancellations in it, and the
   * chart spans its months; without one they are all-time and the chart the last six months.
   */
  async dashboard(accessToken: string, window: DashboardWindow = {}, now: Date = new Date()) {
    const installer = await this.installer(accessToken);
    const from = window.from ? calendarDay('from', window.from) : undefined;
    const to = window.to ? calendarDay('to', window.to) : undefined;
    const today = lagosToday(now);
    const tomorrow = nextCalendarDay(today);
    const mine: JobFilters = { installerId: installer.id, sort: 'scheduled' };
    const [counts, offers, todaysJobs, upcomingJobs, activityOverTime, recent] = await Promise.all([
      from || to ? this.windowCounts(installer.id, from, to) : this.statusCounts(installer),
      this.section({ ...mine, statuses: ['assigned'] }),
      this.section({ ...mine, statuses: TODAY_STATUSES, scheduledFrom: today, scheduledBefore: tomorrow }),
      this.section({ ...mine, statuses: ['scheduled'], scheduledFrom: tomorrow }),
      this.activityOverTime(installer.id, now, from, to),
      this.jobs.recentEvents(installer.id, RECENT_ACTIVITY_LIMIT),
    ]);

    return {
      counters: dashboardCounters(counts),
      offers,
      todaysJobs,
      upcomingJobs,
      activityOverTime,
      recentActivity: recent.map(toActivityView),
    };
  }

  async list(accessToken: string, query: ListJobsQuery) {
    const installer = await this.installer(accessToken);
    const { page, limit } = pageOf(query);
    const offersOnly = query.statuses?.length === 1 && query.statuses[0] === 'assigned';
    const [counts, found, offerSummary] = await Promise.all([
      this.statusCounts(installer),
      this.jobs.list(jobFilters(installer.id, query), { page, limit }),
      offersOnly ? this.offerSummary(installer.id, query.search) : Promise.resolve(undefined),
    ]);

    return {
      counters: jobsPageCounters(counts), items: await this.listItems(found.items), page, limit, total: found.total,
      ...(offerSummary ? { offerSummary } : {}),
    };
  }

  /** The installer's job events in a window of Lagos days, newest first, a page at a time. */
  async activity(accessToken: string, query: ActivityQuery) {
    const installer = await this.installer(accessToken);
    const { page, limit } = pageOf(query);
    const range = {
      from: query.from ? lagosDayBounds(calendarDay('from', query.from)).start : undefined,
      before: query.to ? lagosDayBounds(calendarDay('to', query.to)).end : undefined,
    };
    const found = await this.jobs.events(installer.id, range, { page, limit });
    return { items: found.items.map(toActivityView), page, limit, total: found.total };
  }

  /** Every pending offer, not one page: how many, their vehicles and devices, and distinct city and state pairs. */
  private async offerSummary(installerId: string, search?: string) {
    const found = await this.jobs.list({ installerId, statuses: ['assigned'], search, sort: 'scheduled' }, { page: 1, limit: OFFER_SUMMARY_CAP });
    return {
      offers: found.total,
      vehicles: found.items.reduce((n, row) => n + row.vehicleCount, 0),
      devices: found.items.reduce((n, row) => n + row.deviceCount, 0),
      locations: new Set(found.items.map((row) => `${row.order.city}|${row.order.state}`.toLowerCase())).size,
    };
  }

  /** Installation History as CSV, newest completion first, at most HISTORY_EXPORT_CAP rows. */
  async exportHistory(accessToken: string, query: ExportHistoryQuery): Promise<string> {
    const installer = await this.installer(accessToken);
    const timeZone = exportTimeZone(query.timezone);
    const filters = jobFilters(installer.id, { ...query, scope: 'history', statuses: ['completed'] });
    const found = await this.jobs.list(filters, { page: 1, limit: HISTORY_EXPORT_CAP });
    return historyCsv(found.items, timeZone);
  }

  async detail(accessToken: string, jobId: string, known: JobKnown = {}) {
    const { installer, order } = await installerJob(
      { tokens: this.tokens, installers: this.installers, orders: this.orders },
      accessToken,
      jobId,
    );
    const [application, assignments, vehicles, ticks, evidence, issues, feedback, row] = await Promise.all([
      (order.applicationId ? this.applications.findById(order.applicationId) : Promise.resolve(null)),
      known.assignments ?? this.orders.findAssignments(order.id),
      (order.applicationId ? this.applications.findVehiclesByApplicationId(order.applicationId) : Promise.resolve(order.stockInstallation?.vehicles ?? [])),
      this.orders.findTicks(order.id),
      this.orders.findEvidence(order.id),
      this.tickets.findByRelatedOrders([order.id], INSTALLATION_JOB_CONTEXT),
      this.orders.findFeedback(order.id),
      this.jobs.list({ orderId: order.id }, { page: 1, limit: 1 }).then((found) => found.items[0] ?? null),
    ]);
    const deviceIds = assignments.flatMap((a) => (a.fleetDeviceId ? [a.fleetDeviceId] : []));
    const [devices, sims] = await Promise.all([
      known.devices ?? devicesForJobs(this.devices, deviceIds.map((deviceId) => ({ tenantId: order.tenantId, deviceId }))),
      this.sims.findByDeviceIds(deviceIds),
    ]);

    const detail = toJobDetail({
      order,
      row,
      application,
      assignments,
      vehicles,
      devices,
      sims: sims.filter((sim) => sim.tenantId === order.tenantId),
      installer,
      ticks,
      evidence,
    });
    const models = assignments.map((a) => {
      const device = a.fleetDeviceId ? devices?.get(a.fleetDeviceId) : undefined;
      return { manufacturer: device?.manufacturer ?? a.expectedManufacturer ?? '', model: device?.model ?? a.expectedModel ?? '' };
    });
    const serverAddress = this.config?.fleet.telemetryIngestHost ?? '';
    const loadGuides = this.guides?.forModels(row?.partner?.id ?? installer.partnerId ?? null, models) ?? Promise.resolve([]);
    const log = this.commandLog;
    const proxy = (await this.ports?.proxyPorts()) ?? null;
    const directPort = this.config?.trackerProxy.directPort ?? null;
    const [guides, commandSetup] = await Promise.all([
      loadGuides,
      log ? loadGuides.then((found) => commandSetupView(log, order, assignments, devices, found, serverAddress, proxy, directPort)) : null,
    ]);
    const deviceGuides = withInputs(guides, serverAddress, proxy, directPort);
    if (commandSetup?.units.some((u) => u.steps.some((step) => step.blocked)) && !serverAddress) {
      void this.serverAlert?.raise(order).catch(() => undefined);
    }
    const customer = contactHeldBack(order) ? { ...detail.customer, phone: null, email: null } : detail.customer;
    return { ...detail, customer, issues: issues.map(toJobIssueView), feedback: toFeedbackView(feedback), deviceGuides, commandSetup };
  }

  async options(accessToken: string) {
    await this.installer(accessToken);
    return { ...installerOptions(), ...installerSupportOptions() };
  }

  private installer(accessToken: string): Promise<StoredInstaller> {
    return currentInstaller({ tokens: this.tokens, installers: this.installers }, accessToken, true);
  }

  private async section(filters: JobFilters) {
    const found = await this.jobs.list(filters, { page: 1, limit: DASHBOARD_SECTION_LIMIT });
    return { items: found.items.map(toDashboardJob), total: found.total };
  }

  private async activityOverTime(installerId: string, now: Date, from?: string, to?: string) {
    const { months, range } = from || to
      ? lagosMonthsBetween(from ?? '2000-01-01', to ?? lagosToday(now).toISOString().slice(0, 10), from ? MAX_ACTIVITY_MONTHS : ACTIVITY_MONTHS)
      : lagosMonths(now, ACTIVITY_MONTHS);
    const count = (measure: ActivityMeasure) => this.jobs.monthlyActivity(installerId, measure, range);
    const [completed, inProgress, scheduled] = await Promise.all([count('completed'), count('inProgress'), count('scheduled')]);
    return activitySeries(months, { completed, inProgress, scheduled });
  }

  /** Open and booked jobs by booked day in the window; completed and cancelled ones by when they closed. */
  private async windowCounts(installerId: string, from?: string, to?: string): Promise<StatusCounts> {
    const booked: JobFilters = {
      installerId,
      scheduledFrom: from ? new Date(`${from}T00:00:00Z`) : undefined,
      scheduledBefore: to ? nextCalendarDay(new Date(`${to}T00:00:00Z`)) : undefined,
    };
    const closed: JobFilters = {
      installerId,
      completedFrom: from ? lagosDayBounds(from).start : undefined,
      completedBefore: to ? lagosDayBounds(to).end : undefined,
    };
    const [byBookedDay, byClosedDay] = await Promise.all([this.jobs.countByStatus(booked), this.jobs.countByStatus(closed)]);
    return { ...byBookedDay, completed: byClosedDay.completed, cancelled: byClosedDay.cancelled };
  }

  private async statusCounts(installer: StoredInstaller): Promise<StatusCounts> {
    const counts = Object.fromEntries(INSTALLATION_ORDER_STATUSES.map((s) => [s, 0])) as StatusCounts;
    for (const row of await this.orders.countByInstaller([installer.id])) {
      if (row.status in counts) counts[row.status] += row.count;
    }
    return counts;
  }

  private async listItems(rows: Awaited<ReturnType<InstallationJobReader['list']>>['items']) {
    const devices = await devicesForJobs(
      this.devices,
      rows.map((row) => ({ tenantId: row.order.tenantId, deviceId: row.firstFleetDeviceId })),
    );
    return rows.map((row) => toInstallerJobItem(row, devices));
  }
}
