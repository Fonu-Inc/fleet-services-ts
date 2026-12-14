import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { on, rethrowAs } from '@shared/errors';
import { actorRules } from './base.controller';
import {
  BillingConflictError,
  BillingNotFoundError,
  BillingValidationError,
} from '@auth/onboarding/domain/billing-errors';

export function bearerToken(authorization?: string): string {
  const [scheme, token] = (authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new UnauthorizedException('Missing authorization');
  }
  return token;
}

const billingRules = [
  ...actorRules,
  on(BillingValidationError, (e) => new BadRequestException(e.message)),
  on(BillingNotFoundError, (e) => new NotFoundException(e.message)),
  on(BillingConflictError, (e) => new ConflictException(e.message)),
];

export function mapBillingErrors<T>(work: () => Promise<T>): Promise<T> {
  return rethrowAs(work, billingRules);
}
