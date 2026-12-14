import { ConflictException } from '@nestjs/common';
import { on } from '@shared/errors';
import { DuplicateIdentityError } from '@auth/onboarding/domain/identity-claims';

/** The same 409 body on every endpoint that can refuse a name or identity detail. */
export const duplicateIdentityRule = on(
  DuplicateIdentityError,
  (e) => new ConflictException({ message: e.message, claimTypes: e.claimTypes }),
);
