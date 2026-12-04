import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { uploadLimits } from '@shared/http';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { InstallerKycUseCases } from './contexts/device-partner/application/installer-kyc.use-cases';
import { bearer, ok } from './installation-http';
import { mapped } from './device-partner-http';

const FILE_BODY = { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } };

/** The installer's Get Started and KYC; assignment only offers jobs to installers whose KYC is verified. */
@ApiTags('Installer portal')
@ApiBearerAuth()
@Portals('installer')
@OnResource('installer.profile')
@Controller('installer')
export class InstallerKycController {
  constructor(@Inject(InstallerKycUseCases) private readonly kyc: InstallerKycUseCases) {}

  @Get('get-started')
  @ApiOperation({ summary: 'Setup progress: KYC and the partner the installer works for' })
  async getStarted(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.getStarted(bearer(authorization))));
  }

  @Get('kyc')
  @ApiOperation({ summary: 'KYC details, documents and status' })
  async get(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.get(bearer(authorization))));
  }

  @Patch('kyc')
  @ApiOperation({ summary: 'Save KYC details: state, city, lga, serviceAreas, capabilities, workingDays, timeSlots, idType, idNumber' })
  async save(@Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.save(bearer(authorization), body ?? {})), 'KYC saved');
  }

  @Post('kyc/documents/:type')
  @ApiOperation({ summary: 'Upload a KYC document (id_copy): PDF, JPG or PNG up to 5 MB' })
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  @UseInterceptors(FileInterceptor('file', uploadLimits(5 * 1024 * 1024)))
  async upload(@Param('type') type: string, @UploadedFile() file?: UploadedDocumentFile, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.upload(bearer(authorization), type, file)), 'Document uploaded');
  }

  @Get('kyc/documents/:type')
  @ApiOperation({ summary: 'A short-lived link to an uploaded KYC document' })
  async document(@Param('type') type: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.document(bearer(authorization), type)));
  }

  @Post('kyc/submit')
  @ApiOperation({ summary: 'Submit KYC for verification' })
  async submit(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.kyc.submit(bearer(authorization))), 'KYC submitted');
  }
}
