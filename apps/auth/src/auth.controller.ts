import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { sniffImageFormat } from '@auth/installation/domain/installation-image';
import {
  Body,
  HttpException,
  HttpStatus,
  BadRequestException,
  Post,
  Headers,
  UnauthorizedException,
  UploadedFile,
  Get,
  Inject,
  ServiceUnavailableException,
  Controller,
  Req,
  UseInterceptors,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_DOCUMENT_UPLOAD_BYTES, resolveClientIp, uploadLimits } from '@shared/http';
import {
  ApiConsumes,
  ApiBody,
  ApiCreatedResponse,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiBadRequestResponse,
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { errorMessage, on, rethrowAs } from '@shared/errors';
import { ObjectStorageService } from '@shared/object-storage';
import { APP_CHECK_HEADER, AppCheckVerifier } from '@shared/identity';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { bearerToken } from './billing-controller.support';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { RefreshUseCase, SESSION_STORE, TOKEN_SERVICE, GetMeUseCase, GetHealthUseCase } from './contexts/auth/session';
import type { SessionStore } from './contexts/auth/session/domain/ports/session-store.port';
import { Portals, SignedIn } from '@shared/access';
import { HealthResponse, MeResponse, AuthResponse, UploadedMediaResponse } from './dto/auth.schema';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';
import { StorageQuotaService } from './storage-quota.service';
import { StorageQuotaExceededError } from './storage-usage.repository';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { IpBlockGuard } from './ip-block.guard';
import { RecordAuthEventUseCase } from './record-auth-event.use-case';
import { ApiErrorResponse, ApiValidationErrorBody } from './dto/api-error.dto';
import { ApiLoginResponse, LoginSessionResponse } from './dto/login-response.dto';
import { LoginEvents, loginOrigin, type LoginOrigin } from './login-events';
import type { Session } from './sign-in-challenge';
import { PhoneSignInCodeDto, PhoneSignInDto } from './dto/phone-sign-in.dto';
import { PhoneSignIn } from './phone-sign-in.use-case';
import { LoginUseCase } from './contexts/auth/session/application/use-cases/login.use-case';
import { userRules } from './auth.shared';
import { MinResponseTime } from './min-response-time.interceptor';

const MEDIA_TYPES = {
  jpeg: { mimeType: 'image/jpeg', extension: '.jpg' },
  png: { mimeType: 'image/png', extension: '.png' },
  webp: { mimeType: 'image/webp', extension: '.webp' },
  pdf: { mimeType: 'application/pdf', extension: '.pdf' },
} as const;

@ApiTags('Auth')
@Portals('tenant')
@SignedIn()
@Controller()
export class AuthController extends BaseAuthController {
  constructor(
    @Inject(LoginUseCase) private readonly loginUseCase: LoginUseCase,
    @Inject(LoginEvents) private readonly loginEvents: LoginEvents,
    @Inject(RefreshUseCase) private readonly refreshUseCase: RefreshUseCase,
    @Inject(GetMeUseCase) private readonly getMeUseCase: GetMeUseCase,
    @Inject(StorageQuotaService) private readonly storageQuota: StorageQuotaService,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(GetHealthUseCase) private readonly getHealthUseCase: GetHealthUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ObjectStorageService) private readonly objectStorageService: ObjectStorageService,
    @Inject(RecordAuthEventUseCase) private readonly recordAuthEventUseCase: RecordAuthEventUseCase,
    @Inject(AppCheckVerifier) private readonly appCheck: AppCheckVerifier,
    @Inject(SESSION_STORE) private readonly sessionStore: SessionStore,
    @Optional() @Inject(PhoneSignIn) private readonly phoneSignIn?: PhoneSignIn,
  ) {
    super(activityLogService);
  }

  /** A genuine mobile app build gets the mobile idle limit; a header alone could be forged. */
  private async markMobile(session: { refreshToken: string }, appCheckToken?: string) {
    if (await this.appCheck.verify(appCheckToken)) await this.sessionStore.markMobile(session.refreshToken);
  }

  @Portals('public')
  @Get('health')
  @ApiOkResponse({ type: HealthResponse })
  async health(): Promise<HealthResponse> {
    try {
      const data = await this.getHealthUseCase.execute();
      return { status: true, message: 'success', data };
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
  }

  @Portals('tenant', 'admin')
  @Post('media/upload')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload media',
    description:
      'Uploads a media file to object storage and returns a link to it. The file is charged to the tenant named in the access token.',
  })
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiCreatedResponse({ type: UploadedMediaResponse })
  @ApiBadRequestResponse({ description: 'Missing upload file, or not a JPG, PNG, WebP or PDF' })
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  async uploadMedia(
    @UploadedFile()
    file?: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);

    // The tenant comes from the verified token. Without one the upload has no
    // owner: nobody is charged for the bytes and nothing stops a caller filling
    // the bucket.
    const tenantId = this.tokenService.resolveAccessToken(accessToken)?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Invalid access token');

    return this.storeUploadedMedia('auth', tenantId, file);
  }

  /** Authenticate with email and password */

  // Rate limiter first: it's an in-memory token check, cheaper than the
  // block guard's DB read, and its own burst can be exhausted by the same
  // failures that trip auto-block — checking it first keeps that case a 429.
  @Portals('public')
  @Post('login')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Sign in to the tenant portal',
    description:
      'Answers with a session.',
  })
  @ApiLoginResponse()
  @ApiErrorResponse(400, 'The body failed validation', ApiValidationErrorBody)
  @ApiErrorResponse(401, '"Invalid credentials"')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(404, 'Not a tenant account, or the account is disabled or unverified. Answered as a missing route.')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }: Platform Admin turned on maintenance mode')
  async login(
    @Body(BodyOrDataPipe) payload: LoginDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
    @Headers(APP_CHECK_HEADER) appCheckToken?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const session = await this.runAuthUseCase(() =>
      this.loginEvents.recordingFailure(origin, payload.email, () => this.loginUseCase.executeForAudience(payload, 'tenant')),
    );
    await this.markMobile(session, appCheckToken);
    this.recordSignInLater(session, origin);
    return session;
  }

  @Portals('public')
  @Post('login/phone')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Owner operators: text a sign-in code to an MTN number',
    description:
      'Answers the same whether or not the number has an account. One code is live at a time and lasts 10 minutes; a number can ask once a minute, 5 times an hour, 10 times a day.',
  })
  @ApiOkResponse({ description: '{ expiresInSeconds: 600 }' })
  @ApiErrorResponse(400, '{ message, field: "phone" }: not a Nigerian mobile number, "Use an MTN number", or the SMS could not be sent')
  @ApiErrorResponse(429, '{ message, retryAfterSeconds }')
  async phoneCode(@Body(BodyOrDataPipe) payload: PhoneSignInDto) {
    const sent = await this.runAuthUseCase(() => this.phoneSignInFlow().sendCode(payload.phone));
    return { message: 'If this number has an owner operator account, a code is on its way', ...sent };
  }

  @Portals('public')
  @Post('login/phone/verify')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Owner operators: sign in with the SMS code',
    description: 'Answers with a session, as POST /auth/login does. Five wrong codes retire the code.',
  })
  @ApiCreatedResponse({ description: 'Signed in', type: LoginSessionResponse })
  @ApiErrorResponse(400, '{ message, field: "phone" }')
  @ApiErrorResponse(401, '"The code is incorrect or has expired", "Too many incorrect attempts, request a new code", or "This sign-in has expired; start again"')
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }')
  async phoneVerify(
    @Body(BodyOrDataPipe) payload: PhoneSignInCodeDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
    @Headers(APP_CHECK_HEADER) appCheckToken?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const session = await this.runAuthUseCase(() =>
      this.loginEvents.recordingFailure(origin, null, () => this.phoneSignInFlow().verifyCode(payload.phone, payload.code)),
    );
    await this.markMobile(session, appCheckToken);
    this.recordSignInLater(session, origin);
    return session;
  }

  private phoneSignInFlow(): PhoneSignIn {
    if (!this.phoneSignIn) throw new ServiceUnavailableException('Phone sign-in is not available');
    return this.phoneSignIn;
  }

  /** Sign-in bookkeeping (login event, new-IP alert, audit row) is ~7 DB trips; the session needn't wait for it. */
  private recordSignInLater(session: Session, origin: LoginOrigin) {
    void this.signedIn(session, origin).catch((error: unknown) =>
      this.logger.warn(`sign_in_record_failed:${errorMessage(error)}`));
  }

  private async signedIn(session: Session, origin: LoginOrigin) {
    const { user } = session;
    await this.loginEvents.succeeded(user, origin);
    await this.tryRecordActivity({
      tenantId: user.tenantId,
      service: 'auth',
      action: 'user.logged_in',
      entityType: 'user',
      entityId: user.id,
      summary: 'User signed in',
      actorId: user.id,
      actorRole: user.role,
      metadata: { email: user.email },
    });
  }

  /** Exchange a refresh token for a new session */

  @Portals('public')
  @Post('refresh')
  @ApiOkResponse({ type: AuthResponse })
  @ApiErrorResponse(503, '{ message, code: "maintenance_mode" }: refused, not ended, while maintenance mode is on')
  async refresh(
    @Body(BodyOrDataPipe) payload: RefreshDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
  ): Promise<AuthResponse> {
    const ipAddress = resolveClientIp(req);
    const result = await this.runAuthUseCase(async () => {
      try {
        return await this.refreshUseCase.execute(payload.refreshToken);
      } catch (error) {
        await this.recordAuthEventUseCase.execute({
          tenantId: null,
          userId: null,
          email: null,
          eventType: 'refresh',
          status: 'failed',
          ipAddress,
          userAgent: userAgent ?? null,
        });
        throw error;
      }
    });
    const refreshedUser = this.tokenService.resolveAccessToken(result.accessToken);
    await this.recordAuthEventUseCase.execute({
      tenantId: refreshedUser?.tenantId ?? null,
      userId: refreshedUser?.id ?? null,
      email: refreshedUser?.email ?? null,
      eventType: 'refresh',
      status: 'success',
      ipAddress,
      userAgent: userAgent ?? null,
    });
    await this.tryRecordActivityFromAccessToken(result.accessToken, {
      service: 'auth',
      action: 'user.session.refreshed',
      entityType: 'user',
      entityId: 'self',
      summary: 'User session refreshed',
    });
    return result as unknown as AuthResponse;
  }

  /** The signed-in user */

  @Portals('tenant', 'admin', 'installer')
  @Get('me')
  @ApiOkResponse({ type: MeResponse })
  async me(
    @Headers('authorization') authorization?: string,
  ): Promise<MeResponse> {
    return rethrowAs(() => this.getMeUseCase.execute(authorization), userRules) as unknown as Promise<MeResponse>;
  }

  private async storeUploadedMedia(
    service: 'auth' | 'fleet',
    tenantId: string,
    file?: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Missing upload file');
    }
    // Stored under the type the bytes show, never the client's: public media must not serve HTML or SVG.
    const format = sniffImageFormat(file.buffer) ?? (file.buffer.subarray(0, 5).toString('latin1') === '%PDF-' ? 'pdf' : null);
    if (!format) throw new BadRequestException('Upload a JPG, PNG or WebP image, or a PDF');
    const { mimeType, extension: storedExtension } = MEDIA_TYPES[format];

    const extension = extname(file.originalname);
    const baseName = file.originalname.slice(
      0,
      file.originalname.length - extension.length,
    );
    const normalizedBaseName =
      baseName
        .replace(/[^a-zA-Z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'file';
    // The tenant is part of the key because object storage is the only record
    // a media upload leaves. Without it the bytes cannot be attributed to
    // anyone later, and the media subtotal could never be recomputed.
    const key = `${service}/media/${tenantId}/${new Date().toISOString().slice(0, 10)}/${randomUUID()}-${normalizedBaseName}${storedExtension}`;
    const usePublicMediaUrl = this.objectStorageService.hasPublicBaseUrl();

    // Reserved before the bytes are written, so a refused upload leaves nothing in the bucket.
    await rethrowAs(() => this.storageQuota.assertRoomFor(tenantId, file.buffer.byteLength), [
      on(StorageQuotaExceededError, (e) => new HttpException(e.message, HttpStatus.PAYLOAD_TOO_LARGE)),
    ]);

    try {
      await this.objectStorageService.putObject({
        key,
        body: file.buffer,
        contentType: mimeType,
        // Profile and organization branding images are display media, so they can
        // live in a public bucket/root when configured. Private business documents
        // such as fleet attachments still use presigned URLs elsewhere.
        visibility: usePublicMediaUrl ? 'public' : 'private',
        usage: { tenantId, objectKind: `${service}/media` },
      });

      await this.storageQuota.record(tenantId, 'media', file.buffer.byteLength);

      const url =
        (usePublicMediaUrl ? this.objectStorageService.publicUrl(key) : null) ??
        (await this.objectStorageService.createPresignedDownloadUrl({ key }));

      return {
        key,
        url,
        filename: file.originalname,
        contentType: mimeType,
        size: file.size,
      };
    } catch {
      throw new ServiceUnavailableException('Media upload failed');
    }
  }
}
