import { Inject, Injectable } from '@nestjs/common';
import { TokenBucketRateLimiter } from '@shared/http';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { InstallationOrderStatus } from '@auth/installation/domain/installation-order';
import { INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository } from '@auth/installation/domain/installation-order.repository';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import { InstallationJobConflictError } from '@auth/installation/domain/installation-job.errors';
import {
  NoDrivingRouteError,
  ROAD_ROUTER,
  RouteLimitError,
  type DrivingRoute,
  type RoadRouter,
  type RouteStart,
} from '@auth/installation/domain/ports/road-router.port';
import { installerJob } from './support/current-installer';

const ROUTE_STATUSES: readonly InstallationOrderStatus[] = ['scheduled', 'overdue', 'en_route', 'in_progress'];

/** The installer's position is used for this one answer: never stored, never logged. */
@Injectable()
export class InstallerJobRouteUseCase {
  // shortcut: counted per copy of the service, move to SharedWindowLimit if routing load ever matters.
  private readonly limiter = new TokenBucketRateLimiter(0.1, 6);

  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(ROAD_ROUTER) private readonly roads: RoadRouter,
  ) {}

  async execute(accessToken: string, jobId: string, from: RouteStart): Promise<DrivingRoute> {
    const { installer, order } = await installerJob({ tokens: this.tokens, installers: this.installers, orders: this.orders }, accessToken, jobId);
    if (!ROUTE_STATUSES.includes(order.status)) {
      throw new InstallationJobConflictError(`A job that is ${order.status} has no driving route`);
    }
    if (order.latitude == null || order.longitude == null) {
      throw new NoDrivingRouteError('This job has no map position', 'job_position_missing');
    }
    if (!this.limiter.consume(installer.id)) throw new RouteLimitError(this.limiter.retryAfter(installer.id));
    return this.roads.drive(from, { latitude: order.latitude, longitude: order.longitude });
  }
}
