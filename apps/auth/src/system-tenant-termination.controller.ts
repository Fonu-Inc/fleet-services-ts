import {
  ConflictException,
  Body,
  Controller,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  Delete,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UserNotFoundError } from './contexts/auth/session';
import { DeleteSystemTenantUseCase, SystemTenantDeleteConflictError } from './delete-system-tenant.use-case';
import { SystemTenantDeleteResponse } from './dto/auth.schema';
import { TerminateTenantDto } from './dto/terminate-tenant.dto';
import {
  TenantAlreadyTerminatedError,
  TerminateSystemTenantUseCase,
} from './terminate-system-tenant.use-case';
import { TenantTerminationError } from './tenant-termination.repository';
import { SystemTenantNotFoundError } from './get-system-tenant.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

@ApiTags('System Tenants')
@Portals('admin')
@OnResource('admin.tenants')
@Controller('system/tenants')
export class SystemTenantTerminationController extends BaseAuthController {
  constructor(
    @Inject(DeleteSystemTenantUseCase) private readonly deleteSystemTenantUseCase: DeleteSystemTenantUseCase,
    @Inject(TerminateSystemTenantUseCase) private readonly terminateSystemTenantUseCase: TerminateSystemTenantUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Post(':tenantId/terminate')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Terminate a tenant',
    description:
      'Permanently ends a tenant. Irreversible: there is no reinstate. Requires a reason of at least 10 characters and the literal confirmation TERMINATE.',
  })
  @ApiOkResponse({ description: 'The tenant was terminated' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to terminate tenants' })
  @ApiBadRequestResponse({ description: 'Missing reason or confirmation' })
  @ApiConflictResponse({ description: 'The tenant has already been terminated' })
  async terminateSystemTenant(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: TerminateTenantDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.terminateSystemTenantUseCase.execute({
      accessToken,
      tenantId,
      reason: payload.reason,
      confirmation: payload.confirmation,
    }), [
      ...accessTokenRules,
      on(TenantAlreadyTerminatedError, (e) => new ConflictException(e.message)),
      on(TenantTerminationError, (e) => new BadRequestException(e.message)),
    ]);
  }

  @Delete(':tenantId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete system tenant',
    description:
      'Deletes a tenant shell only when no tenant user accounts or operational fleet records exist.',
  })
  @ApiOkResponse({ type: SystemTenantDeleteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to delete tenants',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiConflictResponse({
    description: 'Tenant cannot be deleted while it still owns platform data',
  })
  async deleteSystemTenant(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.deleteSystemTenantUseCase.execute(
        accessToken,
        tenantId,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.deleted',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Tenant deleted',
        metadata: {
          deleted: true,
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(SystemTenantDeleteConflictError, (e) => new ConflictException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }
}
