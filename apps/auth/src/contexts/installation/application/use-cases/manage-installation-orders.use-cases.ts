import { JOB_HISTORY, type JobHistory, type StoredJobHistoryEntry } from '@auth/installation/domain/ports/job-history.port';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  INSTALLATION_ORDER_STATUSES,
  TERMINAL_JOB_STATUSES,
  type InstallationOrderStatus,
} from '@auth/installation/domain/installation-order';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredDeviceAssignment,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLATION_JOB_READER,
  type InstallationJobReader,
  type JobFilters,
  type JobRow,
  type JobSort,
} from '@auth/installation/domain/installation-job.reader';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import {
  DeviceAlreadyBoundError,
  FleetDeviceRefusedError,
  FleetUnavailableError,
  InstallationJobClosedError,
  InstallationJobNotFoundError,
} from '@auth/installation/domain/installation-job.errors';
import {
  JOB_DEVICE_LOOKUP,
  type JobDevice,
  type JobDeviceLookup,
} from '@auth/installation/domain/ports/job-device-lookup.port';
import { INSTALLATION_JOB_CONTEXT } from '@auth/installation/domain/installer-support';
import { matchesOrderedModel, pairUnitsWithDevices } from '@auth/installation/domain/unit-device-pairing';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { SIM_REPOSITORY, type SimRepository } from '@auth/sims/domain/sim.repository';
import { AccessResolver } from '../../../../access-resolver';
import {
  SUPPORT_TICKET_REPOSITORY,
  ticketDisplayId,
  type StoredSupportTicket,
  type SupportTicketRepository,
} from '@auth/support/domain/support-ticket.repository';
import { ActivityLogService } from '../../../../activity-log.service';
import { lagosDayBounds, lagosToday, nextCalendarDay } from '@shared/devices';
import { DEFAULT_MAX_ACTIVE_JOBS } from '@auth/installation/domain/installer';
import { waitlistAttention, type WaitlistAttentionReason } from '@auth/installation/domain/assign-installer';
import { INSTALLER_POOL, forPartner, type InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import { rejectersByOrder } from '../services/installer-assignment.service';
import { tallyJobs } from './support/installer-admin.support';
import { pageOf } from './support/paging';
import { calendarDay } from './installer-jobs.use-cases';
import { devicesForJobs, jobPosition, toFeedbackView, toJobDetail, toJobListItem } from './support/installation-job.views';
import { requireStaff, type Staff } from './support/platform-staff';

export type ListInstallationOrdersQuery = {
  /** Any of these; all when absent. */
  statuses?: InstallationOrderStatus[];
  installerId?: string;
  search?: string;
  tenantType?: string;
  assigned?: boolean;
  /** Inclusive YYYY-MM-DD bounds: scheduled is the booked calendar date, the rest Lagos days. */
  scheduledFrom?: string;
  scheduledTo?: string;
  startedFrom?: string;
  startedTo?: string;
  completedFrom?: string;
  completedTo?: string;
  createdFrom?: string;
  createdTo?: string;
  /** Unassigned jobs nobody can take now (true) or that someone can (false). */
  requiresAttention?: boolean;
  sort?: JobSort;
  page?: number;
  limit?: number;
};

/** Unassigned jobs are read whole to count the waitlist; far above any real backlog. */
const WAITLIST_SCAN_LIMIT = 5000;
const WAITLIST_DUE_DAYS = 7;
const DAY_MS = 86_400_000;

type Attention = Map<string, WaitlistAttentionReason | null>;

const storedDay = (field: string, value: string) => new Date(`${calendarDay(field, value)}T00:00:00Z`);
const lagosFrom = (field: string, value?: string) => (value ? lagosDayBounds(calendarDay(field, value)).start : undefined);
const lagosBefore = (field: string, value?: string) => (value ? lagosDayBounds(calendarDay(field, value)).end : undefined);

function adminJobFilters(query: ListInstallationOrdersQuery): JobFilters {
  return {
    installerId: query.installerId,
    search: query.search,
    tenantType: query.tenantType,
    assigned: query.assigned,
    scheduledFrom: query.scheduledFrom ? storedDay('scheduledFrom', query.scheduledFrom) : undefined,
    scheduledBefore: query.scheduledTo ? nextCalendarDay(storedDay('scheduledTo', query.scheduledTo)) : undefined,
    startedFrom: lagosFrom('startedFrom', query.startedFrom),
    startedBefore: lagosBefore('startedTo', query.startedTo),
    completedFrom: lagosFrom('completedFrom', query.completedFrom),
    completedBefore: lagosBefore('completedTo', query.completedTo),
    completedOnly: true,
    createdFrom: lagosFrom('createdFrom', query.createdFrom),
    createdBefore: lagosBefore('createdTo', query.createdTo),
    sort: query.sort ?? 'newest',
  };
}

function installerSummary(installer: StoredInstaller | undefined) {
  return installer ? { id: installer.id, code: installer.code, fullName: installer.fullName } : null;
}

function issueSummary(ticket: StoredSupportTicket | undefined) {
  return ticket ? { id: ticket.id, displayId: ticketDisplayId(ticket.ticketNumber) } : null;
}

/** Platform admin's view of every installation job, and binding a fleet device to each unit. */
@Injectable()
export class ManageInstallationOrdersUseCases {
  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLATION_JOB_READER) private readonly jobs: InstallationJobReader,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Optional() @Inject(INSTALLER_POOL) private readonly pool?: InstallerPool,
    @Optional() @Inject(AppConfigService) private readonly config?: AppConfigService,
    @Optional() @Inject(JOB_HISTORY) private readonly history?: JobHistory,
  ) {}

  async list(accessToken: string, query: ListInstallationOrdersQuery) {
    await this.staff(accessToken, 'admin.installations.read');
    return this.listWhere(query);
  }

  /** A device partner's read-only view: jobs routed to it or held by its installers. */
  listForPartner(partnerId: string, query: ListInstallationOrdersQuery) {
    return this.listWhere(query, partnerId);
  }

  detailForPartner(partnerId: string, orderId: string) {
    return this.detailOf(orderId, partnerId);
  }

  private async listWhere(query: ListInstallationOrdersQuery, partnerId?: string) {
    const { page, limit } = pageOf(query);
    const filters: JobFilters = { ...adminJobFilters(query), ...(partnerId ? { partnerId } : {}) };
    const waitlistView = query.requiresAttention !== undefined
      || (query.statuses?.length === 1 && query.statuses[0] === 'unassigned');
    const waitlist = waitlistView ? await this.waitlist(filters) : null;
    const statuses = query.requiresAttention !== undefined ? ['unassigned' as const] : query.statuses;
    if (waitlist && query.requiresAttention !== undefined) {
      filters.orderIds = [...waitlist.attention].filter(([, reason]) => (reason !== null) === query.requiresAttention).map(([id]) => id);
    }
    // Tab badges: the same filters with the status left out.
    const [found, countsByStatus] = await Promise.all([
      this.jobs.list({ ...filters, statuses: statuses?.length ? statuses : undefined }, { page, limit }),
      this.jobs.countByStatus(filters),
    ]);
    const attention = waitlist?.attention ?? this.attentionOf(found.items.filter((row) => row.order.status === 'unassigned'));
    return {
      items: await this.items(found.items, attention),
      page,
      limit,
      total: found.total,
      countsByStatus,
      waitlist: waitlist?.counts ?? null,
    };
  }

  /** Every unassigned job under the filters, with why each is stuck and the waitlist tiles. */
  private async waitlist(filters: JobFilters) {
    const { items } = await this.jobs.list(
      { ...filters, orderIds: undefined, statuses: ['unassigned'] },
      { page: 1, limit: WAITLIST_SCAN_LIMIT },
    );
    const attention = await this.attentionOf(items);
    const today = lagosToday(new Date()).getTime();
    const dueBy = today + WAITLIST_DUE_DAYS * DAY_MS;
    const booked = items.map((row) => row.order.scheduledDate.getTime());
    return {
      attention,
      counts: {
        total: items.length,
        requiresAttention: [...attention.values()].filter((reason) => reason !== null).length,
        overdue: booked.filter((at) => at < today).length,
        dueWithin7Days: booked.filter((at) => at >= today && at <= dueBy).length,
      },
    };
  }

  /** Judged with the auto-assigner's own rules: routed pool, area, capacity, rejections. */
  private async attentionOf(rows: JobRow[]): Promise<Attention> {
    if (rows.length === 0) return new Map();
    const active = await this.installers.findActive();
    const eligible = this.pool ? await this.pool.eligible(active) : active;
    const [tallies, rejections] = await Promise.all([
      this.orders.countByInstaller(eligible.map((installer) => installer.id)).then(tallyJobs),
      this.orders.findOfferRejections(rows.map((row) => row.order.id)),
    ]);
    const load = new Map([...tallies].map(([id, tally]) => [id, tally.active]));
    const rejected = rejectersByOrder(rejections);
    const maxActiveJobs = this.config?.fleet.installerMaxScheduledJobs ?? DEFAULT_MAX_ACTIVE_JOBS;
    return new Map(rows.map((row) => [
      row.order.id,
      waitlistAttention(
        forPartner(eligible, row.partner?.id ?? null),
        row.order,
        load,
        rejected.get(row.order.id),
        maxActiveJobs,
      ),
    ]));
  }

  /** One job with its units, checklist and evidence, plus every installer who rejected the offer. */
  async detail(accessToken: string, orderId: string) {
    await this.staff(accessToken, 'admin.installations.read');
    return this.detailOf(orderId);
  }

  private async detailOf(orderId: string, partnerId?: string) {
    const [row] = (await this.jobs.list({ orderId, ...(partnerId ? { partnerId } : {}) }, { page: 1, limit: 1 })).items;
    if (!row) throw new InstallationJobNotFoundError();
    const order = row.order;

    const [application, account, assignments, vehicles, ticks, evidence, rejections, feedback, history, issues, pickable] = await Promise.all([
      (order.applicationId ? this.applications.findById(order.applicationId) : Promise.resolve(null)),
      this.applications.findLatestByTenantId(order.tenantId),
      this.orders.findAssignments(order.id),
      (order.applicationId ? this.applications.findVehiclesByApplicationId(order.applicationId) : Promise.resolve(order.stockInstallation?.vehicles ?? [])),
      this.orders.findTicks(order.id),
      this.orders.findEvidence(order.id),
      this.orders.findOfferRejections([order.id]),
      this.orders.findFeedback(order.id),
      this.historyOf(order.id, partnerId),
      this.latestIssues([order]),
      this.pickable([order]),
    ]);
    const problem = issues.get(order.id);
    const deviceIds = assignments.flatMap((assignment) => (assignment.fleetDeviceId ? [assignment.fleetDeviceId] : []));
    const [devices, sims, installers] = await Promise.all([
      devicesForJobs(this.devices, deviceIds.map((deviceId) => ({ tenantId: order.tenantId, deviceId }))),
      this.sims.findByDeviceIds(deviceIds),
      this.installersById([...new Set([order.installerId, ...rejections.map((r) => r.installerId)])].filter((id): id is string => !!id)),
    ]);

    const detail = toJobDetail({
      order,
      row,
      application,
      assignments,
      vehicles,
      devices,
      sims: sims.filter((sim) => sim.tenantId === order.tenantId),
      installer: installers.get(order.installerId ?? '') ?? null,
      ticks,
      evidence,
    });

    return {
      ...detail,
      atPickupStore: Boolean(order.stockInstallation),
      customer: {
        ...detail.customer,
        // Stock installs name their own customer; the account is the tenant that booked.
        fleetName: account?.organizationName ?? null,
        addressLine: order.addressLine,
        lga: order.lga ?? null,
        city: order.city,
        state: order.state,
      },
      offerRejections: rejections.map((rejection) => ({
        installerId: rejection.installerId,
        installerName: installers.get(rejection.installerId)?.fullName ?? null,
        reason: rejection.reason,
        rejectedAt: rejection.rejectedAt.toISOString(),
      })),
      feedback: toFeedbackView(feedback),
      history,
      canPickInstaller: pickable.has(order.id),
      problem: problem
        ? {
          ticketId: problem.id,
          displayId: ticketDisplayId(problem.ticketNumber),
          subject: problem.subject,
          description: problem.description,
          reportedAt: (order.issueReportedAt ?? problem.createdAt).toISOString(),
        }
        : null,
    };
  }

  /** The fleet device fitted as this unit. Fleet must say the order's own tenant holds it. */
  async bindUnitDevice(accessToken: string, orderId: string, deviceIndex: number, fleetDeviceId: string) {
    const staff = await this.staff(accessToken, 'admin.installations.manage');
    const order = await this.openOrder(orderId);
    const unit = await this.unit(order, deviceIndex);
    await this.assertDeviceFree(unit, fleetDeviceId);
    const device = await this.tenantDevice(order, fleetDeviceId);

    if(!matchesOrderedModel(unit,device)) throw new FleetDeviceRefusedError('This device does not match the paid model for this unit');
    const bound = { ...unit, fleetDeviceId };
    await this.orders.saveAssignment(bound);
    await this.audit(staff, order, bound);
    return { index: bound.deviceIndex, vehicleId: bound.vehicleId, device };
  }

  /**
   * Fits the customer's free fleet devices to the unbound units of its open job, so nobody
   * binds each by hand. `assigned` limits it to devices just given to the tenant. A
   * device it cannot place is left for the manual bind.
   */
  async autoBindUnits(tenantId: string, actor: Staff | null, assigned?: string[]) {
    const order = await this.orders.findOpenByTenantId(tenantId);
    if (!order) return [];
    const units = await this.orders.findAssignments(order.id);
    if (units.every((unit) => unit.fleetDeviceId)) return [];

    const held = assigned ? await this.devices.forTenant(tenantId, assigned) : null;
    const candidates = assigned ? assigned.filter((id) => held?.has(id)) : await this.devices.unfittedForTenant(tenantId);
    const free: string[] = [];
    for (const id of candidates ?? []) {
      if (!(await this.orders.findAssignmentByFleetDeviceId(id))) free.push(id);
    }

    const bound: StoredDeviceAssignment[] = [];
    const deviceModels=held ?? (units.some(unit=>unit.expectedModel)&&free.length ? await this.devices.forTenant(tenantId,free) : null);
    for (const unit of pairUnitsWithDevices(units, free, deviceModels)) {
      try {
        await this.orders.saveAssignment(unit);
      } catch (error) {
        // Another bind took this device first; the rest still fit.
        if (error instanceof DeviceAlreadyBoundError) continue;
        throw error;
      }
      bound.push(unit);
      await this.audit(actor, order, unit);
    }
    return bound.map((unit) => ({ orderNumber: order.orderNumber, deviceIndex: unit.deviceIndex, deviceId: unit.fleetDeviceId }));
  }

  private staff(accessToken: string, permission: 'admin.installations.read' | 'admin.installations.manage'): Promise<Staff> {
    return requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, accessToken, permission);
  }

  private async items(rows: JobRow[], judging: Attention | Promise<Attention> = new Map()) {
    const orders = rows.map((row) => row.order);
    const [attention, devices, installers, issues, pickable] = await Promise.all([
      judging,
      devicesForJobs(this.devices, rows.map((row) => ({ tenantId: row.order.tenantId, deviceId: row.firstFleetDeviceId }))),
      this.installersById(orders.flatMap((order) => (order.installerId ? [order.installerId] : []))),
      this.latestIssues(orders),
      this.pickable(orders),
    ]);
    return rows.map((row) => ({
      ...toJobListItem(row, devices),
      position: jobPosition(row.order),
      atPickupStore: Boolean(row.order.stockInstallation),
      tenantId: row.order.tenantId,
      installer: installerSummary(installers.get(row.order.installerId ?? '')),
      issueTicket: issueSummary(issues.get(row.order.id)),
      partner: row.partner,
      requiresAttention: row.order.status === 'unassigned' ? (attention.get(row.order.id) ?? null) !== null : false,
      attentionReason: row.order.status === 'unassigned' ? (attention.get(row.order.id) ?? null) : null,
      canPickInstaller: pickable.has(row.order.id),
    }));
  }

  private async pickable(orders: StoredInstallationOrder[]): Promise<Set<string>> {
    const ids = orders.filter((order) => order.status === 'unassigned').map((order) => order.id);
    return this.history ? this.history.pickable(ids) : new Set();
  }

  /**
   * Newest first, with names; older jobs carry only the steps that were really recorded. A partner sees who
   * acted only when it was one of its own people; FleetPro staff show as platform with no name.
   */
  private async historyOf(orderId: string, partnerId?: string) {
    const entries = this.history ? await this.history.list(orderId) : [];
    const installers = await this.installersById(entries.flatMap((e) => [e.installerId, e.actorType === 'installer' ? e.actorId : null])
      .filter((id): id is string => !!id));
    const ownedBy = (e: StoredJobHistoryEntry) => partnerId === undefined
      || (e.actorType === 'partner' && e.actorPartnerId === partnerId)
      || (e.actorType === 'installer' && installers.get(e.actorId ?? '')?.partnerId === partnerId);
    return entries.map((e) => ({
      id: e.id,
      step: e.step,
      at: e.at.toISOString(),
      installer: e.installerId ? { id: e.installerId, name: installers.get(e.installerId)?.fullName ?? e.installerName } : null,
      actorType: partnerId !== undefined && e.actorType === 'partner' && e.actorPartnerId !== partnerId ? 'platform' : e.actorType,
      actor: e.actorId && ownedBy(e)
        ? { id: e.actorId, name: (e.actorType === 'installer' ? installers.get(e.actorId)?.fullName : null) ?? e.actorName }
        : null,
      reason: e.reason,
      attentionReason: e.attentionReason,
      skipped: e.skipped,
    }));
  }

  private async installersById(installerIds: string[]): Promise<Map<string, StoredInstaller>> {
    const ids = [...new Set(installerIds)];
    const found = await Promise.all(ids.map((id) => this.installers.findById(id)));
    return new Map(found.flatMap((installer) => (installer ? [[installer.id, installer] as const] : [])));
  }

  /** The newest issue report on each job waiting in issue_reported, in one query. */
  private async latestIssues(orders: StoredInstallationOrder[]): Promise<Map<string, StoredSupportTicket>> {
    const ids = orders.filter((order) => order.status === 'issue_reported').map((order) => order.id);
    const latest = new Map<string, StoredSupportTicket>();
    for (const ticket of await this.tickets.findByRelatedOrders(ids, INSTALLATION_JOB_CONTEXT)) {
      if (ticket.relatedOrderId && !latest.has(ticket.relatedOrderId)) latest.set(ticket.relatedOrderId, ticket);
    }
    return latest;
  }

  private async openOrder(orderId: string): Promise<StoredInstallationOrder> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new InstallationJobNotFoundError();
    if (TERMINAL_JOB_STATUSES.includes(order.status)) throw new InstallationJobClosedError();
    return order;
  }

  private async unit(order: StoredInstallationOrder, deviceIndex: number): Promise<StoredDeviceAssignment> {
    const unit = (await this.orders.findAssignments(order.id)).find((a) => a.deviceIndex === deviceIndex);
    if (!unit) throw new InstallationJobNotFoundError(`Unit ${deviceIndex} is not on this installation`);
    return unit;
  }

  private async assertDeviceFree(unit: StoredDeviceAssignment, fleetDeviceId: string): Promise<void> {
    const holder = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    if (holder && holder.id !== unit.id) throw new DeviceAlreadyBoundError();
  }

  private async tenantDevice(order: StoredInstallationOrder, fleetDeviceId: string): Promise<JobDevice> {
    const devices = await this.devices.forTenant(order.tenantId, [fleetDeviceId]);
    if (!devices) throw new FleetUnavailableError();
    const device = devices.get(fleetDeviceId);
    if (!device) throw new FleetDeviceRefusedError("This device is not in the customer's fleet");
    return device;
  }

  private async audit(staff: Staff | null, order: StoredInstallationOrder, unit: StoredDeviceAssignment): Promise<void> {
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID,
      service: 'auth',
      action: 'system.installation.unit_bound',
      entityType: 'installation_order',
      entityId: order.id,
      summary: `Device bound to unit ${unit.deviceIndex} of ${order.orderNumber}${staff ? '' : ' automatically'}`,
      actorId: staff?.id,
      actorRole: staff?.role,
      actorEmail: staff?.email,
      metadata: { orderTenantId: order.tenantId, deviceIndex: unit.deviceIndex, fleetDeviceId: unit.fleetDeviceId },
    });
  }
}
