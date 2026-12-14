import { NotFoundException } from '@nestjs/common';
import { accessTokenRules } from './base.controller';
import { UserNotFoundError } from './contexts/auth/session';
import { on } from '@shared/errors';

export const userNotFoundRules = [
  ...accessTokenRules,
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

