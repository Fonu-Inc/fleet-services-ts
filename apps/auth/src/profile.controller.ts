import { UniqueConstraintViolationException } from '@mikro-orm/core';
import {
  ConflictException,
  ForbiddenException,
  Body,
  Controller,
  Get,
  NotFoundException,
  BadRequestException,
  Inject,
  Headers,
  Patch,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  GetNotificationPreferencesUseCase,
  UpdateDispatcherPreferencesUseCase,
  UpdateNotificationPreferencesUseCase,
  UpdateProfileUseCase,
  UserNotFoundError,
  ForbiddenError,
  GetProfileUseCase,
  InvalidSettingsError,
  GetDispatcherPreferencesUseCase,
  ChangePasswordUseCase,
  IncorrectCurrentPasswordError,
} from './contexts/auth/session';
import { ChangePasswordDto } from './dto/change-password.dto';
import { AuthResponse, DispatcherPreferencesResponse, NotificationPreferencesResponse, ProfileResponse } from './dto/auth.schema';
import { UpdateDispatcherPreferencesDto } from './dto/update-dispatcher-preferences.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { DRIVING_INSIGHTS_FREQUENCIES } from './contexts/auth/session/domain/ports/user-repository.port';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Portals, Requires, SignedIn } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const userNotFoundRules = [
  ...accessTokenRules,
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

/** Owner operators sign in with their number, so no two of them may hold the same one. */
const phoneTakenRule = on(UniqueConstraintViolationException, (e) =>
  e.message.includes('auth_users_sign_in_phone_unique')
    ? new ConflictException('This phone number is already used by another account')
    : e);

@ApiTags('Profile')
@Portals('tenant')
@SignedIn()
@Controller('profile')
export class ProfileController extends BaseAuthController {
  constructor(
    @Inject(GetProfileUseCase) private readonly getProfileUseCase: GetProfileUseCase,
    @Inject(UpdateProfileUseCase) private readonly updateProfileUseCase: UpdateProfileUseCase,
    @Inject(GetNotificationPreferencesUseCase) private readonly getNotificationPreferencesUseCase: GetNotificationPreferencesUseCase,
    @Inject(UpdateNotificationPreferencesUseCase) private readonly updateNotificationPreferencesUseCase: UpdateNotificationPreferencesUseCase,
    @Inject(GetDispatcherPreferencesUseCase) private readonly getDispatcherPreferencesUseCase: GetDispatcherPreferencesUseCase,
    @Inject(UpdateDispatcherPreferencesUseCase) private readonly updateDispatcherPreferencesUseCase: UpdateDispatcherPreferencesUseCase,
    @Inject(ChangePasswordUseCase) private readonly changePasswordUseCase: ChangePasswordUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get current user profile',
    description:
      'Epic B (US-B01): view authenticated user name/contact details.',
  })
  @ApiOkResponse({ type: ProfileResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted' })
  async getProfile(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getProfileUseCase.execute(accessToken), userNotFoundRules);
  }

  /** Updates current authenticated user's name/contact details */

  @Patch()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update current user profile',
    description:
      'Epic B (US-B01): edit authenticated user name/contact details.',
  })
  @ApiOkResponse({ type: ProfileResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted' })
  async updateProfile(
    @Body(BodyOrDataPipe) payload: UpdateProfileDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateProfileUseCase.execute({
        accessToken,
        fullName: payload.fullName,
        phoneNumber: payload.phoneNumber,
        address: payload.address,
        profilePictureUrl: payload.profilePictureUrl,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'profile.updated',
        entityType: 'user',
        entityId: 'self',
        summary: 'User profile updated',
        metadata: {
          fullName: payload.fullName,
          phoneNumber: payload.phoneNumber,
          address: payload.address,
          profilePictureUrl: payload.profilePictureUrl,
        },
      });
      return result;
    }, [...userNotFoundRules, phoneTakenRule]);
  }

  @Post('change-password')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change my password',
    description:
      'Checks the current password, sets the new one (at least 8 characters, as at sign-up), ends every session of this user, this one included, and returns a new token pair.',
  })
  @ApiOkResponse({ type: AuthResponse })
  @ApiBadRequestResponse({
    description: 'Wrong current password (field currentPassword), a new password equal to the current one (field newPassword), or a body that fails validation',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'System accounts use their own route' })
  async changePassword(
    @Body(BodyOrDataPipe) payload: ChangePasswordDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const session = await this.changePasswordUseCase.execute({
        accessToken,
        currentPassword: payload.currentPassword,
        newPassword: payload.newPassword,
      });
      await this.tryRecordActivityFromAccessToken(session.accessToken, {
        service: 'auth',
        action: 'profile.password.changed',
        entityType: 'user',
        entityId: session.user.id,
        summary: 'Password changed; other sessions signed out',
        metadata: { email: session.user.email },
      });
      return session;
    }, [
      ...userNotFoundRules,
      // 400, not 401: a 401 would send the client into a token refresh and retry.
      on(IncorrectCurrentPasswordError, (e) => new BadRequestException({ message: e.message, field: e.field })),
    ]);
  }

  /** Gets current notification preferences */

  @Get('preferences/notifications')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get notification preferences',
    description:
      'Epic B (US-B02): retrieve current notification preference settings.',
  })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted' })
  async getNotificationPreferences(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getNotificationPreferencesUseCase.execute(accessToken), userNotFoundRules);
  }

  /** Updates current notification preferences */

  @Patch('preferences/notifications')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update notification preferences',
    description: 'Epic B (US-B02): update alert channel preferences.',
  })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted' })
  async updateNotificationPreferences(
    @Body(BodyOrDataPipe) payload: UpdateNotificationPreferencesDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (payload.drivingInsightsFrequency !== undefined && !(DRIVING_INSIGHTS_FREQUENCIES as readonly unknown[]).includes(payload.drivingInsightsFrequency)) {
      throw new BadRequestException(`drivingInsightsFrequency must be one of: ${DRIVING_INSIGHTS_FREQUENCIES.join(', ')}`);
    }

    return rethrowAs(async () => {
      const result = await this.updateNotificationPreferencesUseCase.execute({
        accessToken,
        smsAlerts: payload.smsAlerts,
        pushAlerts: payload.pushAlerts,
        incidentAlerts: payload.incidentAlerts,
        jobAssignment: payload.jobAssignment,
        jobCompletion: payload.jobCompletion,
        maintenanceReminders: payload.maintenanceReminders,
        fuelAlerts: payload.fuelAlerts,
        geofenceAlerts: payload.geofenceAlerts,
        emailDigest: payload.emailDigest,
        deviceInsights: payload.deviceInsights,
        deviceOffline: payload.deviceOffline,
        vehicleMovement: payload.vehicleMovement,
        deviceBattery: payload.deviceBattery,
        drivingInsightsFrequency: payload.drivingInsightsFrequency,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'preferences.notifications.updated',
        entityType: 'user',
        entityId: result.userId,
        summary: 'Notification preferences updated',
        metadata: result.notificationPreferences,
      });
      return result;
    }, userNotFoundRules);
  }

  /** Gets dispatcher working-hours and timezone preferences */

  @Requires('tenant.profile_dispatch.read')
  @Get('preferences/dispatch')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get dispatcher schedule and timezone preferences',
    description:
      'Epic B (US-B03): retrieve dispatcher working-hours/timezone settings.',
  })
  @ApiOkResponse({ type: DispatcherPreferencesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not a dispatcher' })
  async getDispatcherPreferences(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getDispatcherPreferencesUseCase.execute(accessToken), userNotFoundRules);
  }

  /** Updates dispatcher working-hours and timezone preferences */

  @Requires('tenant.profile_dispatch.manage')
  @Patch('preferences/dispatch')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update dispatcher schedule and timezone preferences',
    description:
      'Epic B (US-B03): update dispatcher working-hours/timezone settings.',
  })
  @ApiOkResponse({ type: DispatcherPreferencesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiForbiddenResponse({ description: 'Caller is not a dispatcher' })
  @ApiBadRequestResponse({
    description: 'Invalid timezone/workday/shift format',
  })
  async updateDispatcherPreferences(
    @Body(BodyOrDataPipe) payload: UpdateDispatcherPreferencesDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateDispatcherPreferencesUseCase.execute({
        accessToken,
        timezone: payload.timezone,
        shiftStart: payload.shiftStart,
        shiftEnd: payload.shiftEnd,
        workDays: payload.workDays,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'preferences.dispatch.updated',
        entityType: 'user',
        entityId: result.userId,
        summary: 'Dispatcher preferences updated',
        metadata: {
          timezone: payload.timezone,
          shiftStart: payload.shiftStart,
          shiftEnd: payload.shiftEnd,
          workDays: payload.workDays,
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidSettingsError, (e) => new BadRequestException(e.message)),
    ]);
  }

  /** Lists users (accepted + invited) for the current tenant */
}
