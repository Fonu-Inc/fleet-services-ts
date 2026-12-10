import { Injectable, NotFoundException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { OWNER_OPERATOR_ORGANISATION_TYPE, Role } from "@shared/rbac";

type RequestUser = { role?: string; service?: string; organizationType?: string | null };

/** An owner operator brought into someone else's organisation, limited to their own vehicles. */
export function isGuestOwnerOperatorUser(user: RequestUser | undefined): boolean {
  if (user?.role !== Role.OWNER_OPERATOR || user.service) return false;
  return user.organizationType !== OWNER_OPERATOR_ORGANISATION_TYPE;
}

/** Hides a route from guest owner operators as if it did not exist. Installers fit devices, not tenants. */
@Injectable()
export class NotForGuestOwnerOperatorsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: RequestUser; method?: string; originalUrl?: string }>();
    if (isGuestOwnerOperatorUser(req.user)) throw new NotFoundException(`Cannot ${req.method} ${req.originalUrl}`);
    return true;
  }
}
