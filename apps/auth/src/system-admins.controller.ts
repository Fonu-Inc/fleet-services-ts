import {
  ConflictException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  Patch,
  Delete,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { CancelSystemAdminInviteUseCase } from './cancel-system-admin-invite.use-case';
import {
  UpdateSystemAdminStatusUseCase,
  EmailTakenError,
  DeleteSystemAdminUseCase,
  ListSystemAdminsUseCase,
  UserNotFoundError,
  InviteNotFoundError,
  CreateSystemAdminUseCase,
} from './contexts/auth/session';
import { CreateSystemAdminInviteUseCase, InvalidStaffInviteRoleError } from './create-system-admin-invite.use-case';
import {
  OrganizationUserResponse,
  OrganizationUsersResponse,
  SystemAdminInvitesResponse,
  RemoveOrganizationUserResponse,
  SystemAdminInviteCancelResponse,
  SystemAdminInviteResponse,
} from './dto/auth.schema';
import { CreateSystemAdminInviteDto } from './dto/create-system-admin-invite.dto';
import { CreateSystemAdminDto } from './dto/create-system-admin.dto';
import { UpdateOrganizationUserStatusDto } from './dto/update-organization-user-status.dto';
import { Portals, OnResource, Requires } from '@shared/access';
import { ListSystemAdminInvitesUseCase } from './list-system-admin-invites.use-case';
import { ListMisplacedSystemAccountsUseCase } from './list-misplaced-system-accounts.use-case';
import { ResendSystemAdminInviteUseCase } from './resend-system-admin-invite.use-case';
import { InvalidSystemDeviceProvisioningError } from '@auth/device-catalog/domain/system-device-model.errors';
import { on, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system.shared';

const inviteNotFoundRules = [
  ...accessTokenRules,
  on(InviteNotFoundError, (e) => new NotFoundException(e.message)),
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemAdminsController extends BaseAuthController {
  constructor(
    @Inject(CreateSystemAdminUseCase) private readonly createSystemAdminUseCase: CreateSystemAdminUseCase,
    @Inject(CreateSystemAdminInviteUseCase) private readonly createSystemAdminInviteUseCase: CreateSystemAdminInviteUseCase,
    @Inject(CancelSystemAdminInviteUseCase) private readonly cancelSystemAdminInviteUseCase: CancelSystemAdminInviteUseCase,
    @Inject(ListSystemAdminsUseCase) private readonly listSystemAdminsUseCase: ListSystemAdminsUseCase,
    @Inject(UpdateSystemAdminStatusUseCase) private readonly updateSystemAdminStatusUseCase: UpdateSystemAdminStatusUseCase,
    @Inject(DeleteSystemAdminUseCase) private readonly deleteSystemAdminUseCase: DeleteSystemAdminUseCase,
    @Inject(ListSystemAdminInvitesUseCase) private readonly listSystemAdminInvitesUseCase: ListSystemAdminInvitesUseCase,
    @Inject(ListMisplacedSystemAccountsUseCase) private readonly listMisplacedSystemAccountsUseCase: ListMisplacedSystemAccountsUseCase,
    @Inject(ResendSystemAdminInviteUseCase) private readonly resendSystemAdminInviteUseCase: ResendSystemAdminInviteUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  /** Decode the bearer token and return the authenticated user's claims */

  @Requires('admin.staff.manage')
  @Post('admins')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create system admin',
    description:
      'Allows the single super admin to create additional system admin accounts using the shared system admin endpoint surface.',
  })
  @ApiCreatedResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to create admin accounts',
  })
  @ApiConflictResponse({
    description: 'An account with this email already exists',
  })
  async createSystemAdmin(
    @Body(BodyOrDataPipe) payload: CreateSystemAdminDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.createSystemAdminUseCase.execute({
        accessToken,
        fullName: payload.fullName,
        email: payload.email,
        password: payload.password,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.created',
        entityType: 'user',
        entityId: result.user.userId,
        summary: 'System admin account created',
        metadata: { email: result.user.email },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(InvalidSystemDeviceProvisioningError, (e) => new BadRequestException(e.message)),
      on(EmailTakenError, (e) => new ConflictException(e.message)),
    ]);
  }

  /** System admin or super admin creates a tenant onboarding record and bootstrap invite */

  @Requires('admin.staff.read')
  @Get('admins')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system admins',
    description:
      'Returns all system admin accounts through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: OrganizationUsersResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view admin accounts',
  })
  async listSystemAdmins(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemAdminsUseCase.execute(accessToken), userNotFoundRules);
  }

  /** Super admin suspends or reactivates a system admin account */

  @Requires('admin.staff.manage')
  @Patch('admins/:userId/status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system admin account status',
    description:
      'Allows the super admin to suspend or reactivate another system admin account through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to change admin account status',
  })
  @ApiNotFoundResponse({ description: 'Admin account not found' })
  async updateSystemAdminStatus(
    @Param('userId') userId: string,
    @Body(BodyOrDataPipe) payload: UpdateOrganizationUserStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateSystemAdminStatusUseCase.execute({
        accessToken,
        targetUserId: userId,
        accountStatus: payload.accountStatus,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action:
          payload.accountStatus === 'disabled'
            ? 'system.admin.disabled'
            : 'system.admin.reactivated',
        entityType: 'user',
        entityId: userId,
        summary:
          payload.accountStatus === 'disabled'
            ? 'System admin account suspended'
            : 'System admin account reactivated',
        metadata: {
          email: result.user.email,
          accountStatus: payload.accountStatus,
        },
      });
      return result;
    }, userNotFoundRules);
  }

  /** Super admin permanently deletes a system admin account */

  @Requires('admin.staff.manage')
  @Delete('admins/:userId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete system admin',
    description:
      'Allows the super admin to permanently delete another system admin account through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: RemoveOrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to delete admin accounts',
  })
  @ApiNotFoundResponse({ description: 'Admin account not found' })
  async deleteSystemAdmin(
    @Param('userId') userId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.deleteSystemAdminUseCase.execute({
        accessToken,
        targetUserId: userId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.deleted',
        entityType: 'user',
        entityId: userId,
        summary: 'System admin account deleted',
        metadata: {
          email: result.email,
          deleted: true,
        },
      });
      return result;
    }, userNotFoundRules);
  }

  @Requires('admin.staff.read')
  @Get('admin-invites')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system admin invites',
    description:
      'Returns active pending system admin invites for the super admin surface.',
  })
  @ApiOkResponse({ type: SystemAdminInvitesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system admin invites',
  })
  async listSystemAdminInvites(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemAdminInvitesUseCase.execute(accessToken), userNotFoundRules);
  }

  @Requires('admin.governance.read')
  @Get('misplaced-system-accounts')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system-role accounts outside the system tenant',
    description:
      'Accounts holding a system role inside a customer tenant, for governance review. Nothing is changed.',
  })
  @ApiOkResponse({ description: 'Accounts returned' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not a system admin' })
  async listMisplacedSystemAccounts(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listMisplacedSystemAccountsUseCase.execute(accessToken), userNotFoundRules);
  }

  @Requires('admin.staff.manage')
  @Post('admin-invites')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create system admin invite',
    description:
      'Creates and sends a pending invite for a new system admin account.',
  })
  @ApiCreatedResponse({ type: SystemAdminInviteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to invite system admins',
  })
  @ApiConflictResponse({
    description: 'An account or pending invite with this email already exists',
  })
  async createSystemAdminInvite(
    @Body(BodyOrDataPipe) payload: CreateSystemAdminInviteDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.createSystemAdminInviteUseCase.execute({
        accessToken,
        email: payload.email,
        role: payload.role,
        fullName: payload.fullName,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invited',
        entityType: 'invite',
        entityId: result.data.id,
        summary: 'System admin invitation sent',
        metadata: {
          email: result.data.email,
          role: result.data.role,
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(EmailTakenError, (e) => new ConflictException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidStaffInviteRoleError, (e) => new BadRequestException(e.message)),
    ]);
  }

  @Requires('admin.staff.manage')
  @Post('admin-invites/:inviteId/resend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Resend system admin invite',
    description:
      'Resends a pending system admin invite and rotates the invite token.',
  })
  @ApiOkResponse({ type: SystemAdminInviteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to resend system admin invites',
  })
  @ApiNotFoundResponse({ description: 'System admin invite not found' })
  async resendSystemAdminInvite(
    @Param('inviteId') inviteId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.resendSystemAdminInviteUseCase.execute({
        accessToken,
        inviteId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invite.resent',
        entityType: 'invite',
        entityId: inviteId,
        summary: 'System admin invitation resent',
        metadata: {
          email: result.data.email,
          role: result.data.role,
        },
      });
      return result;
    }, inviteNotFoundRules);
  }

  @Requires('admin.staff.manage')
  @Delete('admin-invites/:inviteId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cancel system admin invite',
    description:
      'Cancels a pending system admin invite so the recipient can no longer join using that link.',
  })
  @ApiOkResponse({ type: SystemAdminInviteCancelResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to cancel system admin invites',
  })
  @ApiNotFoundResponse({ description: 'System admin invite not found' })
  async cancelSystemAdminInvite(
    @Param('inviteId') inviteId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.cancelSystemAdminInviteUseCase.execute(
        accessToken,
        inviteId,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invite.cancelled',
        entityType: 'invite',
        entityId: inviteId,
        summary: 'System admin invitation cancelled',
        metadata: {
          email: result.data.email,
        },
      });
      return result;
    }, inviteNotFoundRules);
  }
}
