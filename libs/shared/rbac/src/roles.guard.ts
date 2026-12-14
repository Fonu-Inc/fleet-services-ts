import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AppConfigService } from "@shared/config";
import { normalizeRole } from "./role";
import { ROLES_KEY } from "./roles.decorator";

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Inject(AppConfigService)
    private readonly config: AppConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    // Role checks only protect routes while the permission rule is log-only.
    if (this.config.permissionsEnforced) return true;

    const requiredRoles =
      this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ])?.map((role) => normalizeRole(role) ?? role) ?? [];

    if (requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    // Only the verified request.user counts; the x-user-role header is client-controlled.
    const role = normalizeRole(request.user?.role);

    if (!role) {
      throw new UnauthorizedException("Authentication is required for this route");
    }

    if (requiredRoles.includes(role)) {
      return true;
    }

    throw new ForbiddenException("Insufficient role for this route");
  }
}
