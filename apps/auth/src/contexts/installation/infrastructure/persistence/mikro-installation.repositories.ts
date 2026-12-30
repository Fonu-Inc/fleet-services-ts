import { Inject, Injectable, Logger } from '@nestjs/common';
import { UniqueConstraintViolationException, raw, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AppConfigService } from '@shared/config';
import { on, rethrowAs } from '@shared/errors';
import { nextCalendarDay } from '@shared/devices';
import {
  getAuthOrm,
  SupportTicketAttachmentRecord,
  SupportTicketRecord,
} from '@auth/session/infrastructure/persistence/auth-orm';
import {
  ACTIVE_JOB_STATUSES,
  buildOrderNumber,
  TERMINAL_JOB_STATUSES,
  type InstallationOrderStatus,
} from '@auth/installation/domain/installation-order';
import { DeviceAlreadyBoundError } from '@auth/installation/domain/installation-job.errors';
import {
  INSTALLER_STATUSES,
  formatInstallerCode,
  type InstallerStatus,
} from '@auth/installation/domain/installer';
import type {
  InstallerFilters,
  InstallerPage,
  InstallerPageRequest,
  InstallerRepository,
  StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import type {
  AssignmentOutcome,
  InstallationOrderRepository,
  InstallerJobCount,
  StoredChecklistTick,
  StoredDeviceAssignment,
  StoredInstallationEvidence,
  StoredInstallationFeedback,
  StoredInstallationOrder,
  StoredOfferRejection,
  UnassignedCursor,
} from '@auth/installation/domain/installation-order.repository';
import type { InstallationCompletion } from '@auth/installation/domain/ports/installation-completion.port';
import type { JobIssueRecord, JobIssueRecorder } from '@auth/installation/domain/ports/job-issue-recorder.port';
import { currentJobActor, type HandPick, type HandPickOutcome, type JobActor, type JobHistory, type SkippedInstaller, type StoredJobHistoryEntry } from '@auth/installation/domain/ports/job-history.port';
import type { WaitlistAttentionReason } from '@auth/installation/domain/assign-installer';
import type { SetupRequestStep } from '@auth/installation/domain/ports/installation-fleet.port';
import { FleetSyncRetries } from '@auth/fleet-sync/infrastructure/fleet-sync-retries';
import { OnboardingApplicationRecord } from '@auth/onboarding/infrastructure/persistence/onboarding-orm';
import {
  InstallationChecklistTickRecord,
  InstallationDeviceAssignmentRecord,
  InstallationEvidenceRecord,
  InstallationFeedbackRecord,
  InstallationOfferRejectionRecord,
  InstallationOrderRecord,
  InstallerRecord,
} from './installation-orm';
import { InstallerLookupCache } from './installer-lookup-cache';

function toStoredInstaller(r: InstallerRecord): StoredInstaller {
  return {
    id: r.id,
    userId: r.userId ?? null,
    partnerId: r.partnerId ?? null,
    code: r.code,
    firstName: r.firstName,
    lastName: r.lastName,
    fullName: r.fullName,
    email: r.email,
    phoneNumber: r.phoneNumber,
    team: r.team,
    state: r.state ?? null,
    city: r.city ?? null,
    lga: r.lga ?? null,
    serviceAreas: r.serviceAreas ?? [],
    capabilities: (r.capabilities ?? []) as StoredInstaller['capabilities'],
    photoKey: r.photoKey ?? null,
    notificationPreferences: (r.notificationPreferences ?? null) as StoredInstaller['notificationPreferences'],
    displayPreferences: (r.displayPreferences ?? null) as StoredInstaller['displayPreferences'],
    status: r.status as InstallerStatus,
    maxActiveJobs: r.maxActiveJobs,
    lastActivityAt: r.lastActivityAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function dateRange(from?: Date, to?: Date) {
  if (!from && !to) return undefined;
  return { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
}

const ACTIVE_JOB_SQL = ACTIVE_JOB_STATUSES.map((status) => `'${status}'`).join(', ');

/** SQL twin of availabilityOf(); keep the two in step. */
export function availabilitySql(alias: string, capacity?: number): string {
  const limit = Number.isInteger(capacity) ? String(capacity) : `${alias}.max_active_jobs`;
  return `case
    when ${alias}.status = 'invited' then 'not_onboarded'
    when ${alias}.status = 'suspended' then 'unavailable'
    when (select count(*) from installation_orders o
           where o.installer_id = ${alias}.id::text and o.status in (${ACTIVE_JOB_SQL})) >= ${limit} then 'at_capacity'
    else 'available' end`;
}

function installerWhere(filters: InstallerFilters): FilterQuery<InstallerRecord> {
  const createdAt = dateRange(filters.createdFrom, filters.createdTo);
  const lastActivityAt = dateRange(filters.lastActivityFrom, filters.lastActivityTo);
  const where: FilterQuery<InstallerRecord> = {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.partnerId ? { partnerId: filters.partnerId } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(lastActivityAt ? { lastActivityAt } : {}),
  };
  const and: FilterQuery<InstallerRecord>[] = [];
  if (filters.kycStatus) {
    and.push({
      [raw((alias) => `coalesce((select k.status from kyc_records k
        where k.subject_type = 'installer' and k.subject_id = ${alias}.id::text limit 1), 'not_started')`)]: filters.kycStatus,
    });
  }
  if (filters.availability) {
    and.push({ [raw((alias) => availabilitySql(alias, filters.capacity))]: filters.availability });
  }
  if (and.length) where.$and = and;
  const q = filters.search?.trim();
  if (!q) return where;
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return {
    ...where,
    $or: [
      { fullName: { $ilike: pattern } },
      { code: { $ilike: pattern } },
      { email: { $ilike: pattern } },
      { [raw(`array_to_string(service_areas, ' ')`)]: { $ilike: pattern } },
    ],
  };
}

function toStoredOrder(r: InstallationOrderRecord): StoredInstallationOrder {
  return {
    id: r.id,
    orderNumber: r.orderNumber,
    applicationId: r.applicationId,
    stockOfferId: r.stockOfferId ?? null,
    stockInstallation: r.stockInstallation ?? null,
    tenantId: r.tenantId,
    scheduledDate: r.scheduledDate,
    timeSlot: r.timeSlot as StoredInstallationOrder['timeSlot'],
    addressLine: r.addressLine,
    lga: r.lga ?? null,
    city: r.city,
    state: r.state,
    latitude: r.latitude ?? null,
    longitude: r.longitude ?? null,
    requiredCapabilities: (r.requiredCapabilities?.length ? r.requiredCapabilities : ['device_installation']) as StoredInstallationOrder['requiredCapabilities'],
    siteContactName: r.siteContactName,
    siteContactPhone: r.siteContactPhone,
    notes: r.notes ?? null,
    installerNotes: r.installerNotes ?? null,
    installerId: r.installerId ?? null,
    status: r.status as StoredInstallationOrder['status'],
    preExceptionStatus: (r.preExceptionStatus ?? null) as StoredInstallationOrder['preExceptionStatus'],
    assignedAt: r.assignedAt ?? null,
    acceptedAt: r.acceptedAt ?? null,
    startedAt: r.startedAt ?? null,
    issueReportedAt: r.issueReportedAt ?? null,
    completedAt: r.completedAt ?? null,
    cancelledAt: r.cancelledAt ?? null,
    reminderSentAt: r.reminderSentAt ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function unassignedAfter(cursor?: UnassignedCursor): FilterQuery<InstallationOrderRecord> {
  if (!cursor) return { status: 'unassigned' };
  const { scheduledDate, createdAt, id } = cursor;
  return {
    status: 'unassigned',
    $or: [
      { scheduledDate: { $gt: scheduledDate } },
      { scheduledDate, createdAt: { $gt: createdAt } },
      { scheduledDate, createdAt, id: { $gt: id } },
    ],
  };
}

function toStoredAssignment(r: InstallationDeviceAssignmentRecord): StoredDeviceAssignment {
  return {
    id: r.id,
    orderId: r.orderId,
    deviceIndex: r.deviceIndex,
    vehicleId: r.vehicleId,
    fleetDeviceId: r.fleetDeviceId ?? null,
    ...(r.expectedModel ? { expectedManufacturer:r.expectedManufacturer,expectedModel:r.expectedModel } : {}),
    createdAt: r.createdAt,
  };
}

function toStoredTick(r: InstallationChecklistTickRecord): StoredChecklistTick {
  return { orderId: r.orderId, itemKey: r.itemKey, checkedAt: r.checkedAt, checkedBy: r.checkedBy };
}

function toStoredEvidence(r: InstallationEvidenceRecord): StoredInstallationEvidence {
  return {
    id: r.id,
    orderId: r.orderId,
    category: r.category as StoredInstallationEvidence['category'],
    vehicleId: r.vehicleId ?? null,
    fileKey: r.fileKey,
    fileHash: r.fileHash,
    fileSize: Number(r.fileSize),
    mimeType: r.mimeType,
    uploadedBy: r.uploadedBy,
    createdAt: r.createdAt,
  };
}

/** Only what a status move changes, so a move never overwrites notes written alongside it. */
function transitionFields(order: StoredInstallationOrder) {
  const { status, preExceptionStatus, assignedAt, acceptedAt, startedAt, issueReportedAt, completedAt, cancelledAt, updatedAt } = order;
  return { status, preExceptionStatus, assignedAt, acceptedAt, startedAt, issueReportedAt, completedAt, cancelledAt, updatedAt };
}

function detailFields(order: StoredInstallationOrder) {
  const { scheduledDate, timeSlot, addressLine, lga, city, state, latitude, longitude, siteContactName, siteContactPhone } = order;
  return { scheduledDate, timeSlot, addressLine, lga, city, state, latitude, longitude, siteContactName, siteContactPhone };
}

/** Who acted and why, for the job history trigger; local to the transaction. */
async function stepContext(tx: EntityManager, context: { step?: string; actor?: JobActor; reason?: string | null }) {
  const actor = context.actor ?? currentJobActor();
  await tx.execute(`select set_config('installation_job.step', ?, true), set_config('installation_job.actor_id', ?, true),
    set_config('installation_job.actor_name', ?, true), set_config('installation_job.actor_type', ?, true),
    set_config('installation_job.actor_partner_id', ?, true), set_config('installation_job.reason', ?, true)`,
  [context.step ?? '', actor?.id ?? '', actor?.name ?? '', actor?.type ?? '', actor?.partnerId ?? '', context.reason ?? '']);
}

/** A write that changes a job's status or installer, done as the person acting, when someone is. */
async function asActor(em: EntityManager, work: (em: EntityManager) => Promise<number>): Promise<number> {
  if (!currentJobActor()) return work(em);
  return em.transactional(async (tx) => {
    await stepContext(tx as EntityManager, {});
    return work(tx as EntityManager);
  });
}

abstract class MikroBase {
  constructor(
    @Inject(AppConfigService) protected readonly config: AppConfigService,
  ) {}

  protected async em() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork();
  }
}

/** Fleet owns the setup request row; it is told after the job change commits, and a failed call is retried. */
abstract class MikroSetupRequestBase extends MikroBase {
  constructor(
    @Inject(AppConfigService) config: AppConfigService,
    @Inject(FleetSyncRetries) private readonly sync: FleetSyncRetries,
  ) {
    super(config);
  }

  protected async advanceSetupRequest(order: StoredInstallationOrder, step: SetupRequestStep, note: string) {
    const requestId = order.stockInstallation?.requestId;
    if (!requestId) return;
    await this.sync.run({ kind: 'setup-request-step', tenantId: order.tenantId, requestId, step, note });
  }
}

@Injectable()
export class MikroInstallerRepository
  extends MikroBase
  implements InstallerRepository
{
  private readonly byUserId = new InstallerLookupCache();

  async save(installer: StoredInstaller): Promise<void> {
    const em = await this.em();
    const existing = await em.findOne(InstallerRecord, { id: installer.id });
    const target = existing ?? new InstallerRecord();
    Object.assign(target, installer);
    if (!existing) em.persist(target);
    this.byUserId.forget(installer);
    try {
      await em.flush();
    } finally {
      this.byUserId.forget(installer);
    }
  }

  async findById(id: string): Promise<StoredInstaller | null> {
    return this.findOne({ id });
  }

  async findByEmail(email: string): Promise<StoredInstaller | null> {
    return this.findOne({ email });
  }

  async findByUserId(userId: string): Promise<StoredInstaller | null> {
    return this.findOne({ userId });
  }

  findByUserIdCached(userId: string): Promise<StoredInstaller | null> {
    return this.byUserId.get(userId, () => this.findByUserId(userId));
  }

  async findActive(): Promise<StoredInstaller[]> {
    const em = await this.em();
    const records = await em.find(InstallerRecord, { status: 'active' });
    return records.map(toStoredInstaller);
  }

  async list(filters: InstallerFilters, page: InstallerPageRequest): Promise<InstallerPage> {
    const em = await this.em();
    // A raw() key is spent once used, so each query gets its own filter.
    const [records, total] = await Promise.all([
      em.find(InstallerRecord, installerWhere(filters), {
        orderBy: { createdAt: 'desc', id: 'asc' },
        limit: page.limit,
        offset: (page.page - 1) * page.limit,
      }),
      em.count(InstallerRecord, installerWhere(filters)),
    ]);
    return { items: records.map(toStoredInstaller), total };
  }

  async countByStatus(partnerId?: string): Promise<Record<InstallerStatus, number>> {
    const em = await this.em();
    const rows = await em
      .getConnection()
      .execute<Array<{ status: string; count: number }>>(
        `select status, count(*)::int as count from installers ${partnerId ? 'where partner_id = ?' : ''} group by status`,
        partnerId ? [partnerId] : [],
      );
    const counts = Object.fromEntries(INSTALLER_STATUSES.map((s) => [s, 0])) as Record<InstallerStatus, number>;
    for (const row of rows) {
      if (row.status in counts) counts[row.status as InstallerStatus] = Number(row.count);
    }
    return counts;
  }

  async nextCode(): Promise<string> {
    const em = await this.em();
    const [row] = await em
      .getConnection()
      .execute<Array<{ value: string }>>(`select nextval('installer_code_seq') as value`);
    return formatInstallerCode(Number(row.value));
  }

  private async findOne(where: FilterQuery<InstallerRecord>): Promise<StoredInstaller | null> {
    const em = await this.em();
    const record = await em.findOne(InstallerRecord, where);
    return record ? toStoredInstaller(record) : null;
  }
}

@Injectable()
export class MikroInstallationOrderRepository
  extends MikroSetupRequestBase
  implements InstallationOrderRepository
{
  async save(order: StoredInstallationOrder): Promise<void> {
    const em = await this.em();
    const existing = await em.findOne(InstallationOrderRecord, { id: order.id });
    const target = existing ?? new InstallationOrderRecord();
    Object.assign(target, order);
    if (!existing) em.persist(target);
    await em.flush();
  }

  async findById(id: string): Promise<StoredInstallationOrder | null> {
    const em = await this.em();
    const record = await em.findOne(InstallationOrderRecord, { id });
    return record ? toStoredOrder(record) : null;
  }

  async findUnassigned(limit: number, cursor?: UnassignedCursor): Promise<StoredInstallationOrder[]> {
    const em = await this.em();
    const records = await em.find(
      InstallationOrderRecord,
      unassignedAfter(cursor),
      { orderBy: { scheduledDate: 'asc', createdAt: 'asc', id: 'asc' }, limit },
    );
    return records.map(toStoredOrder);
  }

  async findOpenByInstaller(installerId: string): Promise<StoredInstallationOrder[]> {
    const em = await this.em();
    const records = await em.find(
      InstallationOrderRecord,
      { installerId, status: { $nin: [...TERMINAL_JOB_STATUSES] } },
      { orderBy: { scheduledDate: 'asc', createdAt: 'asc', id: 'asc' } },
    );
    return records.map(toStoredOrder);
  }

  async release(released: StoredInstallationOrder, from: { status: InstallationOrderStatus; installerId: string }): Promise<boolean> {
    const em = await this.em();
    const changed = await asActor(em, (tx) => tx.nativeUpdate(
      InstallationOrderRecord,
      { id: released.id, status: from.status, installerId: from.installerId },
      { ...transitionFields(released), installerId: null },
    ));
    return changed > 0;
  }

  async assignIfRoom(order: StoredInstallationOrder, maxActiveJobs: number): Promise<AssignmentOutcome> {
    const em = await this.em();
    const outcome: AssignmentOutcome = await em.transactional(async (tx) => {
      await tx.execute(`select id from installers where id = ? for update`, [order.installerId]);
      const declined = await tx.count(InstallationOfferRejectionRecord, { orderId: order.id, installerId: order.installerId! });
      if (declined > 0) return 'declined';
      const [row] = await tx.execute<Array<{ count: number }>>(
        `select count(*)::int as count from installation_orders where installer_id = ? and status in (?)`,
        [order.installerId, [...ACTIVE_JOB_STATUSES]],
      );
      if (Number(row?.count ?? 0) >= maxActiveJobs) return 'full';
      const [slot] = await tx.execute<Array<{ count: number }>>(
        `select count(*)::int as count
         from installation_orders
         where installer_id = ?
           and scheduled_date = ?
           and time_slot = ?
           and status in (?)`,
        [
          order.installerId,
          order.scheduledDate,
          order.timeSlot,
          [...ACTIVE_JOB_STATUSES],
        ],
      );
      if (Number(slot?.count ?? 0) > 0) return 'conflict';
      const changed = await tx.nativeUpdate(
        InstallationOrderRecord,
        { id: order.id, status: 'unassigned', scheduledDate: order.scheduledDate, timeSlot: order.timeSlot },
        { ...transitionFields(order), installerId: order.installerId },
      );
      return changed > 0 ? 'assigned' : 'taken';
    });
    if (outcome === 'assigned') await this.advanceSetupRequest(order, 'installation-started', 'Installer assigned automatically');
    return outcome;
  }

  async rejectOffer(order: StoredInstallationOrder, rejection: StoredOfferRejection): Promise<boolean> {
    const em = await this.em();
    return em.transactional(async (tx) => {
      await stepContext(tx as EntityManager, { step: 'declined', reason: rejection.reason });
      const changed = await tx.nativeUpdate(
        InstallationOrderRecord,
        { id: order.id, status: 'assigned', installerId: rejection.installerId },
        { ...transitionFields(order), installerId: null },
      );
      if (changed === 0) return false;
      await tx.execute(
        `insert into installation_offer_rejections (order_id, installer_id, reason, rejected_at) values (?, ?, ?, ?)
         on conflict (order_id, installer_id) do update set reason = excluded.reason, rejected_at = excluded.rejected_at`,
        [rejection.orderId, rejection.installerId, rejection.reason, rejection.rejectedAt],
      );
      return true;
    });
  }

  async findOfferRejections(orderIds: string[]): Promise<StoredOfferRejection[]> {
    if (orderIds.length === 0) return [];
    const em = await this.em();
    const records = await em.find(
      InstallationOfferRejectionRecord,
      { orderId: { $in: orderIds } },
      { orderBy: { rejectedAt: 'asc', installerId: 'asc' } },
    );
    return records.map((r) => ({ orderId: r.orderId, installerId: r.installerId, reason: r.reason, rejectedAt: r.rejectedAt }));
  }

  async claimReminders(
    statuses: readonly InstallationOrderStatus[],
    day: Date,
    now: Date,
  ): Promise<StoredInstallationOrder[]> {
    if (statuses.length === 0) return [];
    const em = await this.em();
    const claimed = await em.getConnection().execute<Array<{ id: string }>>(
      `update installation_orders set reminder_sent_at = ?
        where status in (?) and scheduled_date >= ? and scheduled_date < ? and reminder_sent_at is null
        returning id`,
      [now, [...statuses], day, nextCalendarDay(day)],
    );
    if (claimed.length === 0) return [];
    const records = await em.find(InstallationOrderRecord, { id: { $in: claimed.map((row) => row.id) } });
    return records.map(toStoredOrder);
  }

  async markOverdue(
    from: readonly InstallationOrderStatus[],
    before: Date,
    now: Date,
  ): Promise<StoredInstallationOrder[]> {
    if (from.length === 0) return [];
    const em = await this.em();
    const due = await em.find(InstallationOrderRecord, { status: { $in: [...from] }, scheduledDate: { $lt: before } });
    const moved: StoredInstallationOrder[] = [];
    for (const record of due) {
      // One conditional write per order, so replicas sweeping together each move an order once.
      const changed = await em.nativeUpdate(
        InstallationOrderRecord,
        { id: record.id, status: record.status },
        { status: 'overdue', updatedAt: now },
      );
      if (changed > 0) moved.push({ ...toStoredOrder(record), status: 'overdue', updatedAt: now });
    }
    return moved;
  }

  async transition(order: StoredInstallationOrder, from: InstallationOrderStatus): Promise<boolean> {
    const changed = await asActor(await this.em() as EntityManager,
      (em) => em.nativeUpdate(InstallationOrderRecord, { id: order.id, status: from }, transitionFields(order)));
    return changed > 0;
  }

  async saveDetails(
    order: StoredInstallationOrder,
    from: InstallationOrderStatus,
    options: { clearReminder?: boolean } = {},
  ): Promise<boolean> {
    const reminder = options.clearReminder ? { reminderSentAt: null } : {};
    const changed = await asActor(await this.em() as EntityManager, (em) => em.nativeUpdate(
      InstallationOrderRecord,
      { id: order.id, status: from },
      { ...detailFields(order), ...transitionFields(order), ...reminder },
    ));
    return changed > 0;
  }

  async saveInstallerNotes(
    orderId: string,
    notes: string | null,
    statuses: readonly InstallationOrderStatus[],
    now: Date,
  ): Promise<boolean> {
    const em = await this.em();
    const changed = await em.nativeUpdate(
      InstallationOrderRecord,
      { id: orderId, status: { $in: [...statuses] } },
      { installerNotes: notes, updatedAt: now },
    );
    return changed > 0;
  }

  async findTicks(orderId: string): Promise<StoredChecklistTick[]> {
    const em = await this.em();
    const records = await em.find(InstallationChecklistTickRecord, { orderId }, { orderBy: { checkedAt: 'asc' } });
    return records.map(toStoredTick);
  }

  async saveTick(tick: StoredChecklistTick): Promise<void> {
    const em = await this.em();
    await em.getConnection().execute(
      `insert into installation_checklist_ticks (order_id, item_key, checked_at, checked_by)
       values (?, ?, ?, ?)
       on conflict (order_id, item_key) do update set checked_at = excluded.checked_at, checked_by = excluded.checked_by`,
      [tick.orderId, tick.itemKey, tick.checkedAt, tick.checkedBy],
    );
  }

  async deleteTick(orderId: string, itemKey: string): Promise<void> {
    const em = await this.em();
    await em.nativeDelete(InstallationChecklistTickRecord, { orderId, itemKey });
  }

  async saveEvidence(evidence: StoredInstallationEvidence): Promise<void> {
    const em = await this.em();
    em.persist(Object.assign(new InstallationEvidenceRecord(), evidence));
    await em.flush();
  }

  async findEvidence(orderId: string): Promise<StoredInstallationEvidence[]> {
    const em = await this.em();
    const records = await em.find(InstallationEvidenceRecord, { orderId }, { orderBy: { createdAt: 'asc', id: 'asc' } });
    return records.map(toStoredEvidence);
  }

  async deleteEvidence(orderId: string, evidenceId: string): Promise<boolean> {
    const em = await this.em();
    return (await em.nativeDelete(InstallationEvidenceRecord, { orderId, id: evidenceId })) > 0;
  }

  async nextOrderNumber(): Promise<string> {
    const em = await this.em();
    const [row] = await em
      .getConnection()
      .execute<Array<{ value: string }>>(`select nextval('installation_order_number_seq') as value`);
    return buildOrderNumber(Number(row.value));
  }

  async findByApplicationId(
    applicationId: string,
  ): Promise<StoredInstallationOrder | null> {
    const em = await this.em();
    const record = await em.findOne(InstallationOrderRecord, { applicationId });
    return record ? toStoredOrder(record) : null;
  }

  async findByTenantId(
    tenantId: string,
  ): Promise<StoredInstallationOrder | null> {
    const em = await this.em();
    const record = await em.findOne(InstallationOrderRecord, { tenantId, applicationId: { $ne: null } });
    return record ? toStoredOrder(record) : null;
  }

  async findOpenByTenantId(
    tenantId: string,
  ): Promise<StoredInstallationOrder | null> {
    const em = await this.em();
    const record = await em.findOne(
      InstallationOrderRecord,
      { tenantId, applicationId: { $ne: null }, status: { $nin: [...TERMINAL_JOB_STATUSES] } },
      { orderBy: { createdAt: 'desc', id: 'asc' } },
    );
    return record ? toStoredOrder(record) : null;
  }

  async replaceAssignments(
    orderId: string,
    assignments: StoredDeviceAssignment[],
  ): Promise<void> {
    const em = await this.em();
    await em.nativeDelete(InstallationDeviceAssignmentRecord, { orderId });

    for (const assignment of assignments) {
      const record = new InstallationDeviceAssignmentRecord();
      Object.assign(record, assignment);
      em.persist(record);
    }
    await em.flush();
  }

  async findAssignments(orderId: string): Promise<StoredDeviceAssignment[]> {
    const em = await this.em();
    const records = await em.find(
      InstallationDeviceAssignmentRecord,
      { orderId },
      { orderBy: { deviceIndex: 'asc' } },
    );
    return records.map(toStoredAssignment);
  }

  async findAssignmentByFleetDeviceId(
    fleetDeviceId: string,
  ): Promise<StoredDeviceAssignment | null> {
    const em = await this.em();
    const record = await em.findOne(InstallationDeviceAssignmentRecord, { fleetDeviceId });
    return record ? toStoredAssignment(record) : null;
  }

  async saveAssignment(assignment: StoredDeviceAssignment): Promise<void> {
    const em = await this.em();
    const { id, ...fields } = assignment;
    await rethrowAs(
      () => em.nativeUpdate(InstallationDeviceAssignmentRecord, { id }, fields),
      [on(UniqueConstraintViolationException, () => new DeviceAlreadyBoundError())],
    );
  }

  async deleteForApplication(applicationId: string): Promise<void> {
    const em = await this.em();
    const order = await em.findOne(InstallationOrderRecord, { applicationId });
    if (!order) return;

    await em.nativeDelete(InstallationChecklistTickRecord, { orderId: order.id });
    await em.nativeDelete(InstallationEvidenceRecord, { orderId: order.id });
    await em.nativeDelete(InstallationOfferRejectionRecord, { orderId: order.id });
    await em.nativeDelete(InstallationFeedbackRecord, { orderId: order.id });
    await em.nativeDelete(InstallationDeviceAssignmentRecord, {
      orderId: order.id,
    });
    await em.nativeDelete(InstallationOrderRecord, { id: order.id });
  }

  async saveFeedback(feedback: StoredInstallationFeedback): Promise<boolean> {
    const em = await this.em();
    const inserted = await em.getConnection().execute<Array<{ order_id: string }>>(
      `insert into installation_feedback (order_id, rating, comment, submitted_at, submitted_by) values (?, ?, ?, ?, ?)
       on conflict (order_id) do nothing returning order_id`,
      [feedback.orderId, feedback.rating, feedback.comment, feedback.submittedAt, feedback.submittedBy],
    );
    return inserted.length > 0;
  }

  async findFeedback(orderId: string): Promise<StoredInstallationFeedback | null> {
    const em = await this.em();
    const r = await em.findOne(InstallationFeedbackRecord, { orderId });
    return r ? { orderId: r.orderId, rating: r.rating, comment: r.comment ?? null, submittedAt: r.submittedAt, submittedBy: r.submittedBy } : null;
  }

  async countByInstaller(installerIds: string[]): Promise<InstallerJobCount[]> {
    if (installerIds.length === 0) return [];
    const em = await this.em();
    const rows = await em.getConnection().execute<
      Array<{ installer_id: string; status: string; count: number }>
    >(
      `select installer_id, status, count(*)::int as count
         from installation_orders
        where installer_id in (?)
        group by installer_id, status`,
      [installerIds],
    );
    return rows.map((row) => ({
      installerId: row.installer_id,
      status: row.status as InstallerJobCount['status'],
      count: Number(row.count),
    }));
  }
}

@Injectable()
export class MikroInstallationCompletion extends MikroSetupRequestBase implements InstallationCompletion {
  async complete(
    completed: StoredInstallationOrder,
    from: InstallationOrderStatus,
    handOver: () => Promise<void>,
  ): Promise<boolean> {
    const em = await this.em();
    const done = await em.transactional(async (tx) => {
      if (!(await this.hold(tx, completed, from))) return false;
      await handOver();
      await tx.nativeUpdate(InstallationOrderRecord, { id: completed.id }, transitionFields(completed));
      if (completed.applicationId && !completed.stockInstallation) {
        await tx.nativeUpdate(
          OnboardingApplicationRecord,
          { id: completed.applicationId },
          { stage: 'connectivity_verification', updatedAt: completed.updatedAt },
        );
      }
      return true;
    });
    if (done && completed.stockInstallation && (await this.allPaidJobsCompleted(completed.stockInstallation.requestId))) {
      await this.advanceSetupRequest(completed, 'completed', 'Installation completed');
    }
    return done;
  }

  private async allPaidJobsCompleted(requestId: string): Promise<boolean> {
    const [open] = await (await this.em()).getConnection().execute<Array<{ id: string }>>(
      `select o.id from device_stock_waitlist w join device_stock_offers o on o.request_id = w.id
        left join installation_orders j on j.stock_offer_id = o.id
        where (w.id = ? or w.replaces_request_id = ?) and o.state = 'paid'
          and (j.id is null or j.status <> 'completed')
       union all
       select o.id from device_orders o left join installation_orders j on j.stock_offer_id = o.id
        where o.id = ? and o.state = 'allocated' and (j.id is null or j.status <> 'completed') limit 1`,
      [requestId, requestId, requestId],
    );
    return !open;
  }

  /** skip locked: a second completion of the same order is refused at once rather than queued. */
  private async hold(tx: EntityManager, order: StoredInstallationOrder, from: InstallationOrderStatus): Promise<boolean> {
    const orders = await tx.execute(
      `select id from installation_orders where id = ? and status = ? for update skip locked`,
      [order.id, from],
    );
    if (orders.length === 0) return false;
    if (order.stockInstallation) {
      const requests = await tx.execute('select id from fleet_device_setup_requests where id = ? and tenant_id = ? for update',
        [order.stockInstallation.requestId, order.tenantId]);
      return requests.length > 0;
    }
    const applications = await tx.execute(
      `select id from onboarding_applications where id = ? and stage = 'installation' for update`,
      [order.applicationId],
    );
    return applications.length > 0;
  }
}

@Injectable()
export class MikroJobIssueRecorder extends MikroBase implements JobIssueRecorder {
  async record(issue: JobIssueRecord): Promise<boolean> {
    const em = await this.em();
    return em.transactional(async (tx) => {
      await stepContext(tx as EntityManager, { reason: issue.ticket.description });
      const moved = await tx.nativeUpdate(
        InstallationOrderRecord,
        { id: issue.order.id, status: issue.from },
        transitionFields(issue.order),
      );
      if (moved === 0) return false;
      await tx.insert(SupportTicketRecord, issue.ticket);
      if (issue.attachment) {
        await tx.insert(SupportTicketAttachmentRecord, issue.attachment);
      }
      return true;
    });
  }
}

type HistoryRow = {
  id: string; order_id: string; step: StoredJobHistoryEntry['step']; at: Date | string; installer_id: string | null; installer_name: string | null;
  actor_type: StoredJobHistoryEntry['actorType']; actor_partner_id: string | null; actor_id: string | null;
  actor_name: string | null; reason: string | null; attention_reason: WaitlistAttentionReason | null; skipped: SkippedInstaller[] | null;
};

// A date move doesn't end the wait for a hand-pick, so it is passed over here.
const LATEST_STEP = `(select h.step from installation_job_history h where h.order_id = o.id and h.step <> 'rescheduled'
  order by h.at desc, h.id desc limit 1)`;

@Injectable()
export class MikroJobHistory extends MikroSetupRequestBase implements JobHistory {
  async list(orderId: string): Promise<StoredJobHistoryEntry[]> {
    const rows = await (await this.em()).execute<HistoryRow[]>(
      'select * from installation_job_history where order_id = ? order by at desc, id desc', [orderId]);
    return rows.map((r) => ({
      id: String(r.id), orderId: r.order_id, step: r.step, at: new Date(r.at), installerId: r.installer_id, installerName: r.installer_name,
      actorType: r.actor_type, actorPartnerId: r.actor_partner_id, actorId: r.actor_id,
      actorName: r.actor_name, reason: r.reason, attentionReason: r.attention_reason, skipped: r.skipped ?? [],
    }));
  }

  async noOneLeft(orderId: string, reason: WaitlistAttentionReason, skipped: SkippedInstaller[]): Promise<boolean> {
    const em = await this.em();
    return em.transactional(async (tx) => {
      const [order] = await tx.execute<{ status: string; latest: string | null }[]>(
        `select o.status, ${LATEST_STEP} latest from installation_orders o where o.id = ? for update`, [orderId]);
      if (!order || order.status !== 'unassigned' || order.latest === 'no_one_left') return false;
      await tx.execute(`insert into installation_job_history (order_id, step, attention_reason, skipped) values (?, 'no_one_left', ?, ?::jsonb)`,
        [orderId, reason, JSON.stringify(skipped)]);
      return true;
    });
  }

  async pickable(orderIds: string[]): Promise<Set<string>> {
    if (!orderIds.length) return new Set();
    const rows = await (await this.em()).execute<{ id: string }[]>(
      `select o.id from installation_orders o where o.id in (?) and o.status = 'unassigned' and ${LATEST_STEP} = 'no_one_left'`, [orderIds]);
    return new Set(rows.map((r) => r.id));
  }

  async pick(pick: HandPick): Promise<HandPickOutcome> {
    const em = await this.em();
    const outcome = await em.transactional(async (tx): Promise<HandPickOutcome> => {
      await tx.execute('select id from installers where id = ? for update', [pick.installerId]);
      const [order] = await tx.execute<{ status: string; installer_id: string | null; scheduled_date: Date; time_slot: string; latest: string | null }[]>(
        `select o.status, o.installer_id, o.scheduled_date, o.time_slot, ${LATEST_STEP} latest from installation_orders o where o.id = ? for update`,
        [pick.order.id]);
      if (!order) return 'changed';
      if (pick.onlyWhenNoOneLeft && (order.status !== 'unassigned' || order.latest !== 'no_one_left')) return 'not_allowed';
      if (!pick.from.includes(order.status as HandPick['from'][number]) || order.status !== pick.order.status) return 'changed';
      if (order.status === 'unassigned') {
        const [declined] = await tx.execute<{ n: number }[]>(
          'select count(*)::int n from installation_offer_rejections where order_id = ? and installer_id = ?', [pick.order.id, pick.installerId]);
        if (Number(declined?.n) > 0) return 'declined';
        const [active] = await tx.execute<{ n: number }[]>(
          'select count(*)::int n from installation_orders where installer_id = ? and status in (?)', [pick.installerId, [...ACTIVE_JOB_STATUSES]]);
        if (Number(active?.n) >= pick.maxActiveJobs) return 'full';
        const [slot] = await tx.execute<{ n: number }[]>(
          `select count(*)::int n from installation_orders where installer_id = ? and scheduled_date = ? and time_slot = ? and status in (?)`,
          [pick.installerId, order.scheduled_date, order.time_slot, [...ACTIVE_JOB_STATUSES]]);
        if (Number(slot?.n) > 0) return 'conflict';
      }
      await stepContext(tx as EntityManager, { step: 'picked', actor: pick.actor });
      await tx.execute(`update installation_orders set installer_id = ?,
          status = case when status in ('unassigned', 'assigned') then 'scheduled' else status end,
          assigned_at = coalesce(assigned_at, ?), accepted_at = coalesce(accepted_at, ?), updated_at = ?
        where id = ?`, [pick.installerId, pick.now, pick.now, pick.now, pick.order.id]);
      return 'picked';
    });
    if (outcome === 'picked' && pick.order.status === 'unassigned') {
      await this.advanceSetupRequest(pick.order, 'installation-started', 'Installer picked by hand');
    }
    return outcome;
  }
}
