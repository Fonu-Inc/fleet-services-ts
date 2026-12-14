import {
  Body,
  Controller,
  Delete,
  Headers,
  Inject,
  Ip,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_DOCUMENT_UPLOAD_BYTES, uploadLimits } from '@shared/http';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorBody,
  ApiErrorResponse,
  DuplicateIdentityErrorBody,
  OnboardingFieldErrorBody,
} from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  DeleteOnboardingApplicationDocumentUseCase,
  INDEMNITY_SIGNATURE_METHODS,
  UPLOADABLE_DOCUMENT_TYPES,
  OnboardingApplicationRateLimitGuard,
  SignIndemnityAgreementUseCase,
  UploadOnboardingApplicationDocumentUseCase,
} from '@auth/onboarding';
import { IndemnitySignatureResponse, OnboardingApplicationResponse } from './dto/onboarding-application-response.dto';
import { OnboardingActivityInterceptor, RecordsApplicationActivity } from './onboarding-activity.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  NOT_FOUND,
  NOT_EDITABLE,
  TokenErrors,
  TooLarge,
  ApplicationTokenHeader,
  runOnboarding,
  requireApplicationToken,
} from './onboarding-applications.shared';

type UploadedSignatureFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

const MAX_SIGNATURE_UPLOAD_BYTES = 2 * 1024 * 1024;

@ApiTags('Onboarding Applications')
@Portals('public')
@Controller('onboarding/applications')
@UseGuards(OnboardingApplicationRateLimitGuard)
@UseInterceptors(OnboardingActivityInterceptor)
export class OnboardingApplicationDocumentsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(UploadOnboardingApplicationDocumentUseCase)
    private readonly uploadDocument: UploadOnboardingApplicationDocumentUseCase,
    @Inject(DeleteOnboardingApplicationDocumentUseCase)
    private readonly deleteDocument: DeleteOnboardingApplicationDocumentUseCase,
    @Inject(SignIndemnityAgreementUseCase)
    private readonly signIndemnity: SignIndemnityAgreementUseCase,
  ) {
    super(activityLogService);
  }

  @Post(':applicationId/indemnity-signature')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Sign the indemnity agreement',
    description:
      'Records the signature drawn or uploaded on the agreement panel, against the version that was on screen. Signing again replaces the previous signature.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['signer_name', 'template_version', 'method', 'file'],
      properties: {
        signer_name: { type: 'string' },
        template_version: { type: 'string' },
        method: { type: 'string', enum: [...INDEMNITY_SIGNATURE_METHODS] },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Agreement signed',
    type: IndemnitySignatureResponse,
  })
  @ApiErrorResponse(
    400,
    'signer_name or method: { message, field }. The image: "Missing signature image" or "Signature must be a JPG or PNG image". Or a multipart error such as "Unexpected field".',
    OnboardingFieldErrorBody,
    ApiErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(
    409,
    `${NOT_EDITABLE}, or "This form is version <x> but version <y> is now in force. Read the current form and sign again."`,
  )
  @TooLarge('2MB')
  @ApiErrorResponse(503, '"No indemnity agreement is published", or "Signature upload failed"')
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_SIGNATURE_UPLOAD_BYTES)))
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('indemnity_signed', 'Indemnity agreement signed')
  async signIndemnityAgreement(
    @Param('applicationId') applicationId: string,
    @UploadedFile() file?: UploadedSignatureFile,
    @Body('signer_name') signerName?: string,
    @Body('template_version') templateVersion?: string,
    @Body('method') method?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
    @Headers('user-agent') userAgent?: string,
    @Ip() ipAddress?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.signIndemnity.execute({
        applicationId,
        applicationToken: token,
        signerName,
        templateVersion,
        method,
        file,
        ipAddress,
        userAgent,
      }),
    );
  }

  @Post(':applicationId/documents')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a supporting document',
    description:
      'Uploads one supporting document. Accepted formats are PDF, JPG and PNG up to 10MB, decided by the file contents rather than the declared type. Re-uploading a document type replaces the previous file.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['document_type', 'file'],
      properties: {
        document_type: { type: 'string', enum: [...UPLOADABLE_DOCUMENT_TYPES] },
        vehicle_id: {
          type: 'string',
          description: 'Required for per-vehicle documents such as the vehicle licence.',
        },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Document stored. An owner operator\'s ID card also carries idCheck: { outcome: passed | review, reason, message, steps: { read, name, registry } }; review waits for an admin.',
    type: OnboardingApplicationResponse,
  })
  @ApiErrorResponse(
    400,
    'The file or type: "Invalid or missing document_type", "Missing upload file", or an unsupported format: { statusCode, message, error }. A type this applicant does not file, or a bad vehicle_id: { message, field }. An owner operator\'s ID card that failed the identity check: { message, field, idCheck }. Or a multipart error such as "Unexpected field".',
    ApiErrorBody,
    OnboardingFieldErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(
    409,
    `${NOT_EDITABLE}, or the file or an identity detail is already on another application: { message, claimTypes }`,
    ApiErrorBody,
    DuplicateIdentityErrorBody,
  )
  @TooLarge('10MB')
  @ApiErrorResponse(503, '"File upload failed", or the ID card reader or registry is down: { message, field, idCheck }')
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_DOCUMENT_UPLOAD_BYTES)))
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('document_uploaded', 'Document uploaded')
  async upload(
    @Param('applicationId') applicationId: string,
    @UploadedFile()
    file?: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Body('document_type') documentType?: string,
    @Body('vehicle_id') vehicleId?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.uploadDocument.execute({
        applicationId,
        applicationToken: token,
        documentType,
        vehicleId,
        file,
      }),
    );
  }

  @Delete(':applicationId/documents/:documentId')
  @ApiOperation({
    summary: 'Remove a supporting document',
    description: 'Deletes one uploaded document and its stored file.',
  })
  @ApiOkResponse({ description: 'Document removed', type: OnboardingApplicationResponse })
  @TokenErrors(`${NOT_FOUND}. An unknown document also answers "Application not found"`)
  @ApiErrorResponse(
    409,
    `${NOT_EDITABLE}, or an identity conflict re-checked after the removal: { message, claimTypes }`,
    ApiErrorBody,
    DuplicateIdentityErrorBody,
  )
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('document_removed', 'Document removed')
  async remove(
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.deleteDocument.execute({
        applicationId,
        applicationToken: token,
        documentId,
      }),
    );
  }
}
