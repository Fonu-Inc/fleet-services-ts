import { applyDecorators, type Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { ErrorResponse } from '@shared/openapi';
import { IDENTITY_CLAIM_TYPES, ONBOARDING_DOCUMENT_TYPES } from '@auth/onboarding';
import { OnboardingVehicleMissingDocumentSchema } from './onboarding-application-response.dto';

export class ApiErrorBody extends ErrorResponse {}

export class ApiValidationErrorBody extends ErrorResponse {
  @ApiProperty({ example: 'property foo should not exist', description: 'The first rejected property.' })
  declare message: string;
  @ApiProperty({
    type: [String],
    example: ['property foo should not exist'],
    description: 'One entry per rejected property, from the global ValidationPipe.',
  })
  declare errors: string[];
}

export class OnboardingFieldErrorBody extends ErrorResponse {
  @ApiProperty({ example: 'Organization name is required' }) declare message: string;
  @ApiProperty({ example: 'organizationName', description: 'The request field at fault.' })
  field!: string;
  @ApiPropertyOptional({
    example: 2,
    description: 'Set on an installation assignment error about one device: its deviceIndex.',
  })
  deviceIndex?: number;
}

export class OnboardingIncompleteErrorBody extends ErrorResponse {
  @ApiProperty({
    example: 'This application cannot be submitted yet: the business email is not verified',
  })
  declare message: string;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty() phoneVerified!: boolean;
  @ApiProperty({ enum: [...ONBOARDING_DOCUMENT_TYPES], isArray: true })
  missingDocuments!: string[];
  @ApiProperty({ type: [OnboardingVehicleMissingDocumentSchema] })
  vehiclesMissingDocuments!: OnboardingVehicleMissingDocumentSchema[];
  @ApiProperty() vehicleCount!: number;
  @ApiProperty() requestedDevices!: number;
  @ApiProperty({
    description:
      'False while the device gate fails. Devices must equal vehicles, unless the disclosed stock shortfall was accepted (inventoryShortfallAccepted).',
  })
  deviceAllocationComplete!: boolean;
  @ApiProperty({
    description:
      'True when the customer confirmed a stock shortfall and the devices requested match the quantity that was available then.',
  })
  inventoryShortfallAccepted!: boolean;
  @ApiProperty() indemnitySigned!: boolean;
  @ApiProperty() planSelected!: boolean;
}

export class DuplicateIdentityErrorBody extends ErrorResponse {
  @ApiProperty({
    example: 'These details are already on another application: CAC registration number.',
  })
  declare message: string;
  @ApiProperty({ enum: [...IDENTITY_CLAIM_TYPES], isArray: true })
  claimTypes!: string[];
}

/** One documented error status. Several bodies become a oneOf. */
export function ApiErrorResponse(
  status: number,
  description: string,
  ...bodies: Type<unknown>[]
) {
  const models = bodies.length > 0 ? bodies : [ApiErrorBody];
  if (models.length === 1) {
    return ApiResponse({ status, description, type: models[0] });
  }
  return applyDecorators(
    ApiExtraModels(...models),
    ApiResponse({
      status,
      description,
      schema: { oneOf: models.map((model) => ({ $ref: getSchemaPath(model) })) },
    }),
  );
}

