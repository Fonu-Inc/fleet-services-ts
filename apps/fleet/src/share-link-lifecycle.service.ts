import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import {
  SHARE_LINK_REPOSITORY,
  type ShareLinkRepository,
} from "./contexts/fleet/tracking/domain/share-link.repository";
import { busVerifier } from "./verified-bus-handler";
import { errorMessage, orFallback } from "@shared/errors";

type JobStatusChangedEvent = {
  job_id?: string;
  new_status?: string;
};

/** A job that has ended, whichever way it ended. */
const TERMINAL_JOB_STATUSES = ["delivered", "cancelled"];

/** Deleted this long after expiry, once nobody could still be looking at it. */
const REAP_AFTER_HOURS = 24;

const REAP_BATCH = 200;

/**
 * Ends a share link when the job it follows ends, and clears it out later.
 *
 * A customer's link is scoped to a delivery. Leaving it live after the truck
 * has moved on to somebody else's freight keeps showing them a vehicle they no
 * longer have any business watching, which is why revocation is driven by the
 * job rather than left to the expiry clock.
 */
@Injectable()
export class ShareLinkLifecycleService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ShareLinkLifecycleService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(SHARE_LINK_REPOSITORY) private readonly links: ShareLinkRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.bus.subscribe("tm.*.job.status.changed", busVerifier(this.config, this.logger)(async (event) => {
      await this.revokeIfJobEnded(event.tenant_id, event.data as JobStatusChangedEvent);
    }), "share_link_lifecycle");

    // Hourly rather than on the tracking sweep's cadence: this is cleanup, and
    // an expired link is already refused whether or not the row is still there.
    this.timer = setInterval(() => void this.reap(), 60 * 60 * 1000);
    this.timer.unref?.();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async revokeIfJobEnded(tenantId: string, payload: JobStatusChangedEvent): Promise<number> {
    const jobId = payload?.job_id?.trim();
    const status = payload?.new_status?.trim().toLowerCase();
    if (!tenantId || !jobId || !status || !TERMINAL_JOB_STATUSES.includes(status)) return 0;

    return orFallback(async () => {
      const revoked = await this.links.revokeForJob(tenantId, jobId, new Date());
      if (revoked > 0) this.logger.log(`share_links_revoked:${jobId}:${revoked}`);
      return revoked;
    }, 0, (error) => this.logger.warn(`share_link_revoke_failed:${jobId}:${errorMessage(error)}`));
  }

  /**
   * Deletes links whose window closed a day ago.
   *
   * A job that is never marked delivered would otherwise leave its row behind
   * for good. Kept for a day past expiry so a customer who opens a stale link
   * still gets "no longer available" rather than a bare not-found.
   */
  async reap(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - REAP_AFTER_HOURS * 60 * 60 * 1000);

    return orFallback(async () => {
      const expired = await this.links.findExpired(cutoff, REAP_BATCH);
      for (const link of expired) await this.links.deleteById(link.id);
      if (expired.length > 0) this.logger.log(`share_links_reaped:${expired.length}`);
      return expired.length;
    }, 0, (error) => this.logger.warn(`share_link_reap_failed:${errorMessage(error)}`));
  }
}
