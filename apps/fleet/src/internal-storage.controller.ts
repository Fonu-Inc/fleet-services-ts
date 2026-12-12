import { Controller, Get, Inject, Req, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { OnResource, Portals } from "@shared/access";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Role, Roles, RolesGuard, SkipTenantScope } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import { StorageUsageService } from "./storage-usage.service";

/**
 * Fleet's stored files per category, for auth's storage screen and quota
 * total. Auth asks rather than reading fleet's tables.
 */
@ApiExcludeController()
@Portals("service")
@OnResource("tenant.organization")
@SkipTenantScope()
@Controller("internal/storage-usage")
@UseGuards(RolesGuard)
export class InternalStorageController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(StorageUsageService) private readonly storageUsage: StorageUsageService,
  ) {
    super(auditLog, bus);
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  async usage(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    return { status: true, message: "success", data: { categories: await this.storageUsage.forTenant(tenantId) } };
  }
}
