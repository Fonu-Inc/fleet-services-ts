import type { WaitlistAttentionReason } from '../assign-installer';
import type { InstallationOrderStatus } from '../installation-order';
import type { StoredInstallationOrder } from '../installation-order.repository';

export const JOB_HISTORY_STEPS = [
  'booked', 'asked', 'accepted', 'declined', 'no_one_left', 'picked', 'set_out', 'started', 'problem_reported',
  'resumed', 'overdue', 'rescheduled', 'returned', 'completed', 'cancelled',
] as const;
export type JobHistoryStep = (typeof JOB_HISTORY_STEPS)[number];

export type SkippedInstaller = { installerId: string; name: string; why: 'busy' | 'full' | 'declined' };

export type StoredJobHistoryEntry = {
  id: string;
  orderId: string;
  step: JobHistoryStep;
  at: Date;
  installerId: string | null;
  actorId: string | null;
  actorName: string | null;
  reason: string | null;
  attentionReason: WaitlistAttentionReason | null;
  skipped: SkippedInstaller[];
};

export type HandPick = {
  order: StoredInstallationOrder;
  installerId: string;
  actor: { id: string; name: string };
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
