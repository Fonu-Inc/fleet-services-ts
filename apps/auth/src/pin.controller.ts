import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Headers,
  HttpCode,
  Inject,
  Post,
  Put,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Portals, SignedIn } from '@shared/access';
import { errorMessage, on, rethrowAs } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import { actorRules, authRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { ApiErrorBody, ApiErrorResponse, ApiValidationErrorBody } from './dto/api-error.dto';
import { AuthResponse } from './dto/auth.schema';
import { ForgotPinDto, ResetPinDto, SetPinDto, UnlockPinDto, VerifyPinDto } from './dto/pin.dto';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { InvalidPinResetTokenError, PinNotSetError, PinUseCases, WrongPinError } from './pin.use-cases';
import { MinResponseTime } from './min-response-time.interceptor';

export const FORGOT_SENT = 'If an account uses that email and has a PIN, a reset link is on its way.';

export const pinRules = [
  on(WrongPinError, (e) => new UnauthorizedException({ message: e.message, attemptsLeft: e.attemptsLeft })),
  on(PinNotSetError, (e) => new ConflictException(e.message)),
];

@ApiTags('Sign-in PIN')
@Portals('tenant', 'installer')
@SignedIn()
@Controller('pin')
export class PinController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(PinUseCases) private readonly pins: PinUseCases,
  ) {
    super(activityLogService);
  }

  @Put()
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Set or replace the sign-in PIN' })
  @ApiResponse({ status: 204, description: 'PIN saved' })
  @ApiErrorResponse(400, 'pin is not exactly 4 digits', ApiValidationErrorBody)
  @ApiErrorResponse(401, 'Missing or invalid bearer token')
  async setPin(@Body(BodyOrDataPipe) payload: SetPinDto, @Headers('authorization') authorization?: string) {
    await this.run(() => this.pins.set(this.requireAccessToken(authorization), payload.pin));
  }

  @Delete()
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove the sign-in PIN' })
  @ApiResponse({ status: 204, description: 'PIN removed, or there was none' })
  @ApiErrorResponse(401, 'Missing or invalid bearer token')
  async removePin(@Headers('authorization') authorization?: string) {
    await this.run(() => this.pins.remove(this.requireAccessToken(authorization)));
  }

  @Post('verify')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Check the sign-in PIN',
    description: 'Five wrong PINs in a row end the session (attemptsLeft 0); a right one resets the count.',
  })
  @ApiResponse({ status: 204, description: 'PIN matches' })
  @ApiErrorResponse(400, 'pin is not exactly 4 digits', ApiValidationErrorBody)
  @ApiErrorResponse(401, '{ message: "Incorrect PIN", attemptsLeft }, or a missing or invalid bearer token')
  @ApiErrorResponse(409, '"No PIN is set for this account"')
  async verifyPin(@Body(BodyOrDataPipe) payload: VerifyPinDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    await this.run(async () => {
      try {
        await this.pins.verify(accessToken, payload.pin, payload.refreshToken);
      } catch (error) {
        if (error instanceof WrongPinError && error.attemptsLeft === 0) {
          await this.tryRecordActivityFromAccessToken(accessToken, {
            service: 'auth',
            action: 'auth.pin.locked',
            entityType: 'user',
            entityId: 'self',
            summary: 'Session ended after too many incorrect PINs',
          });
        }
        throw error;
      }
    });
  }

  @Portals('public')
  @Post('unlock')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Reopen a saved session with the PIN',
    description:
      'No bearer token: the refresh token names the session. A right PIN answers as POST /auth/refresh does, rotating the refresh token, and counts as activity. Five wrong PINs in a row end the session (attemptsLeft 0).',
  })
  @ApiResponse({ status: 200, type: AuthResponse })
  @ApiErrorResponse(400, 'pin is not exactly 4 digits, or refreshToken is missing', ApiValidationErrorBody)
  @ApiErrorResponse(
    401,
    '{ message: "Incorrect PIN", attemptsLeft }; without attemptsLeft the session is over (code invalid_refresh, refresh_reused or session_idle): sign in with the password',
  )
  @ApiErrorResponse(403, 'The account is disabled, unverified or its account type is switched off')
  @ApiErrorResponse(409, '"No PIN is set for this account"')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }')
  async unlockPin(@Body(BodyOrDataPipe) payload: UnlockPinDto) {
    const session = await rethrowAs(() => this.pins.unlock(payload.refreshToken, payload.pin), [...pinRules, ...authRules]);
    await this.tryRecordActivityFromAccessToken(session.accessToken, {
      service: 'auth',
      action: 'auth.pin.unlocked',
      entityType: 'user',
      entityId: 'self',
      summary: 'Session reopened with the PIN',
    });
    return session;
  }

  @Portals('public')
  @Post('forgot')
  @MinResponseTime()
  @HttpCode(202)
  @UseGuards(LoginRateLimitGuard)
  @ApiOperation({ summary: 'Email a PIN reset link', description: 'Always 202, whether or not the account exists.' })
  @ApiResponse({ status: 202, description: 'Accepted' })
  @ApiErrorResponse(400, 'email is not an email address', ApiValidationErrorBody)
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  async forgotPin(@Body(BodyOrDataPipe) payload: ForgotPinDto) {
    // After the answer: sending mail only for a known account would make it seconds slower than an unknown one.
    void this.pins.forgot(payload.email).then(async (user) => {
      if (!user) return;
      await this.tryRecordActivity({
        tenantId: user.tenantId,
        service: 'auth',
        action: 'auth.pin.reset_requested',
        entityType: 'user',
        entityId: user.id,
        summary: 'PIN reset requested',
      });
    }).catch((error: unknown) => this.logger.warn(`pin_reset_request_failed:${errorMessage(error)}`));
    return { status: true, message: FORGOT_SENT, data: null };
  }

  @Portals('public')
  @Post('reset')
  @HttpCode(204)
  @UseGuards(LoginRateLimitGuard)
  @ApiOperation({ summary: 'Set a new PIN from the emailed link', description: 'The link works once and expires after 30 minutes.' })
  @ApiResponse({ status: 204, description: 'PIN saved' })
  @ApiErrorResponse(400, '"This reset link is invalid or has expired", or pin is not exactly 4 digits', ApiErrorBody, ApiValidationErrorBody)
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  async resetPin(@Body(BodyOrDataPipe) payload: ResetPinDto) {
    await rethrowAs(() => this.pins.reset(payload.token, payload.pin), [
      on(InvalidPinResetTokenError, (e) => new BadRequestException(e.message)),
    ]);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    return rethrowAs(fn, [...actorRules, ...pinRules]);
  }
}
