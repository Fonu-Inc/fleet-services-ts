import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { on, rethrowAs, type ErrorRule } from '@shared/errors';
import { ForbiddenError, InvalidCredentialsError } from './contexts/auth/session';
import { InvalidAccessTokenError } from './contexts/auth/session/domain/errors/invalid-access-token.error';
import { OnboardingValidationError } from './contexts/onboarding/domain/onboarding-application.validation';
import { InvalidStageTransitionError } from './contexts/onboarding/domain/onboarding-stage';
import {
  FleetDeviceRefusedError,
  FleetUnavailableError,
  InstallationJobClosedError,
  InstallationJobConflictError,
  InstallationJobNotFoundError,
} from './contexts/installation/domain/installation-job.errors';
import { HandPickNotAllowedError } from './contexts/installation/application/use-cases/admin-job-changes.use-cases';
import { InvalidInstallerPhotoError } from './contexts/installation/domain/installer-photo';
import { DeviceCommandError } from './contexts/installation/domain/device-command';
import { TrackerPortSettingsError } from './contexts/installation/domain/tracker-ports';
import { DeviceCommandSendFailedError } from './contexts/installation/application/use-cases/installer-device-commands.use-cases';
import { SetupModelNotFoundError, SetupValueError } from './contexts/installation/application/services/model-setup-values.service';
import { NoDrivingRouteError, RouteLimitError, RoutingUnavailableError } from './contexts/installation/domain/ports/road-router.port';
import { InstallerNotFoundError, InstallerStateError } from './contexts/installation/domain/installer';
import { InvalidEvidenceError } from './contexts/installation/domain/installation-evidence';
import { InstallerNotificationNotFoundError } from './contexts/installation/domain/installer-notification';
import {
  INSTALLATION_ORDER_STATUSES,
  InvalidInstallationDateError,
  InvalidInstallationTransitionError,
  InvalidRejectionReasonError,
  type InstallationOrderStatus,
} from './contexts/installation/domain/installation-order';
import { DeviceSetupRequestNotFoundError } from './get-system-device-setup-request.use-case';
import { DeviceSetupRequestNotInProgressError } from './installer-device-setup-requests.use-cases';

export function jobStatusFilter(value?: string): InstallationOrderStatus | undefined {
  if (!value) return undefined;
  if (!(INSTALLATION_ORDER_STATUSES as readonly string[]).includes(value)) {
    throw new BadRequestException(`status must be one of: ${INSTALLATION_ORDER_STATUSES.join(', ')}`);
  }
  return value as InstallationOrderStatus;
}

export function numeric(value?: string): number | undefined {
  const parsed = Number(value);
  return value && Number.isFinite(parsed) ? parsed : undefined;
}

export function bearer(authorization?: string): string {
  const [scheme, token] = (authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw new UnauthorizedException('Missing authorization');
  return token;
}

export const installationRules: readonly ErrorRule[] = [
  on(OnboardingValidationError, (e) => new BadRequestException(e.message)),
  on(InvalidInstallerPhotoError, (e) => new BadRequestException(e.message)),
  on(DeviceCommandError, (e) => new BadRequestException(e.message)),
  on(DeviceCommandSendFailedError, (e) => new BadGatewayException(e.message)),
  on(TrackerPortSettingsError, (e) => new ConflictException(e.message)),
  on(SetupValueError, (e) => new BadRequestException(e.message)),
  on(SetupModelNotFoundError, (e) => new NotFoundException(e.message)),
  on(InvalidEvidenceError, (e) => new BadRequestException(e.message)),
  on(InvalidInstallationDateError, (e) => new BadRequestException(e.message)),
  on(InvalidRejectionReasonError, (e) => new BadRequestException(e.message)),
  on(FleetDeviceRefusedError, (e) => new UnprocessableEntityException(e.message)),
  on(InstallationJobNotFoundError, (e) => new NotFoundException(e.message)),
  on(InstallerNotFoundError, (e) => new NotFoundException(e.message)),
  on(InstallerStateError, (e) => new ConflictException(e.message)),
  on(InstallerNotificationNotFoundError, (e) => new NotFoundException(e.message)),
  on(DeviceSetupRequestNotFoundError, (e) => new NotFoundException(e.message)),
  on(InstallationJobClosedError, (e) => new ConflictException(e.message)),
  on(HandPickNotAllowedError, (e) => new ConflictException({ message: e.message, code: e.code })),
  on(InstallationJobConflictError, (e) => new ConflictException(e.message)),
  on(InvalidInstallationTransitionError, (e) => new ConflictException(e.message)),
  on(DeviceSetupRequestNotInProgressError, (e) => new ConflictException(e.message)),
  on(InvalidStageTransitionError, (e) => new ConflictException(e.message)),
  on(NoDrivingRouteError, (e) => new UnprocessableEntityException({ message: e.message, code: e.code })),
  on(RouteLimitError, (e) => new HttpException({ message: e.message, retryAfterSeconds: e.retryAfterSeconds }, HttpStatus.TOO_MANY_REQUESTS)),
  on(RoutingUnavailableError, (e) => new ServiceUnavailableException(e.message)),
  on(FleetUnavailableError, (e) => new ServiceUnavailableException(e.message)),
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
  on(InvalidAccessTokenError, (e) => new UnauthorizedException(e.message)),
  on(InvalidCredentialsError, (e) => new UnauthorizedException(e.message)),
];

/** Installation domain errors as HTTP answers. */
export function mapped<T>(work: () => Promise<T>): Promise<T> {
  return rethrowAs(work, installationRules);
}

export const ok = (data: unknown, message = 'success') => ({ status: true, message, data });
