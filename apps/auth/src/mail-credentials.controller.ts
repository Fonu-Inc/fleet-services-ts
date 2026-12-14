import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Put,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SecretCipherNotConfiguredError } from '@shared/crypto';
import { on, rethrowAs } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { bearerToken } from './billing-controller.support';
import { ForbiddenError, InvalidAccessTokenError } from './contexts/auth/session';
import { DeleteMailCredentialsUseCase } from './delete-mail-credentials.use-case';
import { SaveMailCredentialsDto } from './dto/mail-credentials.dto';
import { GetMailCredentialsUseCase } from './get-mail-credentials.use-case';
import {
  SaveMailCredentialsUseCase,
  UnsafeMailHostError,
  UnsupportedMailPortError,
} from './save-mail-credentials.use-case';
import { Portals, OnResource } from '@shared/access';

const credentialRules = [
  on(UnsafeMailHostError, (e) => new BadRequestException(e.message)),
  on(UnsupportedMailPortError, (e) => new BadRequestException(e.message)),
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
  // Surfaced, never swallowed: storing the password unencrypted is never the fallback.
  on(SecretCipherNotConfiguredError, (e) => new BadRequestException(e.message)),
  on(InvalidAccessTokenError, (e) => new UnauthorizedException(e.message)),
];

/**
 * The tenant's own mailbox, which this platform operates on their behalf.
 *
 * Write-only for the passwords: they go in on a PUT and never come back out.
 * A GET returns the masked preview so a screen can show which credential is
 * configured without the value leaving the server.
 */
@ApiTags('Mailbox')
@Portals('tenant')
@OnResource('tenant.mailbox')
@Controller('mailbox/credentials')
export class MailCredentialsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) protected readonly activityLogService: ActivityLogService,
    @Inject(SaveMailCredentialsUseCase)
    private readonly saveUseCase: SaveMailCredentialsUseCase,
    @Inject(GetMailCredentialsUseCase)
    private readonly getUseCase: GetMailCredentialsUseCase,
    @Inject(DeleteMailCredentialsUseCase)
    private readonly deleteUseCase: DeleteMailCredentialsUseCase,
  ) {
    super(activityLogService);
  }

  @Put()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Connect or update the tenant mailbox',
    description:
      'Stores IMAP and SMTP credentials. Passwords are encrypted at rest and never returned.',
  })
  @ApiOkResponse({ description: 'Mailbox settings, with masked passwords' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller may not configure the mailbox' })
  async saveCredentials(
    @Body(BodyOrDataPipe) payload: SaveMailCredentialsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);

    return rethrowAs(async () => {
      const data = await this.saveUseCase.execute({ accessToken, ...payload });
      await this.tryRecordActivity({
        tenantId: data.tenantId,
        service: 'auth',
        action: 'mailbox.connected',
        entityType: 'mailbox',
        entityId: data.tenantId,
        summary: 'Mailbox credentials updated',
        // The address identifies the mailbox. No part of the credential is
        // recorded here: an audit entry is not a place for a secret.
        metadata: { emailAddress: data.emailAddress, imapHost: data.imap.host },
      });
      return { status: true, message: 'success', data };
    }, credentialRules);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current mailbox settings, with masked passwords' })
  @ApiOkResponse({ description: 'Mailbox settings, or null when not connected' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  async getCredentials(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    const data = await rethrowAs(() => this.getUseCase.execute(accessToken), credentialRules);
    return { status: true, message: 'success', data };
  }

  @Delete()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disconnect the tenant mailbox' })
  @ApiOkResponse({ description: 'Mailbox disconnected' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller may not configure the mailbox' })
  async deleteCredentials(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    return { status: true, ...(await rethrowAs(() => this.deleteUseCase.execute(accessToken), credentialRules)) };
  }
}
