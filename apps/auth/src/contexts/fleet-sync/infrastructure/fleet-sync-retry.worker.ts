import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { sweepSafely } from '@shared/observability';
import { FleetSyncRetries } from './fleet-sync-retries';

@Injectable()
export class FleetSyncRetryWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(FleetSyncRetryWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(@Inject(FleetSyncRetries) private readonly retries: FleetSyncRetries) {}
  onApplicationBootstrap() {
    if (!this.retries.enabled) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }
  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.running) return;
    this.running = true;
    try { await sweepSafely(this.logger, 'fleet_sync_retries', () => this.retries.sweep()); }
    finally { this.running = false; }
  }
}
