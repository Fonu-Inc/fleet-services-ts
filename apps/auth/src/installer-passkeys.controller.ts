import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, SignedIn } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';
import { ApiErrorResponse } from './dto/api-error.dto';
import {
  AddedPasskeyResponse,
  PasskeyCredentialDto,
  PasskeyListResponse,
  PasskeyOptionsResponse,
  StartAddingPasskeyDto,
} from './dto/passkey.dto';
import { bearer, installationRules, ok } from './installation-http';
import { InstallerErrors, InvalidInstallerBody } from './installer-openapi';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { PasskeyExistsError, PasskeyNotFoundError, PasskeyStepError, PasskeyUseCases } from './passkeys.use-cases';
import { PasskeyRejectedError } from './webauthn';

const passkeyRules = [
  on(PasskeyStepError, (e) => new UnprocessableEntityException({ message: e.message, code: e.code })),
  on(PasskeyRejectedError, () => new BadRequestException('This passkey could not be added. Try again.')),
  on(PasskeyExistsError, (e) => new ConflictException(e.message)),
  on(PasskeyNotFoundError, (e) => new NotFoundException(e.message)),
  ...installationRules,
];

/** Settings: the installer's own passkeys. Signing in with one is on InstallerAuthController. */
@ApiTags('Installer portal')
@ApiBearerAuth()
@Portals('installer')
@SignedIn()
@Controller('installer/passkeys')
export class InstallerPasskeysController {
  constructor(@Inject(PasskeyUseCases) private readonly passkeys: PasskeyUseCases) {}

  @Get()
  @ApiOperation({ summary: 'The passkeys on the account, newest first' })
  @ApiOkResponse({ description: 'The passkeys', type: PasskeyListResponse })
  @InstallerErrors()
  async list(@Headers('authorization') authorization?: string) {
    return ok(await this.run(() => this.passkeys.list(bearer(authorization))));
  }

  // Rate limited like sign-in: it can check a password.
  @Post('start')
  @UseGuards(LoginRateLimitGuard)
  @ApiOperation({
    summary: 'Start adding a passkey',
    description: 'Send {} first. The password is asked for only when this session did not begin with a password sign-in in the last 10 minutes.',
  })
  @ApiCreatedResponse({ description: 'The creation options', type: PasskeyOptionsResponse })
  @InvalidInstallerBody('currentPassword is not text.')
  @ApiErrorResponse(422, '{ message, code }: "password_required", or "wrong_password"')
  @ApiErrorResponse(429, '"Too many login attempts, please try again later"')
  @InstallerErrors()
  async start(@Body() body: StartAddingPasskeyDto, @Headers('authorization') authorization?: string) {
    return ok(await this.run(() => this.passkeys.startAdding(bearer(authorization), body.currentPassword)));
  }

  @Post()
  @ApiOperation({ summary: 'Finish adding a passkey', description: 'Named from the browser, such as "Chrome on Mac". The installer is emailed. The first of a passkey and an authenticator also brings the recovery codes.' })
  @ApiCreatedResponse({ description: 'The new passkey', type: AddedPasskeyResponse })
  @InvalidInstallerBody('"This passkey could not be added. Try again."')
  @ApiErrorResponse(409, '"This passkey is already on an account"')
  @ApiErrorResponse(422, '{ message, code: "passkey_expired" }: the start is over five minutes old or already used')
  @InstallerErrors()
  async finish(
    @Body() body: PasskeyCredentialDto,
    @Headers('authorization') authorization?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return ok(await this.run(() => this.passkeys.finishAdding(bearer(authorization), body.credential, userAgent)), 'Passkey added');
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a passkey', description: 'The installer is emailed. The recovery codes go with the last of the passkeys and the authenticator.' })
  @ApiNoContentResponse({ description: 'Removed' })
  @InstallerErrors('"Passkey not found", for a missing one and another account\'s alike')
  async remove(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    await this.run(() => this.passkeys.remove(bearer(authorization), id));
  }

  private run<T>(work: () => Promise<T>): Promise<T> {
    return rethrowAs(work, passkeyRules);
  }
}
