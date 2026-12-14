import { duplicateIdentityRule } from './organization-name-conflict';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
  applyDecorators,
} from '@nestjs/common';
import { ApiErrorResponse } from './dto/api-error.dto';
import { actorRules } from './base.controller';
import {
  ApplicationDocumentNotFoundError,
  ApplicationDocumentsIncompleteError,
  ApplicationNotFoundError,
  ApplicationNotProvisionableError,
  ApplicationNotUnderReviewError,
  BusinessEmailInUseError,
  DecisionReasonRequiredError,
  OnboardingValidationError,
  ChangesLinkNotResendableError,
  ChangesLinkResentTooSoonError,
  PaymentLinkNotResendableError,
  PaymentLinkResentTooSoonError,
  PaymentNotInMismatchError,
  PaymentNotRefundableError,
  ProvisioningReasonRequiredError,
  RefundInProgressError,
  RefundRefusedError,
  RefundStateConflictError,
  SetupLinkNotResendableError,
} from '@auth/onboarding';
import { on, rethrowAs } from '@shared/errors';

export const REFUSED_AS_NOT_FOUND =
  'Under PORTAL_ENFORCEMENT or PERMISSION_ENFORCEMENT=enforce, a refused caller gets "Cannot <METHOD> <path>" here instead of a 403.';

export const AdminErrors = (notFound?: string) =>
  applyDecorators(
    ApiErrorResponse(
      401,
      '"Missing authorization" without a bearer token, "Invalid or expired access token" for a bad one, "User not found" when the signed-in admin no longer exists. Under PORTAL_ENFORCEMENT=enforce the guard answers first with "missing or invalid authorization".',
    ),
    ApiErrorResponse(
      403,
      'Not a platform admin: "You are not permitted to access this resource", or "This account has been disabled".',
    ),
    ApiErrorResponse(404, notFound ? `${notFound}. ${REFUSED_AS_NOT_FOUND}` : REFUSED_AS_NOT_FOUND),
  );

export const NOT_FOUND = '"Application not found"';

export async function runReview<T>(fn: () => Promise<T>): Promise<T> {
  return rethrowAs(() => fn(), [
    ...actorRules,
    duplicateIdentityRule,
    on(OnboardingValidationError, (e) => new BadRequestException({ message: e.message, field: e.field })),
    on(DecisionReasonRequiredError, (e) => new BadRequestException(e.message)),
    on(ProvisioningReasonRequiredError, (e) => new BadRequestException(e.message)),
    on(ApplicationDocumentsIncompleteError, (e) => new BadRequestException(e.message)),
    on(ApplicationNotFoundError, (e) => new NotFoundException(e.message)),
    on(ApplicationDocumentNotFoundError, (e) => new NotFoundException(e.message)),
    on(ApplicationNotUnderReviewError, (e) => new ConflictException(e.message)),
    on(ApplicationNotProvisionableError, (e) => new ConflictException(e.message)),
    on(PaymentNotInMismatchError, (e) => new ConflictException(e.message)),
    on(PaymentNotRefundableError, (e) => new ConflictException(e.message)),
    on(RefundInProgressError, (e) => new ConflictException(e.message)),
    on(RefundStateConflictError, (e) => new ConflictException(e.message)),
    on(BusinessEmailInUseError, (e) => new ConflictException(e.message)),
    on(SetupLinkNotResendableError, (e) => new ConflictException(e.message)),
    on(PaymentLinkNotResendableError, (e) => new ConflictException(e.message)),
    on(ChangesLinkNotResendableError, (e) => new ConflictException(e.message)),
    on(PaymentLinkResentTooSoonError, (e) => new HttpException(e.message, HttpStatus.TOO_MANY_REQUESTS)),
    on(ChangesLinkResentTooSoonError, (e) => new HttpException(e.message, HttpStatus.TOO_MANY_REQUESTS)),
    on(RefundRefusedError, (e) => new BadGatewayException(e.message)),
  ]);
}

