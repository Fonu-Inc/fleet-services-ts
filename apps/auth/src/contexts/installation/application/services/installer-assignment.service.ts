import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { DEFAULT_MAX_ACTIVE_JOBS } from '@auth/installation/domain/installer';
import { chooseInstaller, skippedInstallers, waitlistAttention, type WaitlistAttentionReason } from '@auth/installation/domain/assign-installer';
import { JOB_HISTORY, type JobHistory } from '@auth/installation/domain/ports/job-history.port';
import { PARTNER_JOB_ALERTS, type PartnerJobAlerts } from '@auth/installation/domain/ports/partner-job-alerts.port';
import { INSTALLATION_SLOT_LABELS, assignOrder } from '@auth/installation/domain/installation-order';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredInstallationOrder,
  type StoredOfferRejection,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLER_REPOSITORY,
  type InstallerCandidate,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { tallyJobs } from '../use-cases/support/installer-admin.support';
import { INSTALLER_POOL, forPartner, type InstallerPool } from '@auth/installation/domain/ports/installer-pool.port';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';

export type Assignment = { order: StoredInstallationOrder; installer: StoredInstaller };

/**
 * Assigns one unassigned order to anyone but `excluded` (those who rejected it);
 * null when nobody can take it or another writer moved it.
 */
export type InstallerAssigner = (
  order: StoredInstallationOrder,
  now: Date,
  excluded?: ReadonlySet<string>,
) => Promise<Assignment | null>;

/** Who rejected each order. */
export function rejectersByOrder(rejections: StoredOfferRejection[]): Map<string, Set<string>> {
  const byOrder = new Map<string, Set<string>>();
  for (const { orderId, installerId } of rejections) {
    byOrder.set(orderId, (byOrder.get(orderId) ?? new Set()).add(installerId));
  }
  return byOrder;
}

const UNASSIGNED_REASON: Record<WaitlistAttentionReason, (state: string) => string> = {
  no_ready_installer: () => 'none of the installers it is routed to has finished signing up or verification.',
  no_installer_in_area: (state) => `no installer it is routed to covers ${state} with the skills the job needs.`,
  no_free_installer: () => 'every installer who could take it is at their job limit, offline, not working that day, or turned it down.',
};

/** Loads who can take work and how busy they are, once per booking or sweep. */
@Injectable()
export class InstallerAssignmentService {
  constructor(
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    // Optional only for direct construction in tests; Nest always supplies it.
    @Inject(AppConfigService) private readonly config?: AppConfigService,
    @Optional() @Inject(INSTALLER_POOL) private readonly pool?: InstallerPool,
    @Optional() @Inject(PlatformAlertPublisher) private readonly alerts?: PlatformAlertPublisher,
    @Optional() @Inject(JOB_HISTORY) private readonly history?: JobHistory,
    @Optional() @Inject(PARTNER_JOB_ALERTS) private readonly partnerAlerts?: PartnerJobAlerts,
  ) {}

  /**
   * The load read here only ranks candidates; the write rechecks capacity under
   * a lock, so concurrent bookings and sweeps on other pods cannot overfill anyone.
   */
  async assigner(): Promise<InstallerAssigner> {
    const { candidates, load, maxActiveJobs } = await this.snapshot();
    return async (order, now, excluded = new Set()) =>
      this.assign(order, now, await this.routed(candidates, order), load, maxActiveJobs, new Set(excluded));
  }

  /**
   * Tells platform staff about an order nobody can take, and why. Called where an
   * order first becomes stuck (booking, a rejection), never by the sweep, so it
   * is said once rather than every minute.
   */
  async reportUnassigned(order: StoredInstallationOrder, excluded: ReadonlySet<string> = new Set()): Promise<void> {
    if (!this.alerts) return;
    const { candidates, load, maxActiveJobs } = await this.snapshot();
    const reason = waitlistAttention(await this.routed(candidates, order), order, load, excluded, maxActiveJobs);
    if (!reason) return;
    const day = `${order.scheduledDate.toISOString().slice(0, 10)} (${INSTALLATION_SLOT_LABELS[order.timeSlot]})`;
    await this.alerts.raise({
      alertType: 'installation_issues',
      severity: 'high',
      subject: `Installation ${order.orderNumber} has no installer`,
      body: `${order.orderNumber} for ${day} could not be assigned: ${UNASSIGNED_REASON[reason](order.state)} Assign one from the installation waitlist.`,
      context: { orderId: order.id, orderNumber: order.orderNumber, tenantId: order.tenantId, reason },
    });
  }

  /** Active installers who may be offered jobs, each with the schedule their partner set. */
  private async candidates(): Promise<InstallerCandidate[]> {
    const active = await this.installers.findActive();
    return this.pool ? this.pool.eligible(active) : active;
  }

  private async snapshot() {
    const candidates = await this.candidates();
    const tallies = tallyJobs(await this.orders.countByInstaller(candidates.map((c) => c.id)));
    const load = new Map([...tallies].map(([id, tally]) => [id, tally.active]));
    const maxActiveJobs = this.config?.fleet.installerMaxScheduledJobs ?? DEFAULT_MAX_ACTIVE_JOBS;
    return { candidates, load, maxActiveJobs };
  }

  private async routed(candidates: InstallerCandidate[], order: StoredInstallationOrder) {
    return this.pool ? forPartner(candidates, await this.pool.partnerOfOrder(order.id)) : candidates;
  }

  /**
   * Tries candidates in pick order. One found full is ranked out for every order;
   * one who turned this order down, found only at the write, for this order alone.
   */
  private async assign(
    order: StoredInstallationOrder,
    now: Date,
    candidates: InstallerCandidate[],
    load: Map<string, number>,
    maxActiveJobs: number,
    excluded: Set<string>,
  ): Promise<Assignment | null> {
    const declined = new Set(excluded);
    let installer = chooseInstaller(candidates, order, load, excluded, maxActiveJobs);
    while (installer) {
      const assigned = assignOrder(order, installer.id, now);
      const outcome = await this.orders.assignIfRoom(assigned, maxActiveJobs);
      if (outcome === 'taken') return null;
      if (outcome === 'assigned') {
        load.set(installer.id, (load.get(installer.id) ?? 0) + 1);
        return { order: assigned, installer };
      }
      if (outcome === 'declined') declined.add(installer.id);
      if (outcome === 'declined' || outcome === 'conflict') excluded.add(installer.id);
      else load.set(installer.id, maxActiveJobs);
      installer = chooseInstaller(candidates, order, load, excluded, maxActiveJobs);
    }
    await this.noOneLeft(order, candidates, load, excluded, declined, maxActiveJobs);
    return null;
  }

  /** The history says once that the system ran out of installers, which is what lets a partner pick by hand. */
  private async noOneLeft(
    order: StoredInstallationOrder,
    candidates: InstallerCandidate[],
    load: Map<string, number>,
    excluded: Set<string>,
    declined: Set<string>,
    maxActiveJobs: number,
  ) {
    if (!this.history) return;
    const reason = waitlistAttention(candidates, order, load, excluded, maxActiveJobs) ?? 'no_free_installer';
    const skipped = skippedInstallers(candidates, order, load, declined, maxActiveJobs);
    if (!(await this.history.noOneLeft(order.id, reason, skipped))) return;
    await this.partnerAlerts?.send({
      kind: 'no_installer', orderId: order.id, orderNumber: order.orderNumber, title: 'No installer found',
      body: `The system could not find an installer for ${order.orderNumber}. You can pick one now.`, stamp: new Date().toISOString(),
    });
  }
}
