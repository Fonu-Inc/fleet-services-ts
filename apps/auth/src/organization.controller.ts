import { rethrowDuplicateIdentity } from './organization-name-conflict';
import {
  ForbiddenException,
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
  UnauthorizedException,
  Query,
  Delete,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiOperation,
  ApiQuery,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  ListOrganizationUsersUseCase,
  RemoveOrganizationUserUseCase,
  UpdateOrganizationSettingsUseCase,
  GetOrganizationSettingsUseCase,
  UpdateOrganizationUserStatusUseCase,
  UserNotFoundError,
  ForbiddenError,
  UpdateOrganizationUserUseCase,
  InvalidSettingsError,
  ResendPendingInviteUseCase,
  InviteNotFoundError,
  RevokePendingInviteUseCase,
  UpdatePendingInviteUseCase,
} from './contexts/auth/session';
import {
  OrganizationSettingsResponse,
  OrganizationUsersResponse,
  InviteActionResponse,
  RemoveOrganizationUserResponse,
  OrganizationUserResponse,
  PendingInviteActionResponse,
} from './dto/auth.schema';
import { ResendInviteDto } from './dto/resend-invite.dto';
import { UpdateOrganizationSettingsDto } from './dto/update-organization-settings.dto';
import { UpdateOrganizationUserStatusDto } from './dto/update-organization-user-status.dto';
import { UpdateOrganizationUserDto } from './dto/update-organization-user.dto';
import { UpdatePendingInviteDto } from './dto/update-pending-invite.dto';
import { Portals, OnResource, SignedIn } from '@shared/access';

@ApiTags('Organization')
@Portals('tenant')
@OnResource('tenant.organization')
@Controller('organization')
export class OrganizationController extends BaseAuthController {
  constructor(
    @Inject(ListOrganizationUsersUseCase) private readonly listOrganizationUsersUseCase: ListOrganizationUsersUseCase,
    @Inject(UpdateOrganizationUserUseCase) private readonly updateOrganizationUserUseCase: UpdateOrganizationUserUseCase,
    @Inject(UpdateOrganizationUserStatusUseCase) private readonly updateOrganizationUserStatusUseCase: UpdateOrganizationUserStatusUseCase,
    @Inject(GetOrganizationSettingsUseCase) private readonly getOrganizationSettingsUseCase: GetOrganizationSettingsUseCase,
    @Inject(UpdateOrganizationSettingsUseCase) private readonly updateOrganizationSettingsUseCase: UpdateOrganizationSettingsUseCase,
    @Inject(ResendPendingInviteUseCase) private readonly resendPendingInviteUseCase: ResendPendingInviteUseCase,
    @Inject(RemoveOrganizationUserUseCase) private readonly removeOrganizationUserUseCase: RemoveOrganizationUserUseCase,
    @Inject(RevokePendingInviteUseCase) private readonly revokePendingInviteUseCase: RevokePendingInviteUseCase,
    @Inject(UpdatePendingInviteUseCase) private readonly updatePendingInviteUseCase: UpdatePendingInviteUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Post('invites/resend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Resend pending invite',
    description:
      'Enterprise admin action: reissue an invite email for a still-pending tenant invite.',
  })
  @ApiCreatedResponse({ type: InviteActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'Pending invite not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to resend invites',
  })
  async resendInvite(
    @Body(BodyOrDataPipe) payload: ResendInviteDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.resendPendingInviteUseCase.execute({
        accessToken,
        email: payload.email,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.invite.resent',
        entityType: 'invite',
        entityId: payload.email,
        summary: 'Pending organization invite resent',
        metadata: { email: payload.email },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InviteNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Patch('invites/:inviteId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change a pending invite',
    description:
      'Changes the role a still-pending invite grants. The link already sent keeps working and registers with the new role.',
  })
  @ApiOkResponse({ type: PendingInviteActionResponse })
  @ApiBadRequestResponse({ description: 'role is not an invitable role' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'No pending invite with this id in your organisation' })
  @ApiForbiddenResponse({ description: 'Caller may not invite users, or may not grant this role' })
  async updatePendingInvite(
    @Param('inviteId') inviteId: string,
    @Body(BodyOrDataPipe) payload: UpdatePendingInviteDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updatePendingInviteUseCase.execute({ accessToken, inviteId, role: payload.role });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.invite.updated',
        entityType: 'invite',
        entityId: inviteId,
        summary: `Pending invite for ${result.email} changed to ${result.role}`,
        metadata: { email: result.email, role: result.role, previousRole: result.previousRole },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InviteNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Delete('invites/:inviteId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke a pending invite',
    description:
      'Withdraws a still-pending invite. Its link stops working at once: validating or registering with it answers not found.',
  })
  @ApiOkResponse({ type: PendingInviteActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'No pending invite with this id in your organisation' })
  @ApiForbiddenResponse({ description: 'Caller may not manage invites' })
  async revokePendingInvite(
    @Param('inviteId') inviteId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.revokePendingInviteUseCase.execute({ accessToken, inviteId });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.invite.revoked',
        entityType: 'invite',
        entityId: inviteId,
        summary: `Pending invite for ${result.email} revoked`,
        metadata: { email: result.email, role: result.role },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InviteNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Validate an invite token (called when user clicks the invite link) */

  @Get('users')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List organization users',
    description: "Admin user management: fetch users and pending invitations for the caller's tenant.",
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, description: 'active (enabled account) | inactive (disabled account) | invited' })
  @ApiOkResponse({ type: OrganizationUsersResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to read users' })
  async listOrganizationUsers(
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('status') status?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.listOrganizationUsersUseCase.execute(accessToken, { search, role, status });
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      throw error;
    }
  }

  /** Admin-only update of another tenant user's profile details */

  @Patch('users/:userId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update organization user profile',
    description:
      "Admin user management: update another user's profile/contact details within the current tenant.",
  })
  @ApiOkResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to update users',
  })
  async updateOrganizationUser(
    @Param('userId') userId: string,
    @Body(BodyOrDataPipe) payload: UpdateOrganizationUserDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updateOrganizationUserUseCase.execute({
        accessToken,
        targetUserId: userId,
        fullName: payload.fullName,
        phoneNumber: payload.phoneNumber,
        address: payload.address,
        profilePictureUrl: payload.profilePictureUrl,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.user.updated',
        entityType: 'user',
        entityId: userId,
        summary: 'Organization user profile updated',
        metadata: {
          fullName: payload.fullName,
          phoneNumber: payload.phoneNumber,
          address: payload.address,
          profilePictureUrl: payload.profilePictureUrl,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Enterprise-admin-only disabling or re-enabling of a tenant user */

  @Patch('users/:userId/status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update organization user account status',
    description:
      'Enterprise admin action: enable or disable a user account within the current tenant. Disabling revokes active sessions immediately.',
  })
  @ApiOkResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to change account status',
  })
  async updateOrganizationUserStatus(
    @Param('userId') userId: string,
    @Body(BodyOrDataPipe) payload: UpdateOrganizationUserStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updateOrganizationUserStatusUseCase.execute({
        accessToken,
        targetUserId: userId,
        accountStatus: payload.accountStatus,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.user.account_status_changed',
        entityType: 'user',
        entityId: userId,
        summary: `Organization user account ${payload.accountStatus}`,
        metadata: { accountStatus: payload.accountStatus },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Admin-only removal of a tenant user */

  @Delete('users/:userId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Remove organization user',
    description:
      'Admin user management: remove a user from the current tenant and revoke their sessions.',
  })
  @ApiOkResponse({ type: RemoveOrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to remove users',
  })
  async removeOrganizationUser(
    @Param('userId') userId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.removeOrganizationUserUseCase.execute({
        accessToken,
        targetUserId: userId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.user.removed',
        entityType: 'user',
        entityId: userId,
        summary: 'Organization user removed',
        metadata: { email: result.email },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Gets organization-level settings for the caller's tenant (read-only for authenticated tenant users). */

  @SignedIn()
  @Get('settings')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get organization settings',
    description:
      'Epic B (US-B04): retrieve tenant-level branding/default settings for the current tenant.',
  })
  @ApiOkResponse({ type: OrganizationSettingsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  async getOrganizationSettings(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.getOrganizationSettingsUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Patch('settings')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update organization settings',
    description:
      'Epic B (US-B04): update tenant-level branding/default settings.',
  })
  @ApiOkResponse({ type: OrganizationSettingsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not an enterprise admin' })
  @ApiBadRequestResponse({ description: 'Invalid settings payload' })
  @ApiConflictResponse({ description: 'An organisation with this name already exists: { message, claimTypes }' })
  async updateOrganizationSettings(
    @Body(BodyOrDataPipe) payload: UpdateOrganizationSettingsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updateOrganizationSettingsUseCase.execute({
        accessToken,
        branding: payload.branding,
        defaults: payload.defaults,
        security: payload.security,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.settings.updated',
        entityType: 'organization',
        entityId: 'settings',
        summary: 'Organization settings updated',
        metadata: {
          branding: payload.branding,
          defaults: payload.defaults,
          security: payload.security,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof InvalidSettingsError)
        throw new BadRequestException(error.message);
      rethrowDuplicateIdentity(error);
      throw error;
    }
  }
}
