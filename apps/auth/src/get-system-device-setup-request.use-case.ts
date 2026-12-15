import { Inject, Injectable, Optional } from '@nestjs/common';
import { setupRequestChargesView } from '@shared/devices';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { INSTALLER_REPOSITORY, type InstallerRepository } from './contexts/installation/domain/installer.repository';
import { ListSystemTenantsUseCase } from './list-system-tenants.use-case';
import { deviceRequestScope, needsPlatform } from './list-system-device-setup-requests.use-case';
import { DeviceRequestRouting } from './contexts/device-partner/application/device-request-routing';
import {
  DEVICE_SETUP_REQUEST_REPOSITORY,
  type DeviceSetupRequestRepository,
  type StoredDeviceSetupRequest,
} from './device-setup-request.repository';

export class DeviceSetupRequestNotFoundError extends Error {
  constructor(id: string) {
    super(`Device setup request ${id} not found`);
  }
}

export function serializeDeviceSetupRequest(r: StoredDeviceSetupRequest) {
  return {
    ...r,
    charges: setupRequestChargesView(r.charges),
    preferredInstallDate: r.preferredInstallDate?.toISOString() ?? null,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

@Injectable()
export class GetSystemDeviceSetupRequestUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY)
    private readonly repo: DeviceSetupRequestRepository,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Optional() @Inject(ListSystemTenantsUseCase) private readonly tenants?: ListSystemTenantsUseCase,
    @Optional() @Inject(DeviceRequestRouting) private readonly routing?: DeviceRequestRouting,
  ) {}

  async execute(accessToken: string, requestId: string) {
    const customers = await deviceRequestScope(accessToken, this.tokenService, this.userRepository, this.tenants);

    const request = await this.repo.findById(requestId);
    if (!request || (customers && !customers.has(request.tenantId))) throw new DeviceSetupRequestNotFoundError(requestId);

    const [decider, installer, platform] = await Promise.all([
      request.decidedBy ? this.userRepository.findById(request.decidedBy) : null,
      request.assignedTo ? this.installers.findById(request.assignedTo) : null,
      needsPlatform(this.routing, [request]),
    ]);

    return {
      status: true,
      message: 'Device setup request retrieved',
      data: {
        ...serializeDeviceSetupRequest(request),
        needsPlatform: platform.has(request.id),
        decidedByName: decider?.profile?.fullName?.trim() || null,
        assignedToName: installer?.fullName.trim() || null,
      },
    };
  }
}
