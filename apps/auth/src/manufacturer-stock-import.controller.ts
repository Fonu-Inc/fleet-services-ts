import { BadRequestException, Body, Controller, ForbiddenException, Headers, Inject, Post, UnauthorizedException, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { uploadLimits } from '@shared/http';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { ManufacturerStockImportService } from '@auth/device-stock/application/services/manufacturer-stock-import.service';
import { ensureSystemActor } from './system-authz';

const maxBytes = 2 * 1024 * 1024;
type CsvFile = { buffer: Buffer };

@ApiTags('System Devices')
@ApiBearerAuth()
@Portals('admin')
@OnResource('admin.devices')
@Controller('system/devices/manufacturer-stock')
export class ManufacturerStockImportController extends BaseAuthController {
  constructor(
    @Inject(ManufacturerStockImportService) private readonly stock: ManufacturerStockImportService,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ActivityLogService) activity: ActivityLogService,
  ) {
    super(activity);
  }

  private async actor(auth?: string) {
    const token = this.extractBearerToken(auth);
    if (!token) throw new UnauthorizedException('Missing authorization');
    try {
      return { token, actor: await ensureSystemActor(token, this.tokens, this.users) };
    } catch (error) {
      if (error instanceof Error && error.name === 'ForbiddenError') throw new ForbiddenException(error.message);
      throw new UnauthorizedException('Invalid authorization');
    }
  }

  private content(file?: CsvFile) {
    if (!file?.buffer?.length) throw new BadRequestException('Select a CSV file');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    } catch {
      throw new BadRequestException('Save the CSV as UTF-8 and try again');
    }
  }

  @Post('preview')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Review a CSV for new catalogue models and existing-model restock' })
  @UseInterceptors(FileInterceptor('file', uploadLimits(maxBytes)))
  async preview(@UploadedFile() file?: CsvFile, @Headers('authorization') auth?: string) {
    await this.actor(auth);
    return { status: true, message: 'CSV reviewed', data: await this.stock.preview(this.content(file)) };
  }

  @Post('import')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file', 'fingerprint'], properties: { file: { type: 'string', format: 'binary' }, fingerprint: { type: 'string' } } } })
  @ApiOperation({ summary: 'Commit a reviewed manufacturer and stock CSV' })
  @UseInterceptors(FileInterceptor('file', uploadLimits(maxBytes)))
  async commit(@UploadedFile() file?: CsvFile, @Headers('authorization') auth?: string, @Body('fingerprint') fingerprint?: string) {
    const { token, actor } = await this.actor(auth);
    if (typeof fingerprint !== 'string' || !(/^[a-f0-9]{64}$/).test(fingerprint)) throw new BadRequestException('Preview the file before uploading');
    const groups = await this.stock.commit(this.content(file), fingerprint, actor.id);
    await this.tryRecordActivityFromAccessToken(token, {
      service: 'auth', action: 'system.device.stock_imported', entityType: 'device', entityId: 'platform-stock',
      summary: 'Manufacturer and device stock CSV imported', metadata: { groups },
    });
    return { status: true, message: 'Devices uploaded', data: { groups } };
  }
}
