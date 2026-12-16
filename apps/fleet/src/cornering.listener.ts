import { Inject, Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { errorMessage, orFallback } from "@shared/errors";
import { busVerifier } from "./verified-bus-handler";
import { corneringFromEvent } from "./violations.domain";
import { ViolationsService } from "./violations.service";

/** Harsh turns tracking measured on the matched road; they replace the GPS-only cornering estimate. */
@Injectable()
export class CorneringListener implements OnApplicationBootstrap {
  private readonly logger = new Logger(CorneringListener.name);

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(ViolationsService) private readonly violations: ViolationsService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    await this.bus.subscribe("tm.*.vehicle.cornering.detected", busVerifier(this.config, this.logger)(async (envelope) => {
      const detection = corneringFromEvent(envelope.tenant_id, envelope.data, envelope.occurred_at);
      if (!detection) return;
      await orFallback(
        () => this.violations.onCorneringDetected(detection),
        undefined,
        (error) => this.logger.warn(`cornering_evaluation_failed:${detection.vehicleId}:${errorMessage(error)}`),
      );
    }), "cornering_rules");
  }
}
