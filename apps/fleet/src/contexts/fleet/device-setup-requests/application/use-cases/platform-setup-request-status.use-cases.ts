import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { DeviceSetupRequestCharges } from "@shared/devices";
import { setupRequestView, type DeviceSetupRequest } from "../../domain/entities/device-setup-request.entity";
import {
  DEVICE_SETUP_REQUEST_REPOSITORY,
  type DeviceSetupRequestRepository,
} from "../../domain/repositories/device-setup-request.repository";

export type PlatformDecision = {
  status: "awaiting_payment" | "rejected";
  decidedBy: string;
  reason: string | null;
  charges: DeviceSetupRequestCharges | null;
  note: string | null;
};

/** The platform's status changes, asked for by auth. Repeating a change that already landed succeeds. */
@Injectable()
export class PlatformSetupRequestStatusUseCases {
  constructor(
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY)
    private readonly repository: DeviceSetupRequestRepository,
  ) {}

  decide(id: string, tenantId: string, d: PlatformDecision) {
    return this.change(id, tenantId, (r) => r.decide(d.status, d.decidedBy, d.reason, { charges: d.charges, note: d.note }));
  }

  startInstallation(id: string, tenantId: string, installerId: string | null, note: string | null) {
    return this.change(id, tenantId, (r) => r.startInstallation(installerId, note));
  }

  confirmPayment(id: string, tenantId: string, note: string) {
    return this.change(id, tenantId, (r) => r.confirmPayment(note));
  }

  completeInstallation(id: string, tenantId: string, note: string | null) {
    return this.change(id, tenantId, (r) => r.completeInstallation(note));
  }

  private async change(id: string, tenantId: string, step: (r: DeviceSetupRequest) => DeviceSetupRequest) {
    const request = await this.repository.findById(id, tenantId);
    if (!request) throw new NotFoundException(`device setup request ${id} not found`);
    let next: DeviceSetupRequest;
    try {
      next = step(request);
    } catch (err) {
      throw new ConflictException((err as Error).message);
    }
    if (next !== request && !(await this.repository.saveStatusChange(next, request.status))) {
      throw new ConflictException("The request changed. Refresh and try again.");
    }
    return setupRequestView(next);
  }
}
