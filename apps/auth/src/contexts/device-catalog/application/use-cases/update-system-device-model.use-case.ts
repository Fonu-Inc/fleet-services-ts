import { isLocationCommand } from '@shared/devices';
import { Inject, Injectable } from '@nestjs/common';
import {
  DEVICE_MODEL_CATALOG_REPOSITORY,
  type DeviceModelCatalogRepository,
  type SystemDeviceFeatureKey,
  type SystemDeviceProtocolType,
  type SystemDeviceCatalogStatus,
} from '../../domain/device-model-catalog.repository';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  SystemDeviceModelConflictError,
  SystemDeviceModelNotFoundError,
} from '../../domain/system-device-model.errors';
import { ensureSystemActor } from '../../../../system-authz';
import { toSystemDeviceModelResponse } from '../support/system-device-model.presenter';

export type UpdateSystemDeviceModelCommand = {
  accessToken: string;
  deviceModelId: string;
  manufacturer?: string;
  model?: string;
  deviceType?: string | null;
  protocolType?: SystemDeviceProtocolType;
  defaultPort?: number | null;
  supportedFeatures?: SystemDeviceFeatureKey[];
  status?: SystemDeviceCatalogStatus;
  configurationInstructions?: string | null;
  smsCommands?: string[];
  wiringNotes?: string | null;
  diagramUrls?: string[];
};

@Injectable()
export class UpdateSystemDeviceModelUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepository: UserRepository,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY)
    private readonly deviceModelCatalogRepository: DeviceModelCatalogRepository,
  ) {}

  async execute(command: UpdateSystemDeviceModelCommand) {
    await ensureSystemActor(
      command.accessToken,
      this.tokenService,
      this.userRepository,
      {
        forbiddenMessage: 'You are not permitted to update device models',
      },
    );

    const existing = await this.deviceModelCatalogRepository.findById(
      command.deviceModelId,
    );
    if (!existing) {
      throw new SystemDeviceModelNotFoundError();
    }

    const nextManufacturer =
      command.manufacturer?.trim() || existing.manufacturer;
    const nextModel = command.model?.trim() || existing.model;
    const conflict =
      await this.deviceModelCatalogRepository.findByManufacturerAndModel(
        nextManufacturer,
        nextModel,
      );
    if (conflict && conflict.id !== existing.id) {
      throw new SystemDeviceModelConflictError();
    }

    const updated = {
      ...existing,
      manufacturer: nextManufacturer,
      model: nextModel,
      deviceType:
        command.deviceType === undefined
          ? existing.deviceType
          : command.deviceType?.trim() || null,
      protocolType: command.protocolType ?? existing.protocolType,
      defaultPort:
        command.defaultPort === undefined
          ? existing.defaultPort
          : command.defaultPort,
      supportedFeatures:
        command.supportedFeatures === undefined
          ? existing.supportedFeatures
          : [...command.supportedFeatures],
      status: command.status ?? existing.status,
      configurationInstructions:
        command.configurationInstructions === undefined
          ? existing.configurationInstructions
          : command.configurationInstructions?.trim() || null,
      smsCommands:
        command.smsCommands === undefined
          ? existing.smsCommands
          : command.smsCommands.filter((c) => !isLocationCommand(c)),
      wiringNotes:
        command.wiringNotes === undefined
          ? existing.wiringNotes
          : command.wiringNotes?.trim() || null,
      diagramUrls:
        command.diagramUrls === undefined
          ? existing.diagramUrls
          : [...command.diagramUrls],
      updatedAt: new Date(),
    };

    await this.deviceModelCatalogRepository.save(updated);

    return {
      status: true,
      message: 'Device model updated successfully',
      data: toSystemDeviceModelResponse(updated),
    };
  }
}
