import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from '../../../../system-authz';
import { SIM_REPOSITORY, type SimRepository } from '../../domain/sim.repository';
import {
  SIM_PROVISIONING_REQUEST_REPOSITORY,
  type SimProvisioningRequestRepository,
} from '../../domain/sim-provisioning-request.repository';

@Injectable()
export class GetSystemSimSummaryUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SIM_REPOSITORY) private readonly simRepo: SimRepository,
    @Inject(SIM_PROVISIONING_REQUEST_REPOSITORY)
    private readonly requestRepo: SimProvisioningRequestRepository,
  ) {}

  async execute(accessToken: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to view SIM summary data',
    });

    const [byStatus, byCarrier, pendingRequests, unassigned, assignment] = await Promise.all([
      this.simRepo.countByStatus(),
      this.simRepo.countByCarrier(),
      this.requestRepo.findAll({ status: 'pending' }),
      this.simRepo.countUnassigned(),
      this.simRepo.countAssignment(),
    ]);

    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);

    return {
      status: true,
      message: 'SIM summary retrieved',
      data: {
        total,
        active: byStatus['active'] ?? 0,
        assigned: byStatus['assigned'] ?? 0,
        suspended: byStatus['suspended'] ?? 0,
        unassigned,
        assignedToTenant: assignment.assignedToTenant,
        linkedToDevice: assignment.linkedToDevice,
        pendingRequests: pendingRequests.length,
        carriers: Object.keys(byCarrier).length,
        byStatus,
        byCarrier,
      },
    };
  }
}
