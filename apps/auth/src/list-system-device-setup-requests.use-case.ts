import { Inject, Injectable, Optional } from '@nestjs/common';
import { DeviceRequestRouting } from './contexts/device-partner/application/device-request-routing';
import { Role } from '@shared/rbac';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { ListSystemTenantsUseCase } from './list-system-tenants.use-case';
import { customersInScope } from './visible-customers';
import {
  DEVICE_SETUP_REQUEST_REPOSITORY,
  type DeviceSetupRequestFilters,
  type DeviceSetupRequestRepository,
} from './device-setup-request.repository';
import { serializeDeviceSetupRequest } from './get-system-device-setup-request.use-case';

@Injectable()
export class ListSystemDeviceSetupRequestsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY) private readonly repo: DeviceSetupRequestRepository,
    @Optional() @Inject(ListSystemTenantsUseCase) private readonly tenants?: ListSystemTenantsUseCase,
    @Optional() @Inject(DeviceRequestRouting) private readonly routing?: DeviceRequestRouting,
  ) {}

  async execute(accessToken: string, filters?: DeviceSetupRequestFilters) {
    const customers = await deviceRequestScope(accessToken, this.tokenService, this.userRepository, this.tenants);
    const requests = (await this.repo.findAll(filters)).filter((r) => !customers || customers.has(r.tenantId));
    const platform = await needsPlatform(this.routing, requests);
    return {
      status: true,
      message: 'Device setup requests retrieved',
      data: {
        total: requests.length,
        requests: requests.map((r) => ({ ...serializeDeviceSetupRequest(r), needsPlatform: platform.has(r.id) })),
      },
    };
  }
}

/** Platform staff see every request; order management only its enterprise customers'. */
export function deviceRequestScope(
  accessToken: string,
  tokenService: TokenService,
  users: UserRepository,
  tenants?: ListSystemTenantsUseCase,
) {
  return customersInScope({
    accessToken,
    tokenService,
    users,
    tenants,
    backOfficeRoles: [Role.ORDER_MANAGER],
    forbiddenMessage: 'You are not permitted to view device setup requests',
  });
}

/** Under-review requests no device partner can take, so the platform decides them. */
export async function needsPlatform(routing: DeviceRequestRouting | undefined, requests: { id: string; status: string }[]) {
  const waiting = requests.filter((r) => r.status === 'under_review').map((r) => r.id);
  if (!waiting.length) return new Set<string>();
  return routing ? routing.needsPlatform(waiting) : new Set(waiting);
}
