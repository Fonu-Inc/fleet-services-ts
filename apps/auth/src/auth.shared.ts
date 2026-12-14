import { NotFoundException } from '@nestjs/common';
import { on } from '@shared/errors';
import { accessTokenRules } from './base.controller';
import { UserNotFoundError } from './contexts/auth/session';

export const userRules = [...accessTokenRules, on(UserNotFoundError, (e) => new NotFoundException(e.message))];

