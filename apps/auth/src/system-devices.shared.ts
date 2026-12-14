import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DeviceSuspensionRefusedError } from './suspend-system-device.use-cases';
import { accessTokenRules } from './base.controller';
import { SystemDeviceWriteRefusedError } from './update-system-device.use-cases';
import { UserNotFoundError } from './contexts/auth/session';
import { on } from '@shared/errors';

export const userNotFoundRules = [
  ...accessTokenRules,
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

export const refusalStatus: Record<number, new (message: string) => Error> = {
  403: ForbiddenException,
  404: NotFoundException,
  400: BadRequestException,
  409: ConflictException,
};

export function refusalException(error: DeviceSuspensionRefusedError | SystemDeviceWriteRefusedError): Error {
  return new (refusalStatus[error.httpStatus] ?? ServiceUnavailableException)(error.message);
}

export const deviceActionRules = [
  ...accessTokenRules,
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
  on(DeviceSuspensionRefusedError, refusalException),
  on(SystemDeviceWriteRefusedError, refusalException),
];

