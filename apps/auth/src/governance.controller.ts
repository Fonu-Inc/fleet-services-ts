import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';
import { bearerToken } from './billing-controller.support';
import { ForbiddenError } from './contexts/auth/session';
import { ScheduleRemovalDto, StaffRoleDto } from './dto/governance.dto';
import {
  GovernanceUseCases,
  InvalidRemovalError,
  RemovalNotCancellableError,
  RemovalNotFoundError,
} from './governance.use-cases';
import type { PermissionRemovalStatus } from './permission-removal.repository';

const governanceRules = [
  on(InvalidRemovalError, (e) => new BadRequestException(e.message)),
  on(RemovalNotFoundError, (e) => new NotFoundException(e.message)),
  on(RemovalNotCancellableError, (e) => new ConflictException(e.message)),
  on(ForbiddenError, () => new ForbiddenException()),
];

const mapped = <T>(work: () => Promise<T>): Promise<T> => rethrowAs(work, governanceRules);

const ok = (data: unknown, message = 'success') => ({ status: true, message, data });

@ApiTags('System governance')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/governance')
export class GovernanceController {
  constructor(@Inject(GovernanceUseCases) private readonly governance: GovernanceUseCases) {}

  @Get('tenants/:tenantId')
  @Requires('admin.governance.read')
  @ApiOperation({ summary: "A tenant's roles, what each grants, who holds them, and its removals" })
  async review(@Param('tenantId') tenantId: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.governance.review(bearerToken(authorization), tenantId)));
  }

  @Get('removals')
  @Requires('admin.governance.read')
  @ApiOperation({ summary: 'Scheduled, applied and cancelled permission removals' })
  async list(
    @Query('tenantId') tenantId?: string,
    @Query('status') status?: PermissionRemovalStatus,
    @Headers('authorization') authorization?: string,
  ) {
    return ok(await mapped(() => this.governance.list(bearerToken(authorization), { tenantId, status })));
  }

  @Post('removals')
  @Requires('admin.governance.manage')
  @ApiOperation({ summary: 'Schedule a permission removal from a tenant, effective on a future date' })
  async schedule(@Body() body: ScheduleRemovalDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.governance.schedule(bearerToken(authorization), body)), 'Removal scheduled');
  }

  @Post('removals/:removalId/cancel')
  @Requires('admin.governance.manage')
  @ApiOperation({ summary: 'Cancel a removal that has not taken effect yet' })
  async cancel(@Param('removalId') removalId: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.governance.cancel(bearerToken(authorization), removalId)), 'Removal cancelled');
  }
}

@ApiTags('System governance')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/admins')
export class StaffRolesController {
  constructor(@Inject(GovernanceUseCases) private readonly governance: GovernanceUseCases) {}

  @Patch(':userId/role')
  @Requires('admin.staff.manage')
  @ApiOperation({ summary: "Change a staff member's role; the changer must hold everything it grants" })
  async setRole(@Param('userId') userId: string, @Body() body: StaffRoleDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.governance.setStaffRole(bearerToken(authorization), userId, body.role)), 'Role changed');
  }
}
