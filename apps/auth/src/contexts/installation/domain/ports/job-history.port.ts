import { AsyncLocalStorage } from 'node:async_hooks';
import type { WaitlistAttentionReason } from '../assign-installer';
import type { InstallationOrderStatus } from '../installation-order';
import type { StoredInstallationOrder } from '../installation-order.repository';

export const JOB_HISTORY_STEPS = [
  'booked', 'asked', 'accepted', 'declined', 'no_one_left', 'picked', 'set_out', 'started', 'problem_reported',
  'resumed', 'overdue', 'rescheduled', 'returned', 'completed', 'cancelled',
] as const;
export type JobHistoryStep = (typeof JOB_HISTORY_STEPS)[number];

export type JobActorType = 'system' | 'installer' | 'partner' | 'platform';

/** A person changing a job by hand: a partner user, or FleetPro staff. */
export type JobActor = { type: 'partner' | 'platform'; id: string; name: string; partnerId?: string | null };

const acting = new AsyncLocalStorage<JobActor>();

/** Job changes made inside `work` are recorded as done by `actor`. */
export function actingAs<T>(actor: JobActor, work: () => Promise<T>): Promise<T> {
  return acting.run(actor, work);
}

export function currentJobActor(): JobActor | undefined {
  return acting.getStore();
}

export type SkippedInstaller = { installerId: string; name: string; why: 'busy' | 'full' | 'declined' };

export type StoredJobHistoryEntry = {
  id: string;
  orderId: string;
  step: JobHistoryStep;
  at: Date;
  installerId: string | null;
  installerName: string | null;
  actorType: JobActorType;
  actorPartnerId: string | null;
  actorId: string | null;
  actorName: string | null;
  reason: string | null;
  attentionReason: WaitlistAttentionReason | null;
  skipped: SkippedInstaller[];
};

export type HandPick = {
  order: StoredInstallationOrder;
  installerId: string;
  actor: JobActor;
  /** The statuses a pick may start from; anything else means the job moved since it was read. */
  from: readonly InstallationOrderStatus[];
  /** A device partner may pick only when the system has run out of installers. */
  onlyWhenNoOneLeft: boolean;
  maxActiveJobs: number;
  now: Date;
};

export type HandPickOutcome = 'picked' | 'not_allowed' | 'changed' | 'full' | 'conflict' | 'declined';

export interface JobHistory {
  /** Newest first. */
  list(orderId: string): Promise<StoredJobHistoryEntry[]>;
  /**
   * Records that nobody could be found, once per occurrence: nothing is written while the job's latest step is
   * already no_one_left, or once the job is no longer unassigned.
   */
  noOneLeft(orderId: string, reason: WaitlistAttentionReason, skipped: SkippedInstaller[]): Promise<boolean>;
  /** Unassigned jobs whose latest step is no_one_left: the only ones a partner may pick an installer for. */
  pickable(orderIds: string[]): Promise<Set<string>>;
  /** Puts the installer on the job and records who picked, in one transaction that rechecks every rule. */
  pick(pick: HandPick): Promise<HandPickOutcome>;
}

export const JOB_HISTORY = Symbol('JOB_HISTORY');
