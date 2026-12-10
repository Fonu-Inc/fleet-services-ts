import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Put,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { ForbiddenError } from './contexts/auth/session';
import { AssignTenantSupportPartnerDto, SetSupportPartnerTenantsDto } from './dto/support-partners.dto';
import { NotEnterpriseCustomerError, SupportPartnerNotFoundError, SupportPartnersUseCases } from './support-partners.use-cases';

@ApiTags('System Support Partners')
@Portals('admin')
@OnResource('admin.tenants')
@Controller('system')
export class SystemSupportPartnersController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(SupportPartnersUseCases) private readonly partners: SupportPartnersUseCases,
  ) {
    super(activityLogService);
  }

  @Get('support-partners')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List customer support partners with how many customers each looks after' })
  @ApiOkResponse({ description: '{ status, data: { items: [{ id, name, email, accountStatus, tenantCount }], total } }' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not super admin, system admin or order management' })
  async list(@Headers('authorization') authorization?: string) {
    return this.run(authorization, async (token) => ({ status: true, message: 'success', data: await this.partners.list(token) }));
  }

  @Put('tenants/:tenantId/support-partner')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Assign, change or clear an enterprise customer's support partner" })
  @ApiOkResponse({ description: '{ status, data: { tenantId, partnerId } }' })
  @ApiBadRequestResponse({ description: 'The tenant is not an enterprise customer' })
  @ApiNotFoundResponse({ description: 'Support partner not found or disabled' })
  async assignTenant(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) body: AssignTenantSupportPartnerDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.run(authorization, async (token) => {
      const data = await this.partners.assignTenant(token, tenantId, body.partnerId ?? null);
      await this.tryRecordActivityFromAccessToken(token, {
        service: 'auth',
        action: 'system.tenant.support_partner_assigned',
        entityType: 'tenant',
        entityId: tenantId,
        summary: data.partnerId ? 'Support partner assigned' : 'Support partner removed',
        metadata: { partnerId: data.partnerId },
      });
      return { status: true, message: 'success', data };
    });
  }

  @Get('support-partners/:userId/tenants')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The customers a support partner looks after; a partner may read their own' })
  @ApiOkResponse({ description: '{ status, data: { partnerId, tenantIds } }' })
  @ApiNotFoundResponse({ description: 'Support partner not found' })
  async tenantsOf(@Param('userId') userId: string, @Headers('authorization') authorization?: string) {
    return this.run(authorization, async (token) => ({
      status: true,
      message: 'success',
      data: await this.partners.tenantsOf(token, userId),
    }));
  }

  @Put('support-partners/:userId/tenants')
  @ApiBearerAuth()
  @ApiOperation({ summary: "Replace a support partner's customers" })
  @ApiOkResponse({ description: '{ status, data: { partnerId, tenantIds } }' })
  @ApiBadRequestResponse({ description: 'A tenant is not an enterprise customer' })
  @ApiNotFoundResponse({ description: 'Support partner not found or disabled' })
  async setTenants(
    @Param('userId') userId: string,
    @Body(BodyOrDataPipe) body: SetSupportPartnerTenantsDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.run(authorization, async (token) => {
      const data = await this.partners.setTenants(token, userId, body.tenantIds);
      await this.tryRecordActivityFromAccessToken(token, {
        service: 'auth',
        action: 'system.support_partner.tenants_set',
        entityType: 'user',
        entityId: userId,
        summary: `Support partner now looks after ${data.tenantIds.length} customer(s)`,
        metadata: { tenantIds: data.tenantIds },
      });
      return { status: true, message: 'success', data };
    });
  }

  private async run<T>(authorization: string | undefined, work: (token: string) => Promise<T>): Promise<T> {
    const token = this.extractBearerToken(authorization);
    if (!token) throw new UnauthorizedException('Missing authorization');
    try {
      return await work(token);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
      if (error instanceof SupportPartnerNotFoundError) throw new NotFoundException(error.message);
      if (error instanceof NotEnterpriseCustomerError) throw new BadRequestException(error.message);
      throw error;
    }
  }
}
