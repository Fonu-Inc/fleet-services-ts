import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { maskEndpoint, protocolNeedsPort } from "@shared/devices";
import { DeviceModelNotInCatalogError } from "../../domain/errors/device-installation.errors";
import {
  DEVICE_CATALOG_PORT,
  type DeviceCatalogModel,
  type DeviceCatalogPort,
} from "../../domain/ports/device-catalog.port";

export type InstallerGuide = {
  manufacturer: string;
  model: string;
  /** What the installer programs into the device. The address and port themselves are never shown; the device commands fill them in. */
  configuration: {
    serverAddressSet: boolean;
    protocol: string;
    portSet: boolean;
    smsCommands: string[];
    instructions: string | null;
  };
  wiringNotes: string | null;
  diagramUrls: string[];
};

/**
 * Fitting instructions for one model.
 *
 * The server address and port stay hidden from installers: the guide only says
 * whether each is set, and any literal value in the catalogue text is shown as
 * its placeholder.
 */
@Injectable()
export class GetInstallerGuideUseCase {
  constructor(
    @Inject(DEVICE_CATALOG_PORT) private readonly catalog: DeviceCatalogPort,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async execute(manufacturer: string, model: string): Promise<InstallerGuide> {
    const entry = await this.catalog.findModel(manufacturer, model);
    if (!entry) throw new DeviceModelNotInCatalogError(manufacturer, model);
    return this.toGuide(entry, (await this.catalog.maskPorts?.()) ?? []);
  }

  async listAll(): Promise<InstallerGuide[]> {
    const models = await this.catalog.findAll();
    const ports = (await this.catalog.maskPorts?.()) ?? [];
    return models.map((entry) => this.toGuide(entry, ports));
  }

  private toGuide(entry: DeviceCatalogModel, proxyPorts: number[]): InstallerGuide {
    const host = this.config.fleet.telemetryIngestHost || null;
    const proxied = proxyPorts.length > 0 && (entry.defaultPort === null || proxyPorts.includes(entry.defaultPort));
    const port = protocolNeedsPort(entry.protocol) ? entry.defaultPort : null;
    const mask = (text: string) => maskEndpoint(text, { host, port: entry.defaultPort, ports: proxyPorts });
    return {
      manufacturer: entry.manufacturer,
      model: entry.model,
      configuration: {
        serverAddressSet: Boolean(host),
        protocol: entry.protocol,
        portSet: port !== null || (proxied && protocolNeedsPort(entry.protocol)),
        smsCommands: entry.smsCommands.map(mask),
        instructions: entry.configurationInstructions && mask(entry.configurationInstructions),
      },
      wiringNotes: entry.wiringNotes,
      diagramUrls: entry.diagramUrls,
    };
  }
}
