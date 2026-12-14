import { Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { PermissionKey } from "./catalog";
import { PortalGuard } from "./portal.guard";
import {
  CALLER_AUDIENCE,
  PORTALS_KEY,
  routeNotFound,
  type Audience,
  type CallerAudienceResolver,
  type RequestLike,
} from "./portals";
import { FEATURE_KEY, REQUIREMENT_KEY, requirementMet, type Requirement } from "./requirements";

/** The permissions the caller holds right now, or null when none can be found. */
export interface PermissionSource {
  permissionsOf(req: RequestLike): Promise<readonly PermissionKey[] | null>;
  /** Callers who may use no route at all, refused whatever the enforcement mode. */
  refusedOutright?(req: RequestLike): Promise<boolean>;
  /** Callers whose account type is switched off: answered 401 so the portal's refresh fails and signs them out. */
  sessionEnded?(req: RequestLike): Promise<boolean>;
  /** Feature keys on for a tenant caller's organisation, empty when they cannot be read; null for callers features do not apply to (services, admin, installer). */
  featuresOf?(req: RequestLike): Promise<readonly string[] | null>;
}

export const PERMISSION_SOURCE = Symbol("PERMISSION_SOURCE");
export const PERMISSION_ENFORCEMENT = Symbol("PERMISSION_ENFORCEMENT");

/**
 * Every user-facing route needs a permission the user holds now; code checks permissions, never roles.
 * Public and service-only routes are outside it. Like the portal rule, it only records until enforced.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PERMISSION_SOURCE) private readonly source: PermissionSource,
    @Inject(PortalGuard) private readonly portals: PortalGuard,
    @Inject(CALLER_AUDIENCE) private readonly callers: CallerAudienceResolver,
    @Inject(PERMISSION_ENFORCEMENT) private readonly enforce: boolean,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const audiences = this.metadata<Audience[]>(context, PORTALS_KEY);
    if (!audiences || audiences.includes("public") || audiences.every((a) => a === "service")) return true;

    const req = context.switchToHttp().getRequest<RequestLike & { user?: { service?: string } }>();
    if (await this.source.sessionEnded?.(req)) {
      throw new UnauthorizedException({ message: "This account type is not available right now.", code: "account_type_disabled" });
    }
    if (await this.source.refusedOutright?.(req)) throw await this.refuseOutright(req);
    const feature = this.metadata<string>(context, FEATURE_KEY);
    if (feature && this.source.featuresOf) {
      const features = await this.source.featuresOf(req);
      if (features && !features.includes(feature)) throw await this.refuseOutright(req);
    }
    const requirement = this.metadata<Requirement>(context, REQUIREMENT_KEY);
    if (requirement && requirementMet(requirement, req.method, await this.source.permissionsOf(req))) {
      return true;
    }

    this.portals.refuse(req, await this.callers.resolve(req), requirement ? "missing_permission" : "undeclared_permission");
    if (this.enforce) throw routeNotFound(req);
    return true;
  }

  // Refused whatever the enforcement mode.
  private async refuseOutright(req: RequestLike): Promise<Error> {
    this.portals.refuse(req, await this.callers.resolve(req), "missing_permission");
    return routeNotFound(req);
  }

  private metadata<T>(context: ExecutionContext, key: string): T | undefined {
    return this.reflector.getAllAndOverride<T | undefined>(key, [context.getHandler(), context.getClass()]);
  }
}
