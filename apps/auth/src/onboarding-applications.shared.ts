import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  applyDecorators,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { ApiErrorResponse } from './dto/api-error.dto';
import { AccountTypeClosedError, RegistrationClosedError } from './contexts/onboarding/domain/ports/registration-policy.port';
import {
  ApplicationIncompleteError,
  ApplicationNotEditableError,
  ApplicationNotFoundError,
  BusinessEmailInUseError,
  DeviceRequestNotFoundError,
  DuplicateVehicleError,
  ApplicationNotPayableError,
  BillingEmailNotVerifiedError,
  IndemnityTemplateNotFoundError,
  IndemnityTemplateSupersededError,
  InvalidDocumentFileError,
  InvalidVerificationCodeError,
  OnboardingValidationError,
  IdCheckRefusedError,
  VehicleCheckRefusedError,
  PaymentProviderUnavailableError,
  ChargeRefusedError,
  VehicleCsvColumnsMissingError,
  VehicleCsvEmptyError,
  VehicleNotFoundError,
  VerificationDispatchError,
  ChannelAlreadyVerifiedError,
  VerificationResendTooSoonError,
  VerificationSendLimitError,
} from '@auth/onboarding';
import { VerificationResendTooSoonSchema } from './dto/onboarding-application-response.dto';
import {
  DeviceAssignmentMismatchError,
  InstallationNotSchedulableError,
  InvalidInstallationDateError,
  VehicleAlreadyAssignedError,
} from '@auth/installation';
import { on, rethrowAs } from '@shared/errors';
import { duplicateIdentityRule } from './organization-name-conflict';

export const APPLICATION_TOKEN_HEADER = 'x-application-token';

export const RateLimited = () =>
  ApiErrorResponse(
    429,
    'Per-IP limit on every application route: { statusCode: 429, message: "Too many requests, please try again shortly" }',
  );

export const CodeSendLimited = () =>
  ApiErrorResponse(
    429,
    'Resend cooldown: { message: "Wait <n> seconds before requesting another code", retryAfterSeconds }. Hourly cap: { statusCode: 429, message: "Too many codes requested for this application, try again later" }. Per-IP limit: { statusCode: 429, message: "Too many requests, please try again shortly" }.',
    VerificationResendTooSoonSchema,
  );

export const NOT_FOUND = '"Application not found": unknown id, wrong token, or an expired draft';
export const NOT_EDITABLE = '"An application in <status> state cannot be changed"';
export const FIELD_OR_WHITELIST =
  'A field failed a domain rule: { message, field }. An unknown property: the ValidationPipe array body.';

/** 401, 404 and 429 of every route that reads the application with its token. */
export const TokenErrors = (notFound = NOT_FOUND, tooMany = RateLimited) =>
  applyDecorators(
    ApiErrorResponse(401, 'No x-application-token header: "Missing application token"'),
    ApiErrorResponse(404, notFound),
    tooMany(),
  );

export const TooLarge = (limit: string) =>
  ApiErrorResponse(
    413,
    `The file is over ${limit}, refused by the upload limit before the handler runs: { statusCode: 413, message: "File too large", error: "Payload Too Large" }`,
  );

export const ApplicationTokenHeader = () =>
  ApiHeader({
    name: APPLICATION_TOKEN_HEADER,
    required: true,
    description: 'The applicationToken returned when the application was started.',
  });

export const checkRefusal = (body: object, unavailable: boolean) =>
  unavailable ? new ServiceUnavailableException(body) : new BadRequestException(body);

export const fieldRefusal = (e: InvalidInstallationDateError | DeviceAssignmentMismatchError | VehicleAlreadyAssignedError) =>
  new BadRequestException({
    message: e.message,
    field: e.field,
    ...('deviceIndex' in e && e.deviceIndex !== undefined ? { deviceIndex: e.deviceIndex } : {}),
  });

export const onboardingRules = [
  on(IdCheckRefusedError, (e) => checkRefusal({ message: e.message, field: e.field, idCheck: e.idCheck }, e.unavailable)),
  on(VehicleCheckRefusedError, (e) =>
    checkRefusal(
      { message: e.message, field: e.field, vehicleCheck: e.vehicleCheck, ...(e.vehicleChecks ? { vehicleChecks: e.vehicleChecks } : {}) },
      e.unavailable,
    ),
  ),
  on(OnboardingValidationError, (e) => new BadRequestException({ message: e.message, field: e.field })),
  on(InvalidDocumentFileError, (e) => new BadRequestException(e.message)),
  on(InvalidVerificationCodeError, (e) => new BadRequestException(e.message)),
  on(ApplicationIncompleteError, (e) => new BadRequestException({ message: e.message, ...e.details })),
  on(
    VerificationResendTooSoonError,
    (e) => new HttpException({ message: e.message, retryAfterSeconds: e.secondsRemaining }, HttpStatus.TOO_MANY_REQUESTS),
  ),
  on(ChannelAlreadyVerifiedError, (e) => new ConflictException(e.message)),
  on(VerificationSendLimitError, (e) => new HttpException(e.message, HttpStatus.TOO_MANY_REQUESTS)),
  on(VerificationDispatchError, (e) => new ServiceUnavailableException(e.message)),
  on(RegistrationClosedError, (e) => new ForbiddenException({ message: e.message, code: e.code })),
  on(AccountTypeClosedError, (e) => new ForbiddenException({ message: e.message, code: e.code })),
  on(VehicleCsvEmptyError, (e) => new BadRequestException(e.message)),
  on(VehicleCsvColumnsMissingError, (e) => new BadRequestException(e.message)),
  on(ApplicationNotFoundError, (e) => new NotFoundException(e.message)),
  on(VehicleNotFoundError, (e) => new NotFoundException(e.message)),
  on(DeviceRequestNotFoundError, (e) => new NotFoundException(e.message)),
  on(DuplicateVehicleError, (e) => new ConflictException(e.message)),
  duplicateIdentityRule,
  on(IndemnityTemplateSupersededError, (e) => new ConflictException(e.message)),
  on(IndemnityTemplateNotFoundError, (e) => new ServiceUnavailableException(e.message)),
  on(PaymentProviderUnavailableError, (e) => new ServiceUnavailableException(e.message)),
  on(ChargeRefusedError, (e) => new HttpException(e.message, HttpStatus.PAYMENT_REQUIRED)),
  on(ApplicationNotPayableError, (e) => new ConflictException(e.message)),
  on(InstallationNotSchedulableError, (e) => new ConflictException(e.message)),
  on(InvalidInstallationDateError, fieldRefusal),
  on(DeviceAssignmentMismatchError, fieldRefusal),
  on(VehicleAlreadyAssignedError, fieldRefusal),
  on(BillingEmailNotVerifiedError, (e) => new BadRequestException(e.message)),
  on(ApplicationNotEditableError, (e) => new ConflictException(e.message)),
  on(BusinessEmailInUseError, (e) => new ConflictException(e.message)),
];

export const runOnboarding = <T>(fn: () => Promise<T>): Promise<T> => rethrowAs(fn, onboardingRules);

export function requireApplicationToken(header?: string): string {
  const token = header?.trim();
  if (!token) {
    throw new UnauthorizedException('Missing application token');
  }
  return token;
}

