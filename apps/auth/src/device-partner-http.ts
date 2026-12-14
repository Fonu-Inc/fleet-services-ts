import { on, rethrowAs } from '@shared/errors';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EmailTakenError } from './contexts/auth/session';
import { DevicePartnerNotFoundError, DevicePartnerStateError } from './contexts/device-partner/domain/device-partner';
import { installationRules } from './installation-http';

const devicePartnerRules = [
  on(DevicePartnerNotFoundError, (e) => new NotFoundException(e.message)),
  on(DevicePartnerStateError, (e) => new ConflictException(e.message)),
  on(EmailTakenError, (e) => new ConflictException(e.message)),
  ...installationRules,
];

/** Device partner errors as HTTP answers, on top of the installation ones. */
export function mapped<T>(work: () => Promise<T>): Promise<T> {
  return rethrowAs(work, devicePartnerRules);
}

export function oneOf<T extends string>(field: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  if (!value) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new BadRequestException(`${field} must be one of: ${allowed.join(', ')}`);
  return value as T;
}

export function isoDate(field: string, value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${field} must be an ISO date`);
  return date;
}
