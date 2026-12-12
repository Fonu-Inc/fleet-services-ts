import { ConflictException } from '@nestjs/common';
import { DuplicateIdentityError } from '@auth/onboarding/domain/identity-claims';

/** The same 409 body on every endpoint that can refuse a name or identity detail. */
export function rethrowDuplicateIdentity(error: unknown): void {
  if (error instanceof DuplicateIdentityError) {
    throw new ConflictException({ message: error.message, claimTypes: error.claimTypes });
  }
}
