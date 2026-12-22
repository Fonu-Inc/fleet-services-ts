import {
  ConflictException,
  Body,
  BadRequestException,
  Post,
  Headers,
  ForbiddenException,
  Get,
  Inject,
  Controller,
  NotFoundException,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { errorMessage, on, rethrowAs } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController, invalidTokenRule } from './base.controller';
import { bearerToken } from './billing-controller.support';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { TenantSeatLimitReachedError, CheckTenantSeatLimitUseCase } from './check-tenant-seat-limit.use-case';
import {
  ValidateInviteUseCase,
  RegisterInvitedUseCase,
  VerifyResetUseCase,
  EmailTakenError,
  ForgotPasswordUseCase,
  PASSWORD_RESET_SENT,
  ResendVerificationUseCase,
  VERIFICATION_RESENT,
  ForbiddenError,
  InviteNotFoundError,
  FullNameRequiredError,
  InviteUserUseCase,
  InvalidVerificationTokenError,
  TokenBelongsToInviteError,
  CompleteProfileUseCase,
  VerifyEmailUseCase,
  ResetPasswordUseCase,
  InvalidResetTokenError,
} from './contexts/auth/session';
import { Portals, Requires, SignedIn } from '@shared/access';
import { MessageResponse, InviteActionResponse, ValidateInviteResponse, AuthResponse } from './dto/auth.schema';
import { CompleteProfileDto } from './dto/complete-profile.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { InviteUserDto } from './dto/invite-user.dto';
import { RegisterInvitedDto } from './dto/register-invited.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ValidateInviteDto } from './dto/validate-invite.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { VerifyResetDto } from './dto/verify-reset.dto';
import { GetTenantStatusUseCase } from './get-tenant-status.use-case';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { MinResponseTime } from './min-response-time.interceptor';

const inviteNotFoundRule = on(InviteNotFoundError, (e) => new NotFoundException(e.message));
const invalidResetTokenRule = on(InvalidResetTokenError, (e) => new BadRequestException(e.message));
const invalidVerificationTokenRule = on(InvalidVerificationTokenError, (e) => new BadRequestException(e.message));

const inviteRules = [
  invalidTokenRule,
  on(EmailTakenError, (e) => new ConflictException(e.message)),
  on(TenantSeatLimitReachedError, (e) => new ConflictException(e.message)),
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
];

const registerInvitedRules = [
  inviteNotFoundRule,
  on(EmailTakenError, (e) => new ConflictException(e.message)),
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
  on(FullNameRequiredError, (e) => new BadRequestException({ message: e.message, field: 'fullName' })),
];

const completeProfileRules = [
  on(TokenBelongsToInviteError, (e) => new ConflictException(e.message)),
  invalidVerificationTokenRule,
];

@ApiTags('Auth')
@Portals('tenant')
@SignedIn()
@Controller()
export class AuthAccountController extends BaseAuthController {
  constructor(
    @Inject(InviteUserUseCase) private readonly inviteUserUseCase: InviteUserUseCase,
    @Inject(CheckTenantSeatLimitUseCase) private readonly checkTenantSeatLimitUseCase: CheckTenantSeatLimitUseCase,
    @Inject(ValidateInviteUseCase) private readonly validateInviteUseCase: ValidateInviteUseCase,
    @Inject(RegisterInvitedUseCase) private readonly registerInvitedUseCase: RegisterInvitedUseCase,
    @Inject(ForgotPasswordUseCase) private readonly forgotPasswordUseCase: ForgotPasswordUseCase,
    @Inject(ResendVerificationUseCase) private readonly resendVerificationUseCase: ResendVerificationUseCase,
    @Inject(GetTenantStatusUseCase) private readonly getTenantStatusUseCase: GetTenantStatusUseCase,
    @Inject(VerifyResetUseCase) private readonly verifyResetUseCase: VerifyResetUseCase,
    @Inject(ResetPasswordUseCase) private readonly resetPasswordUseCase: ResetPasswordUseCase,
    @Inject(VerifyEmailUseCase) private readonly verifyEmailUseCase: VerifyEmailUseCase,
    @Inject(CompleteProfileUseCase) private readonly completeProfileUseCase: CompleteProfileUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  /** Enterprise admin invites a user via email */

  @Requires('tenant.organization.manage')
  @Post('invite')
  @ApiCreatedResponse({ type: InviteActionResponse })
  async inviteUser(
    @Body(BodyOrDataPipe) payload: InviteUserDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(async () => {
      await this.checkTenantSeatLimitUseCase.ensureSeatAvailable(accessToken);
      const result = await this.inviteUserUseCase.execute({
        email: payload.email,
        role: payload.role,
        accessToken,
        fullName: payload.fullName,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.invite.sent',
        entityType: 'invite',
        entityId: payload.email,
        summary: 'Organization invite sent',
        metadata: { email: payload.email, role: payload.role },
      });
      return result;
    }, inviteRules);
  }

  /** Check that an invitation link is still valid */

  @Portals('public')
  @Get('invite/validate')
  @ApiOkResponse({ type: ValidateInviteResponse })
  async validateInvite(@Query() query: ValidateInviteDto) {
    return rethrowAs(() => this.validateInviteUseCase.execute(query.token), [inviteNotFoundRule]);
  }

  /** Register from an invitation link */

  @Portals('public')
  @Post('register/invited')
  @ApiCreatedResponse({ type: AuthResponse })
  async registerInvited(
    @Body(BodyOrDataPipe) payload: RegisterInvitedDto,
  ): Promise<AuthResponse> {
    return rethrowAs(async () => {
      const result = await this.registerInvitedUseCase.execute(payload);
      await this.tryRecordActivity({
        tenantId: result.user.tenantId,
        service: 'auth',
        action: 'user.registered_from_invite',
        entityType: 'user',
        entityId: result.user.id,
        summary: 'Invited user completed registration',
        actorId: result.user.id,
        actorRole: result.user.role,
        metadata: { email: result.user.email },
      });
      return result as unknown as AuthResponse;
    }, registerInvitedRules);
  }

  /** Request a password reset via email or SMS */

  @Portals('public')
  @Post('forgot-password')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard)
  @ApiOkResponse({ type: MessageResponse })
  async forgotPassword(@Body(BodyOrDataPipe) payload: ForgotPasswordDto) {
    // After the answer: sending mail only for a known account would make it seconds slower than an unknown one.
    void this.forgotPasswordUseCase.execute(payload).then(async (result) => {
      for (const user of result.users) await this.tryRecordActivity({
        tenantId: user.tenantId,
        service: 'auth',
        action: 'user.password_reset.requested',
        entityType: 'user',
        entityId: user.id,
        summary: 'Password reset requested',
        metadata: { email: user.email },
      });
    }).catch((error: unknown) => this.logger.warn(`password_reset_request_failed:${errorMessage(error)}`));
    return { message: PASSWORD_RESET_SENT };
  }

  /**
   * Asked by other services, which verify the access token locally and so have
   * no way to see a suspension that happened after the token was issued.
   */

  @Get('tenant-status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Whether the token holder\'s tenant is still active',
    description:
      'Used by other services to refuse a token minted before the tenant was suspended.',
  })
  @ApiOkResponse({ description: 'Tenant status' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  async getTenantStatus(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    const data = await rethrowAs(() => this.getTenantStatusUseCase.execute(accessToken), [invalidTokenRule]);
    return { status: true, message: 'success', data };
  }

  /** Request a new email verification link */

  @Portals('public')
  @Post('resend-verification')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard)
  @ApiOkResponse({ type: MessageResponse })
  async resendVerification(@Body(BodyOrDataPipe) payload: ResendVerificationDto) {
    // After the answer, as in forgotPassword.
    void this.resendVerificationUseCase.execute(payload).catch((error: unknown) =>
      this.logger.warn(`resend_verification_failed:${errorMessage(error)}`));
    return { message: VERIFICATION_RESENT };
  }

  /** Verify a password reset token */

  @Portals('public')
  @Post('verify-reset')
  @ApiOkResponse({ type: MessageResponse })
  async verifyReset(@Body(BodyOrDataPipe) payload: VerifyResetDto) {
    return rethrowAs(() => this.verifyResetUseCase.execute({ token: payload.token }), [invalidResetTokenRule]);
  }

  /** Verify new-user email token */

  @Portals('public')
  @Post('verify-email')
  @ApiOkResponse({ type: MessageResponse })
  async verifyEmail(@Body(BodyOrDataPipe) payload: VerifyEmailDto) {
    return rethrowAs(async () => {
      const result = await this.verifyEmailUseCase.execute({ token: payload.token });
      await this.tryRecordActivity({
        tenantId: result.tenantId,
        service: 'auth',
        action: 'user.email.verified',
        entityType: 'user',
        entityId: result.userId,
        summary: 'User email verified',
        actorId: result.userId,
        actorRole: result.role,
        metadata: { email: result.email },
      });
      return { message: result.message };
    }, [invalidVerificationTokenRule]);
  }

  /** Complete invited-user profile (fullName + password) */

  @Portals('public')
  @Post('complete-profile')
  @ApiOkResponse({ type: MessageResponse })
  async completeProfile(@Body(BodyOrDataPipe) payload: CompleteProfileDto) {
    return rethrowAs(async () => {
      const result = await this.completeProfileUseCase.execute(payload);
      await this.tryRecordActivity({
        tenantId: result.tenantId,
        service: 'auth',
        action: 'user.profile.completed',
        entityType: 'user',
        entityId: result.userId,
        summary: 'User completed profile setup',
        actorId: result.userId,
        actorRole: result.role,
        metadata: { email: result.email },
      });
      return { message: result.message };
    }, completeProfileRules);
  }

  /** Reset password using a verified token */

  @Portals('public')
  @Post('reset-password')
  @ApiOkResponse({ type: MessageResponse })
  async resetPassword(@Body(BodyOrDataPipe) payload: ResetPasswordDto) {
    return rethrowAs(async () => {
      const result = await this.resetPasswordUseCase.execute(payload);
      if (result.tenantId) {
        await this.tryRecordActivity({
          tenantId: result.tenantId,
          service: 'auth',
          action: 'user.password.reset',
          entityType: 'user',
          entityId: result.userId,
          summary: 'User password reset completed',
          actorId: result.userId,
          actorRole: result.role,
          metadata: { email: result.email },
        });
      }
      return { message: result.message };
    }, [invalidResetTokenRule]);
  }
}
