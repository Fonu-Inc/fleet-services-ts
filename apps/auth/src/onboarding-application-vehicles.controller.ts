import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ONBOARDING_VEHICLE_PURCHASE_TYPES, ONBOARDING_VEHICLE_TYPES } from '@auth/onboarding';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from '@shared/http';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrorBody, ApiErrorResponse, ApiValidationErrorBody, OnboardingFieldErrorBody } from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  AddApplicationVehicleUseCase,
  ImportApplicationVehiclesUseCase,
  OnboardingApplicationRateLimitGuard,
  RemoveApplicationVehicleUseCase,
  UpdateApplicationVehicleUseCase,
} from '@auth/onboarding';
import { OnboardingApplicationResponse, VehicleImportResponse } from './dto/onboarding-application-response.dto';
import { OnboardingVehicleDto } from './dto/onboarding-vehicle.dto';
import { OnboardingActivityInterceptor, RecordsApplicationActivity } from './onboarding-activity.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  NOT_FOUND,
  NOT_EDITABLE,
  FIELD_OR_WHITELIST,
  TokenErrors,
  TooLarge,
  ApplicationTokenHeader,
  runOnboarding,
  requireApplicationToken,
} from './onboarding-applications.shared';

// A fleet of a few hundred vehicles is a file of tens of kilobytes. The limit
// is here to stop a large upload being parsed at all, not to bound a real one.
const MAX_VEHICLE_CSV_BYTES = 2 * 1024 * 1024;

@ApiTags('Onboarding Applications')
@Portals('public')
@Controller('onboarding/applications')
@UseGuards(OnboardingApplicationRateLimitGuard)
@UseInterceptors(OnboardingActivityInterceptor)
export class OnboardingApplicationVehiclesController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(AddApplicationVehicleUseCase)
    private readonly addVehicle: AddApplicationVehicleUseCase,
    @Inject(UpdateApplicationVehicleUseCase)
    private readonly updateVehicle: UpdateApplicationVehicleUseCase,
    @Inject(RemoveApplicationVehicleUseCase)
    private readonly removeVehicle: RemoveApplicationVehicleUseCase,
    @Inject(ImportApplicationVehiclesUseCase)
    private readonly importVehicles: ImportApplicationVehiclesUseCase,
  ) {
    super(activityLogService);
  }

  @Post(':applicationId/vehicles')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Add a vehicle with its papers',
    description:
      'Adds one vehicle together with its vehicle licence (file), proof of ownership (proofOfOwnership) and roadworthiness certificate (roadworthiness), each PDF, JPG or PNG up to 10MB. All three are required. Each is read and compared with the typed vehicle; the proof of ownership is also checked at the plate registry. A paper the checks refuse stays on the vehicle to be replaced through the documents endpoint. A registration can only appear once per application unless the duplicate_vehicle_checks flag is off.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['registrationNumber', 'vehicleType', 'make', 'model', 'file', 'proofOfOwnership', 'roadworthiness'],
      properties: {
        registrationNumber: { type: 'string', example: 'LAG-123-ABC' },
        vehicleType: { type: 'string', enum: [...ONBOARDING_VEHICLE_TYPES] },
        make: { type: 'string' },
        model: { type: 'string' },
        year: { type: 'integer' },
        engineNumber: { type: 'string' },
        chassisNumber: { type: 'string' },
        color: { type: 'string' },
        engineCapacity: { type: 'string' },
        odometerReading: { type: 'integer' },
        purchaseType: { type: 'string', enum: [...ONBOARDING_VEHICLE_PURCHASE_TYPES] },
        purchaseTypeOther: { type: 'string' },
        file: { type: 'string', format: 'binary', description: 'The vehicle licence.' },
        proofOfOwnership: { type: 'string', format: 'binary', description: 'The proof of ownership (certificate of ownership or purchase receipt).' },
        roadworthiness: { type: 'string', format: 'binary', description: 'The roadworthiness certificate.' },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Vehicle added. vehicleChecks holds one applicant check per paper (documentType, outcome, reason, message, steps); vehicleCheck is the first, for older clients.',
    type: OnboardingApplicationResponse,
  })
  @ApiErrorResponse(
    400,
    'A missing paper: { message, field } with field "vehicleLicense", "proofOfOwnership" or "roadworthiness". A refused paper: { message, field: <documentType>, vehicleCheck, vehicleChecks }. Or an unsupported or oversized file: { statusCode, message, error }.',
    OnboardingFieldErrorBody,
    ApiErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(409, `${NOT_EDITABLE}, or "<registration> has already been added to this application"`)
  @TooLarge('10MB')
  @ApiErrorResponse(503, '"File upload failed"')
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'file', maxCount: 1 }, { name: 'proofOfOwnership', maxCount: 1 }, { name: 'roadworthiness', maxCount: 1 }],
      uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES, 3),
    ),
  )
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('vehicle_added', 'Vehicle added')
  async addApplicationVehicle(
    @Param('applicationId') applicationId: string,
    @Body() payload: OnboardingVehicleDto,
    @UploadedFiles() files: Partial<Record<'file' | 'proofOfOwnership' | 'roadworthiness', UploadedDocumentFile[]>> = {},
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.addVehicle.execute({
        applicationId,
        applicationToken: token,
        vehicle: payload,
        files: {
          vehicle_license: files.file?.[0],
          proof_of_ownership: files.proofOfOwnership?.[0],
          roadworthiness_certificate: files.roadworthiness?.[0],
        },
      }),
    );
  }

  @Patch(':applicationId/vehicles/:vehicleId')
  @ApiOperation({ summary: 'Update a vehicle' })
  @ApiOkResponse({ description: 'Vehicle updated', type: OnboardingApplicationResponse })
  @ApiErrorResponse(400, FIELD_OR_WHITELIST, OnboardingFieldErrorBody, ApiValidationErrorBody)
  @TokenErrors(`${NOT_FOUND}, or "Vehicle not found"`)
  @ApiErrorResponse(409, `${NOT_EDITABLE}, or "<registration> has already been added to this application"`)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('vehicle_updated', 'Vehicle updated')
  async updateApplicationVehicle(
    @Param('applicationId') applicationId: string,
    @Param('vehicleId') vehicleId: string,
    @Body() payload: OnboardingVehicleDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.updateVehicle.execute({
        applicationId,
        applicationToken: token,
        vehicleId,
        vehicle: payload,
      }),
    );
  }

  @Delete(':applicationId/vehicles/:vehicleId')
  @ApiOperation({
    summary: 'Remove a vehicle',
    description: 'Removes the vehicle and any document filed against it.',
  })
  @ApiOkResponse({ description: 'Vehicle removed', type: OnboardingApplicationResponse })
  @TokenErrors(`${NOT_FOUND}, or "Vehicle not found"`)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('vehicle_removed', 'Vehicle removed')
  async removeApplicationVehicle(
    @Param('applicationId') applicationId: string,
    @Param('vehicleId') vehicleId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.removeVehicle.execute({
        applicationId,
        applicationToken: token,
        vehicleId,
      }),
    );
  }

  @Post(':applicationId/vehicles/import')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Import vehicles from a CSV',
    description:
      'Adds the rows in the uploaded CSV. A row whose registration is already on the application updates that vehicle, so the same file can be uploaded twice without duplicating the fleet. Unreadable rows are reported and the rest are still imported.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedResponse({
    description:
      'Vehicles imported. Rows that could not be read are listed in data.skipped; message is "<n> vehicle(s) added, <m> updated".',
    type: VehicleImportResponse,
  })
  @ApiErrorResponse(
    400,
    '"A CSV file is required", "The uploaded file has no rows", "The uploaded file is missing these columns: <list>", or a multipart error such as "Unexpected field"',
  )
  @TokenErrors()
  @ApiErrorResponse(409, NOT_EDITABLE)
  @TooLarge('2MB')
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_VEHICLE_CSV_BYTES)))
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('vehicles_imported', 'Vehicles imported')
  async importApplicationVehicles(
    @Param('applicationId') applicationId: string,
    @UploadedFile() file?: { buffer: Buffer },
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    if (!file) throw new BadRequestException('A CSV file is required');
    return runOnboarding(() =>
      this.importVehicles.execute({
        applicationId,
        applicationToken: token,
        content: file.buffer.toString('utf8'),
      }),
    );
  }
}
