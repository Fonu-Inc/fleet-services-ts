import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Public } from "@shared/rbac";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { attempt } from "@shared/errors";

@Controller()
@Public()
export class ReadinessController {
  constructor(
    @Inject(EVENT_BUS) private readonly eventBus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  @Get("health/ready")
  async ready(): Promise<{ ready: true; checks: Record<string, string> }> {
    const checks: Record<string, string> = {};
    let ok = true;

    const db = await attempt(async () => {
      const orm = await getFleetOrm(this.config.db);
      await Promise.race([
        orm.em.getConnection().execute("select 1"),
        new Promise((_, reject) => setTimeout(() => reject(new Error("db check timed out")), 2000).unref()),
      ]);
    });
    checks.postgres = db.ok ? "up" : "down";
    if (!db.ok) ok = false;

    const natsReady = await this.eventBus.isReady();
    checks.nats = natsReady ? "up" : "down";
    if (!natsReady) ok = false;

    if (!ok) {
      throw new ServiceUnavailableException({ ready: false, checks });
    }
    return { ready: true, checks };
  }
}
