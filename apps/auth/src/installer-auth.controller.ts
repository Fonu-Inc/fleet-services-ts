import { errorMessage, on, rethrowAs } from '@shared/errors';
import { Body, Controller, Headers, HttpCode, Inject, NotFoundException, Post, Req, UseGuards } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { APP_CHECK_HEADER, AppCheckVerifier } from '@shared/identity';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { EmailNotVerifiedError, ForbiddenError, SESSION_STORE } from './contexts/auth/session';
import type { SessionStore } from './contexts/auth/session/domain/ports/session-store.port';
import { InstallerLoginUseCase } from './contexts/installation/application/use-cases/installer-login.use-case';
import { ApiErrorResponse, ApiValidationErrorBody, CodeAttemptsLimited } from './dto/api-error.dto';
import { ApiInstallerLoginResponse, ApiInstallerTwoFactorResponse, LoginSessionResponse, PinChallengeResponse } from './dto/login-response.dto';
import { LoginDto } from './dto/login.dto';
import { LoginPasskeyDto } from './dto/passkey.dto';
import { ForgotPinDto, LoginPinDto } from './dto/pin.dto';
import { LoginChallengeDto, LoginTwoFactorDto } from './dto/two-factor.dto';
import { IpBlockGuard } from './ip-block.guard';
import { LoginEvents, loginOrigin, type LoginOrigin } from './login-events';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { FORGOT_SENT, pinRules } from './pin.controller';
import { PinUseCases } from './pin.use-cases';
import { challengeBody, type SecondFactor, type Session } from './two-factor-login.use-case';
import { MinResponseTime } from './min-response-time.interceptor';

@ApiTags('Installer')
@Portals('public')
@Controller('installer')
export class InstallerAuthController extends BaseAuthController {
  constructor(
    @Inject(InstallerLoginUseCase) private readonly installerLogin: InstallerLoginUseCase,
    @Inject(LoginEvents) private readonly loginEvents: LoginEvents,
    @Inject(PinUseCases) private readonly pins: PinUseCases,
    @Inject(AppCheckVerifier) private readonly appCheck: AppCheckVerifier,
    @Inject(SESSION_STORE) private readonly sessionStore: SessionStore,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  // Rate limiter first, as on the tenant login: cheaper than the block guard's read.
  @Post('login')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Sign in to the installer portal',
    description:
      'Answers with a session, or, for an installer with an authenticator or a passkey, with a challenge to finish at POST /auth/installer/login/two-factor or, with a passkey, at POST /auth/installer/login/passkey. With pinStep: true (the installer app) the answer is that code challenge, or an optional enrolment challenge for someone with neither; the PIN challenge comes after it.',
  })
  @ApiInstallerLoginResponse()
  @ApiErrorResponse(400, 'The body failed validation', ApiValidationErrorBody)
  @ApiErrorResponse(401, '"Invalid credentials"')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'Not an active installer, or the account is disabled or unverified. Answered as a missing route.')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }: Platform Admin turned on maintenance mode')
  async login(
    @Body(BodyOrDataPipe) payload: LoginDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
    @Headers(APP_CHECK_HEADER) appCheckToken?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const started = await this.runAuthUseCase(() =>
      this.asMissingRoute('/auth/installer/login', () =>
        this.loginEvents.recordingFailure(origin, payload.email, () => this.installerLogin.execute(payload)),
      ),
    );
    if (started.kind !== 'session') return challengeBody(started);
    await this.markMobile(started.session, appCheckToken);
    this.recordSignInLater(started.session, origin);
    return started.session;
  }

  // Wrong PINs stay out of the failed sign-ins that block an address: the password was right and five end the challenge.
  @Post('login/pin')
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Finish installer app sign-in with the PIN',
    description:
      'Takes the PIN challenge the two-factor step or its skip answered. For step set_pin the PIN sent becomes the account\'s PIN. Five wrong PINs finish the challenge (attemptsLeft 0); start again with the password.',
  })
  @ApiCreatedResponse({ description: 'Signed in', type: LoginSessionResponse })
  @ApiErrorResponse(400, 'pin is not exactly 4 digits, or challengeToken is missing', ApiValidationErrorBody)
  @ApiErrorResponse(401, '{ message: "Incorrect PIN", attemptsLeft }, or { message: "This sign-in has expired; start again", code: "sign_in_expired" } for an expired, used or forged challenge')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'The installer was suspended since the password step. Answered as a missing route.')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }')
  async loginPin(
    @Body(BodyOrDataPipe) payload: LoginPinDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
    @Headers(APP_CHECK_HEADER) appCheckToken?: string,
  ) {
    const session = await this.runAuthUseCase(() =>
      this.asMissingRoute('/auth/installer/login/pin', () =>
        rethrowAs(() => this.installerLogin.completePin(payload.challengeToken, payload.pin), pinRules),
      ),
    );
    await this.markMobile(session, appCheckToken);
    this.recordSignInLater(session, loginOrigin(req, userAgent), 'pin');
    return session;
  }

  @Post('pin/forgot')
  @MinResponseTime()
  @HttpCode(202)
  @UseGuards(LoginRateLimitGuard)
  @ApiOperation({ summary: 'Email an installer a PIN reset link', description: 'Always 202, whether or not the account exists. The link opens the installer app; finish at POST /auth/pin/reset.' })
  @ApiResponse({ status: 202, description: 'Accepted' })
  @ApiErrorResponse(400, 'email is not an email address', ApiValidationErrorBody)
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  async forgotPin(@Body(BodyOrDataPipe) payload: ForgotPinDto) {
    // After the answer, as on the tenant route: waiting for the mail would tell a known account from an unknown one.
    void this.pins.forgot(payload.email, 'installer').then(async (user) => {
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

  /** A genuine app build gets the mobile idle limit; a header alone could be forged. */
  private async markMobile(session: { refreshToken: string }, appCheckToken?: string) {
    if (await this.appCheck.verify(appCheckToken)) await this.sessionStore.markMobile(session.refreshToken);
  }

  @Post('login/two-factor')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Finish installer sign-in with a code',
    description:
      'Takes the challenge from POST /auth/installer/login and a code from the authenticator, or a recovery code. Each challenge and each recovery code works once. A challenge that began with pinStep: true answers the PIN challenge, with recoveryCodes after an enrolment.',
  })
  @ApiInstallerTwoFactorResponse()
  @ApiErrorResponse(400, 'The body failed validation', ApiValidationErrorBody)
  @ApiErrorResponse(
    401,
    '"That code is not valid", or { message: "This sign-in has expired; start again", code: "sign_in_expired" } for an expired, used, forged or other portal\'s challenge',
  )
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'The installer was suspended since the password step. Answered as a missing route.')
  @CodeAttemptsLimited()
  async loginTwoFactor(
    @Body(BodyOrDataPipe) payload: LoginTwoFactorDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
    @Headers(APP_CHECK_HEADER) appCheckToken?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const done = await this.runAuthUseCase(() =>
      this.asMissingRoute('/auth/installer/login/two-factor', () =>
        this.loginEvents.recordingFailure(origin, null, () =>
          this.installerLogin.completeTwoFactor(payload.challengeToken, payload.code),
        ),
      ),
    );
    if ('kind' in done) return challengeBody(done);
    await this.markMobile(done.session, appCheckToken);
    this.recordSignInLater(done.session, origin, done.secondFactor);
    return done.session;
  }

  @Post('login/two-factor/skip')
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Turn down the installer app\'s offer to set up two-factor',
    description: 'Takes the optional enrolment challenge from POST /auth/installer/login with pinStep: true and goes on to the PIN. A code that is owed cannot be skipped.',
  })
  @ApiCreatedResponse({ description: 'The PIN is next', type: PinChallengeResponse })
  @ApiErrorResponse(400, 'The body failed validation', ApiValidationErrorBody)
  @ApiErrorResponse(401, '{ message: "This sign-in has expired; start again", code: "sign_in_expired" } for anything but a current optional enrolment challenge')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'The installer was suspended since the password step. Answered as a missing route.')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  async skipTwoFactor(@Body(BodyOrDataPipe) payload: LoginChallengeDto) {
    return challengeBody(
      await this.runAuthUseCase(() =>
        this.asMissingRoute('/auth/installer/login/two-factor/skip', () => this.installerLogin.skipTwoFactor(payload.challengeToken)),
      ),
    );
  }

  @Post('login/passkey')
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Finish installer portal sign-in with a passkey',
    description: 'Takes the challenge from POST /auth/installer/login whose methods include "passkey", in place of a code. Each challenge works once.',
  })
  @ApiCreatedResponse({ description: 'Signed in', type: LoginSessionResponse })
  @ApiErrorResponse(400, 'The body failed validation', ApiValidationErrorBody)
  @ApiErrorResponse(401, '"That passkey did not work. Try again or use another way.", or { message: "This sign-in has expired; start again", code: "sign_in_expired" }')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'The installer was suspended since the password step. Answered as a missing route.')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }')
  async loginPasskey(
    @Body(BodyOrDataPipe) payload: LoginPasskeyDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const { session, secondFactor } = await this.runAuthUseCase(() =>
      this.asMissingRoute('/auth/installer/login/passkey', () =>
        this.loginEvents.recordingFailure(origin, null, () =>
          this.installerLogin.completePasskey(payload.challengeToken, payload.credential),
        ),
      ),
    );
    this.recordSignInLater(session, origin, secondFactor);
    return session;
  }

  // Refusing a correct password with a 403 would confirm it for any account.
  private asMissingRoute<T>(path: string, step: () => Promise<T>): Promise<T> {
    const missing = () => new NotFoundException(`Cannot POST ${path}`);
    return rethrowAs(step, [on(ForbiddenError, missing), on(EmailNotVerifiedError, missing)]);
  }

  /** Sign-in bookkeeping (login event, new-IP alert, audit row) is ~7 DB trips; the session needn't wait for it. */
  private recordSignInLater(session: Session, origin: LoginOrigin, secondFactor?: SecondFactor) {
    void this.signedIn(session, origin, secondFactor).catch((error: unknown) =>
      this.logger.warn(`sign_in_record_failed:${errorMessage(error)}`));
  }

  private async signedIn(session: Session, origin: LoginOrigin, secondFactor?: SecondFactor) {
    const { user } = session;
    await this.loginEvents.succeeded(user, origin);
    await this.tryRecordActivity({
      tenantId: user.tenantId,
      service: 'auth',
      action: 'installer.logged_in',
      entityType: 'user',
      entityId: user.id,
      summary: 'Installer signed in',
      actorId: user.id,
      actorRole: user.role,
      metadata: { email: user.email, ...(secondFactor && { secondFactor }) },
    });
  }
}
