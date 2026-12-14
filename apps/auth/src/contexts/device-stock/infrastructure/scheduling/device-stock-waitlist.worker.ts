import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { sweepSafely } from '@shared/observability';
import { DeviceStockWaitlistService } from '../../application/services/device-stock-waitlist.service';

@Injectable()
export class DeviceStockWaitlistWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceStockWaitlistWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(@Inject(DeviceStockWaitlistService) private readonly stock: DeviceStockWaitlistService) {}
  onApplicationBootstrap() {
    if (!this.stock.enabled) return;
    this.timer = setInterval(() => sweepSafely(this.logger, 'device_stock_waitlist', () => this.tick()), 30_000);
    this.timer.unref();
  }
  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.running) return;
    this.running = true;
    try { await this.stock.sweep(); }
    finally { this.running = false; }
  }
}
