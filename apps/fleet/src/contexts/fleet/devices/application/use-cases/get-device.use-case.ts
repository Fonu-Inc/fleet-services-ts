import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { deviceHeartbeat, heartbeatWindow } from "../../domain/device-heartbeat";
import { DeviceNotFoundError } from "../../domain/errors/device-not-found.error";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";

@Injectable()
export class GetDeviceUseCase {
  constructor(
    @Inject(DEVICE_REPOSITORY)
    private readonly deviceRepository: DeviceRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async execute(id: string, tenantId: string) {
    const device = await this.deviceRepository.findById(id, tenantId);
    if (!device) {
      throw new DeviceNotFoundError(id);
    }

    const row = device.toPrimitives();
    return {
      ...row,
      heartbeat: deviceHeartbeat(row.lastSeen, heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds)),
    };
  }
}
