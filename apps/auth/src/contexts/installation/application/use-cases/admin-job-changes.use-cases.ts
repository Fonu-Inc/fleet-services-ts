import { Inject, Injectable, Optional } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  OnboardingValidationError,
  optionalLga,
  validateContactFullName,
  validateNigerianPhone,
} from '@auth/onboarding/domain/onboarding-application.validation';
import { requireAddressLine, requireCity, requireCoordinates, requireState, squash } from '@shared/nigeria';
import {
  DETAILS_LOCKED_STATUSES,
  TERMINAL_JOB_STATUSES,
  assertSchedulable,
  assignOrder,
  bookingDay,
  transitionOrder,
} from '@auth/installation/domain/installation-order';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderDetails,
  type InstallationOrderRepository,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { INSTALLER_POOL, type InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import { InstallerNotFoundError, InstallerStateError } from '@auth/installation/domain/installer';
import {
  InstallationJobClosedError,
  InstallationJobConflictError,
  InstallationJobNotFoundError,
} from '@auth/installation/domain/installation-job.errors';
import { AccessResolver } from '../../../../access-resolver';
import { ActivityLogService } from '../../../../activity-log.service';
import { requireStaff, type Staff } from './support/platform-staff';
import { JOB_HISTORY, actingAs, type HandPickOutcome, type JobActor, type JobHistory } from '@auth/installation/domain/ports/job-history.port';
import { DEFAULT_MAX_ACTIVE_JOBS } from '@auth/installation/domain/installer';
import { JOB_CHANGED_MESSAGE, moveJob } from './support/job-transition';
import { validateTimeSlot } from './schedule-installation.use-case';
import { assignedNotice, InstallerNotifier } from '../services/installer-notifier.service';

export type IssueOutcome = 'resume' | 'cancel';
export const ISSUE_OUTCOMES: readonly IssueOutcome[] = ['resume', 'cancel'];
export const MAX_RESOLUTION_NOTE_LENGTH = 1000;

export type JobDetailsChange = {
  scheduledDate?: unknown;
  timeSlot?: unknown;
  addressLine?: unknown;
  lga?: unknown;
  city?: unknown;
  state?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  siteContactName?: unknown;
  siteContactPhone?: unknown;
};

type DetailValidators = {
  [K in Exclude<keyof InstallationOrderDetails, 'lga' | 'city' | 'state' | 'latitude' | 'longitude'>]: (value: unknown) => InstallationOrderDetails[K];
};

/** The booking's own rules. */
function detailValidators(now: Date): DetailValidators {
  return {
    scheduledDate: (value) => {
      const day = bookingDay(value);
      assertSchedulable(day, now);
      return day;
    },
    timeSlot: validateTimeSlot,
    addressLine: (value) => requireAddressLine(value),
    siteContactName: validateContactFullName,
    siteContactPhone: (value) => validateNigerianPhone(value, 'siteContactPhone'),
  };
}

/** City and state are judged together, but only a pair that actually changes is checked, so a legacy stored city never blocks another edit. */
function changedLocation(change: JobDetailsChange, order: StoredInstallationOrder): Partial<InstallationOrderDetails> {
  const state = change.state === undefined ? order.state : requireState(change.state);
  const stateChanged = state !== order.state;
  const cityChanged = change.city !== undefined && squash(change.city) !== order.city;
  const lga = changedLga(change, order, state);
  if (!stateChanged && !cityChanged) return lga;
  const city = requireCity(change.city === undefined ? order.city : change.city, state, false);
  return { ...(stateChanged && { state }), ...(city !== order.city && { city }), ...lga };
}

/** An LGA belongs to its state, so one left out of a move to another state is cleared. */
function changedLga(change: JobDetailsChange, order: StoredInstallationOrder, state: string): { lga?: string | null } {
  const stored = order.lga ?? null;
  const stateChanged = state !== order.state;
  if (!stateChanged && (change.lga === undefined || squash(change.lga) === (stored ?? ''))) return {};
  const lga = optionalLga(change.lga, state);
  return lga === stored ? {} : { lga };
}

function changedDetails(change: JobDetailsChange, order: StoredInstallationOrder, now: Date): Partial<InstallationOrderDetails> {
  const entries = Object.entries(detailValidators(now)).flatMap(([field, validate]) => {
    const value = change[field as keyof JobDetailsChange];
    const echoed = field === 'addressLine' && squash(value) === order.addressLine;
    return value === undefined || echoed ? [] : [[field, validate(value)] as const];
  });
  const pin = requireCoordinates(change.latitude, change.longitude, ['latitude', 'longitude']);
  const repinned = pin && (pin.latitude !== order.latitude || pin.longitude !== order.longitude);
  const changed = { ...Object.fromEntries(entries), ...changedLocation(change, order), ...(repinned && pin) };
  if (Object.keys(changed).length === 0) throw new OnboardingValidationError('body', 'Nothing to change');
  // The stored pin belongs to the old address.
  const moved = 'addressLine' in changed || 'city' in changed || 'state' in changed;
  if (moved && !pin) throw new OnboardingValidationError('latitude', 'Confirm the pin on the map for the new address');
  return changed;
}

function issueOutcome(value: unknown): IssueOutcome {
  if (!ISSUE_OUTCOMES.includes(value as IssueOutcome)) {
    throw new OnboardingValidationError('outcome', `outcome must be one of: ${ISSUE_OUTCOMES.join(', ')}`);
  }
  return value as IssueOutcome;
}

export class HandPickNotAllowedError extends Error {
  readonly code = 'HAND_PICK_NOT_ALLOWED';
  constructor() {
    super('The system is still finding an installer for this job. You can pick one only once it has run out of installers.');
    this.name = 'HandPickNotAllowedError';
  }
}

const PICKABLE_STATUSES = ['unassigned', 'assigned', 'scheduled', 'overdue'] as const;

function assignmentConflict(outcome: Exclude<HandPickOutcome, 'picked' | 'not_allowed'>): string {
  if (outcome === 'changed') return JOB_CHANGED_MESSAGE;
  if (outcome === 'full') return 'This installer already has the maximum number of active jobs';
  if (outcome === 'conflict') return 'This installer is already booked for that date and time slot';
  if (outcome === 'declined') return 'This installer already declined this job';
  return JOB_CHANGED_MESSAGE;
}

function resolutionNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const note = String(value).trim();
  if (note.length > MAX_RESOLUTION_NOTE_LENGTH) {
    throw new OnboardingValidationError('note', `note must be ${MAX_RESOLUTION_NOTE_LENGTH} characters or fewer`);
  }
  return note || null;
}

function isReschedule(order: StoredInstallationOrder, changed: Partial<InstallationOrderDetails>): boolean {
  return changed.scheduledDate !== undefined && changed.scheduledDate.getTime() !== order.scheduledDate.getTime();
}

/**
 * An overdue job given a new date is booked again, now or when its reported
 * issue is resumed; one nobody was assigned goes back to the queue. A new date is reminded of afresh.
 */
function afterDetailsChange(
  order: StoredInstallationOrder,
  changed: Partial<InstallationOrderDetails>,
  now: Date,
): StoredInstallationOrder {
  const reminderSentAt = isReschedule(order, changed) ? null : order.reminderSentAt;
  const edited = { ...order, ...changed, reminderSentAt, updatedAt: now };
  if (!changed.scheduledDate) return edited;
  if (order.status === 'overdue') return transitionOrder(edited, edited.installerId ? 'scheduled' : 'unassigned', now);
  const pausedOverdue = order.status === 'issue_reported' && order.preExceptionStatus === 'overdue';
  return pausedOverdue ? { ...edited, preExceptionStatus: 'scheduled' } : edited;
}

/** Platform admin's hand on a job: resolving an issue report, and changing the booking. */
@Injectable()
export class AdminJobChangesUseCases {
  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(InstallerNotifier) private readonly notifier: InstallerNotifier,
    @Optional() @Inject(INSTALLER_POOL) private readonly pool?: InstallerPool,
    @Optional() @Inject(JOB_HISTORY) private readonly history?: JobHistory,
  ) {}

  /**
   * Puts a named installer on a booking. The customer has already picked a
   * date, so a platform assignment is final rather than an offer: the job moves
   * straight to scheduled. Reassigning a scheduled or overdue job keeps that
   * status. Work that has started keeps its installer.
   */
  async assignInstaller(accessToken: string, orderId: string, installerId: string, now: Date = new Date()) {
    return this.place(await this.staff(accessToken), orderId, installerId, now);
  }

  /**
   * A device partner puts one of its own KYC-verified installers on a job that installs its stock,
   * only once the system has run out of installers for it.
   */
  async assignForPartner(actor: Staff, partnerId: string, orderId: string, installerId: string, now: Date = new Date()) {
    if (!this.pool || (await this.pool.partnerOfOrder(orderId)) !== partnerId) throw new InstallationJobNotFoundError();
    return this.place(actor, orderId, installerId, now, async (installer) => {
      if (installer.partnerId !== partnerId) throw new InstallerNotFoundError();
      if (!(await this.pool!.eligible([installer])).length) {
        throw new InstallerStateError('Only an installer who has passed KYC can be assigned a job');
      }
    }, partnerId);
  }

  private async place(
    staff: Staff, orderId: string, installerId: string, now: Date, vet?: (installer: StoredInstaller) => Promise<void>, partnerId?: string,
  ) {
    const order = await this.order(orderId);
    if (TERMINAL_JOB_STATUSES.includes(order.status)) throw new InstallationJobClosedError();
    const partner = partnerId !== undefined;
    if (partner && order.status !== 'unassigned') throw new HandPickNotAllowedError();
    if (!(PICKABLE_STATUSES as readonly string[]).includes(order.status)) {
      throw new InstallationJobConflictError(`A job that is ${order.status} cannot be assigned`);
    }

    const installer = await this.installers.findById(installerId);
    if (!installer) throw new InstallerNotFoundError();
    if (installer.status !== 'active') {
      throw new InstallerStateError(`Only an active installer can be assigned a job. This one is ${installer.status}`);
    }
    await vet?.(installer);
    if (!this.history) throw new InstallationJobConflictError('Assignment is not available');

    const outcome = await this.history.pick({
      order,
      installerId: installer.id,
      actor: partner ? { type: 'partner', id: staff.id, name: await this.nameOf(staff), partnerId } : await this.platformActor(staff),
      from: PICKABLE_STATUSES,
      onlyWhenNoOneLeft: partner,
      maxActiveJobs: installer.maxActiveJobs ?? DEFAULT_MAX_ACTIVE_JOBS,
      now,
    });
    if (outcome === 'not_allowed') throw new HandPickNotAllowedError();
    if (outcome !== 'picked') throw new InstallationJobConflictError(assignmentConflict(outcome));
    const saved = await this.orders.findById(order.id);
    if (!saved) throw new InstallationJobNotFoundError();

    await this.audit(staff, saved, 'system.installation.assigned', `${order.orderNumber} assigned to ${installer.fullName}`, {
      installerId: installer.id,
      status: saved.status,
    });
    if (order.installerId && order.installerId !== installer.id) {
      await this.notifier.notify({ type: 'job_withdrawn', order, stamp: `${order.installerId}:${now.toISOString()}` }, now);
    }
    await this.notifier.notify(assignedNotice(saved, now), now);
    return {
      id: saved.id,
      jobNumber: saved.orderNumber,
      status: saved.status,
      installer: { id: installer.id, code: installer.code, fullName: installer.fullName },
    };
  }

  /** A person's name where their profile has one, else how they sign in. */
  private async nameOf(staff: Staff): Promise<string> {
    return (await this.users.findById(staff.id))?.profile?.fullName?.trim() || staff.email;
  }

  private async platformActor(staff: Staff): Promise<JobActor> {
    return { type: 'platform', id: staff.id, name: await this.nameOf(staff) };
  }

  async resolveIssue(accessToken: string, orderId: string, requested: unknown, note?: unknown, now: Date = new Date()) {
    const staff = await this.staff(accessToken);
    const outcome = issueOutcome(requested);
    const text = resolutionNote(note);
    const order = await this.order(orderId);
    if (order.status !== 'issue_reported') {
      throw new InstallationJobConflictError('Only a job with a reported issue can be resolved');
    }
    const next = outcome === 'cancel' ? 'cancelled' : order.preExceptionStatus;
    if (!next) throw new InstallationJobConflictError('This job has no status to resume');
    const moved = await actingAs(await this.platformActor(staff), () => moveJob(this.orders, order, next, now));
    await this.audit(staff, moved, 'system.installation.issue_resolved', `Issue on ${order.orderNumber} resolved: ${outcome}`, {
      outcome,
      note: text,
      status: moved.status,
    });
    const type = outcome === 'cancel' ? 'job_cancelled' : 'issue_resolved';
    await this.notifier.notify({ type, order: moved, stamp: now.toISOString() }, now);
    return { id: moved.id, jobNumber: moved.orderNumber, status: moved.status };
  }

  async updateDetails(accessToken: string, orderId: string, change: JobDetailsChange, now: Date = new Date()) {
    const staff = await this.staff(accessToken);
    const order = await this.order(orderId);
    if (TERMINAL_JOB_STATUSES.includes(order.status)) throw new InstallationJobClosedError();
    if (DETAILS_LOCKED_STATUSES.includes(order.status)) {
      throw new InstallationJobConflictError(`A job that is ${order.status} cannot be rescheduled or edited`);
    }
    const changed = changedDetails(change, order, now);
    const updated = afterDetailsChange(order, changed, now);
    const saved = await actingAs(await this.platformActor(staff),
      () => this.orders.saveDetails(updated, order.status, { clearReminder: isReschedule(order, changed) }));
    if (!saved) throw new InstallationJobConflictError(JOB_CHANGED_MESSAGE);
    await this.audit(staff, updated, 'system.installation.updated', `${order.orderNumber} details updated`, {
      fields: Object.keys(changed),
      status: updated.status,
    });
    await this.notifier.notify({ type: 'job_updated', order: updated, stamp: now.toISOString() }, now);
    return { id: updated.id, jobNumber: updated.orderNumber, status: updated.status };
  }

  private staff(accessToken: string): Promise<Staff> {
    return requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, accessToken, 'admin.installations.manage');
  }

  private async order(orderId: string): Promise<StoredInstallationOrder> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new InstallationJobNotFoundError();
    return order;
  }

  private async audit(
    staff: Staff,
    order: StoredInstallationOrder,
    action: string,
    summary: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID,
      service: 'auth',
      action,
      entityType: 'installation_order',
      entityId: order.id,
      summary,
      actorId: staff.id,
      actorRole: staff.role,
      actorEmail: staff.email,
      metadata: { orderTenantId: order.tenantId, ...metadata },
    });
  }
}
