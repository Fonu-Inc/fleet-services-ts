import {
  Inject,
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Put,
  Param,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SecretCipherNotConfiguredError } from '@shared/crypto';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UpdatePlatformIntegrationCredentialsDto } from './dto/platform-integration-credentials.dto';
import {
  IntegrationCredentialKeyError,
  IntegrationCredentialSecretError,
  UpdatePlatformIntegrationCredentialsUseCase,
} from './update-platform-integration-credentials.use-case';
import { PlatformIntegrationCredentialStorageError } from './platform-integration-credentials.repository';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const credentialRules = [
  ...accessTokenRules,
  on(IntegrationCredentialKeyError, (e) => new BadRequestException(e.message)),
  on(SecretCipherNotConfiguredError, (e) => new BadRequestException(e.message)),
  on(IntegrationCredentialSecretError, (e) => new BadRequestException(e.message)),
  on(PlatformIntegrationCredentialStorageError, () => new ServiceUnavailableException('Integration credential storage is unavailable')),
];

@ApiTags('Platform Integrations')
@Portals('admin')
@OnResource('admin.integrations')
@Controller('system/integrations')
export class PlatformIntegrationCredentialsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(UpdatePlatformIntegrationCredentialsUseCase) private readonly credentials: UpdatePlatformIntegrationCredentialsUseCase,
  ) {
    super(activityLogService);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List platform integration configuration without secrets' })
  @ApiOkResponse()
  async list(@Headers('authorization') authorization?: string) {
    const token = this.requireToken(authorization);
    return rethrowAs(async () => {
      return { status: true, message: 'success', data: await this.credentials.list(token) };
    }, credentialRules);
  }

  @Get(':serviceKey')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'One platform integration, without its secret',
    description:
      'Returns configured: false rather than 404 when the service has never been set up, because that is a state the settings page renders rather than a failed lookup.',
  })
  @ApiOkResponse()
  async findOne(
    @Headers('authorization') authorization: string | undefined,
    @Param('serviceKey') serviceKey: string,
  ) {
    const token = this.requireToken(authorization);
    return rethrowAs(async () => {
      return {
        status: true,
        message: 'success',
        data: await this.credentials.findOne(token, serviceKey),
      };
    }, credentialRules);
  }

  @Put(':serviceKey')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create or update a platform integration credential' })
  @ApiOkResponse()
  async update(
    @Headers('authorization') authorization: string | undefined,
    @Param('serviceKey') serviceKey: string,
    @Body(BodyOrDataPipe) payload: UpdatePlatformIntegrationCredentialsDto,
  ) {
    const token = this.requireToken(authorization);
    return rethrowAs(async () => {
      const data = await this.credentials.update({
        accessToken: token,
        serviceKey,
        category: payload.category,
        enabled: payload.enabled,
        secret: payload.secret,
        config: payload.config,
      });
      return { status: true, message: 'success', data };
    }, credentialRules);
  }

  private requireToken(authorization?: string): string {
    const token = this.extractBearerToken(authorization);
    if (!token) throw new UnauthorizedException('Missing authorization');
    return token;
  }
}
