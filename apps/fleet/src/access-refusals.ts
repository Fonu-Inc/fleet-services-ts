import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  VerifiedCallerAudience,
  featureGatedPermissions,
  hasNoTenantAccess,
  predefinedRole,
  type PermissionKey,
  type PermissionSource,
  type Refusal,
  type RefusalReporter,
  type RequestLike,
} from "@shared/access";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { SYSTEM_TENANT_ID } from "@shared/identity";

@Injectable()
export class FleetCallerAudience extends VerifiedCallerAudience {
  constructor(@Inject(AppConfigService) config: AppConfigService) {
    super(config, "fleet");
  }
}

/** Sends refusals to auth, which keeps the per-IP record automatic blocking counts. */
@Injectable()
export class FleetRefusalReporter implements RefusalReporter {
  private readonly logger = new Logger(FleetRefusalReporter.name);

  constructor(@Inject(EVENT_BUS) private readonly bus: EventBus) {}

  report(refusal: Refusal): void {
    this.bus
      .publish("tm.system.access.refused", {
        id: randomUUID(),
        type: "access.refused",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: SYSTEM_TENANT_ID,
        data: { service: "fleet", ...refusal },
      })
      .catch((error: Error) => this.logger.warn(`access_refused_publish_failed:${error.message}`));
  }
}

const FEATURE_GATED = featureGatedPermissions();

type FleetRequestUser = {
  portal?: string;
  role?: string;
  permissions?: readonly PermissionKey[];
  organizationType?: string | null;
  features?: readonly string[];
  service?: string;
};

/**
 * The caller's permissions as auth reported them for this request. A service
 * caller, or a user when auth could not be asked, holds the bundle of the
 * role fleet grants it.
 */
@Injectable()
export class FleetPermissions implements PermissionSource {
  async permissionsOf(req: RequestLike & { user?: FleetRequestUser }): Promise<readonly PermissionKey[] | null> {
    if (!req.user) return null;
    if (req.user.permissions) return req.user.permissions;
    if (await this.refusedOutright(req)) return [];
    const bundle = predefinedRole(req.user.role ?? "")?.permissions;
    if (!bundle) return null;
    // Auth could not be asked, so the features are unknown: nothing behind a feature is usable.
    if (!req.user.service && req.user.portal === "tenant") return bundle.filter((p) => !FEATURE_GATED.has(p));
    return bundle;
  }

  /** A tenant user whose features auth did not report has none: a flag nobody could read is not on. */
  async featuresOf(req: RequestLike & { user?: FleetRequestUser }): Promise<readonly string[] | null> {
    if (!req.user || req.user.service || req.user.portal !== "tenant") return null;
    return req.user.features ?? [];
  }

  /** Absent organisation type (auth not asked) is unknown, which refuses an owner operator. */
  async refusedOutright(req: RequestLike & { user?: FleetRequestUser }): Promise<boolean> {
    return !!req.user && !req.user.service && hasNoTenantAccess(req.user.role, req.user.organizationType);
  }
}
