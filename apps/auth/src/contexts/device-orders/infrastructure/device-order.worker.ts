import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { sweepSafely } from '@shared/observability';
import { DeviceOrderService } from '../application/device-order.service';
import { DeviceOrderFulfilment } from '../application/device-order-fulfilment';
import { DeviceOrderWaitlist } from '../application/device-order-waitlist';
import { DeviceOrderRepository } from './device-order.repository';

/** Expires orders whose time ran out, asks the provider about late callbacks and finishes unfinished handovers and tells waiting customers about freed stock. Each order is locked on its own, so every pod may run it. */
@Injectable()
export class DeviceOrderWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceOrderWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    @Inject(DeviceOrderService) private readonly orders: DeviceOrderService,
    @Inject(DeviceOrderRepository) private readonly repo: DeviceOrderRepository,
    @Inject(DeviceOrderFulfilment) private readonly fulfilment: DeviceOrderFulfilment,
    @Inject(DeviceOrderWaitlist) private readonly waitlist: DeviceOrderWaitlist,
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
      await this.fulfilment.handOverDue();
      await this.waitlist.notifyDue();
    } finally { this.running = false; }
  }
}
