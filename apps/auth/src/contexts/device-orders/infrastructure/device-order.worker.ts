import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { sweepSafely } from '@shared/observability';
import { DeviceOrderService } from '../application/device-order.service';
import { DeviceOrderRepository } from './device-order.repository';

/** Expires orders whose time ran out and asks the provider about late callbacks. Each order is locked on its own, so every pod may run it. */
@Injectable()
export class DeviceOrderWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceOrderWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    @Inject(DeviceOrderService) private readonly orders: DeviceOrderService,
    @Inject(DeviceOrderRepository) private readonly repo: DeviceOrderRepository,
  ) {}
  onApplicationBootstrap() {
    if (!this.repo.enabled) return;
    this.timer = setInterval(() => sweepSafely(this.logger, 'device_orders', () => this.tick()), 30_000);
    this.timer.unref();
  }
  onApplicationShutdown() { if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.orders.expireDue();
      await this.orders.checkProviders();
    } finally { this.running = false; }
  }
}
