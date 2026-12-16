import { Inject, Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { isDeviceProtocol } from "@shared/devices";
import type {
  DeviceCatalogModel,
  DeviceCatalogPort,
} from "../domain/ports/device-catalog.port";
import { errorMessage, orFallback } from "@shared/errors";

type CatalogModelResponse = {
  manufacturer?: string;
  model?: string;
  deviceType?: string | null;
  protocolType?: string;
  defaultPort?: number | null;
  status?: string;
  configurationInstructions?: string | null;
  smsCommands?: string[] | null;
  wiringNotes?: string | null;
  diagramUrls?: string[] | null;
};

/**
 * Reads the device catalogue that auth owns.
 *
 * Cached because a model's protocol and port change about as often as the
 * model does, and the installer queue would otherwise call auth once per row.
 */
@Injectable()
export class HttpDeviceCatalogAdapter implements DeviceCatalogPort {
  private readonly logger = new Logger(HttpDeviceCatalogAdapter.name);
  private cache: { models: DeviceCatalogModel[]; expiresAt: number } | null = null;
  private loading: Promise<DeviceCatalogModel[] | null> | null = null;
  private trackerPorts: number[] = [];

  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  async findModel(manufacturer: string, model: string): Promise<DeviceCatalogModel | null> {
    const wantedManufacturer = manufacturer.trim().toLowerCase();
    const wantedModel = model.trim().toLowerCase();
    const models = await this.findAll();
    return (
      models.find(
        (entry) =>
          entry.manufacturer.toLowerCase() === wantedManufacturer
          && entry.model.toLowerCase() === wantedModel,
      ) ?? null
    );
  }

  async findAll(options?: { fresh?: boolean }): Promise<DeviceCatalogModel[]> {
    const now = Date.now();
    if (!options?.fresh && this.cache && this.cache.expiresAt > now) {
      return this.cache.models;
    }

    this.loading ??= this.fetchAll().finally(() => {
      this.loading = null;
    });
    const models = await this.loading;
    if (models === null) {
      // Serve the stale copy rather than telling an installer that a model
      // they are holding does not exist.
      return this.cache?.models ?? [];
    }

    // An empty catalogue is not cached: each replica holds its own copy, and one
    // that cached "nothing" would keep hiding a freshly seeded catalogue.
    if (models.length > 0) {
      this.cache = {
        models,
        expiresAt: now + this.config.fleet.deviceCatalogCacheSeconds * 1000,
      };
    }
    return models;
  }

  async maskPorts(): Promise<number[]> {
    await this.findAll();
    return this.trackerPorts;
  }

  private async fetchAll(): Promise<DeviceCatalogModel[] | null> {
    const headers = this.caller.headers("auth", { tenantId: this.config.fleet.defaultTenant, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return null;

    return orFallback(async () => {
      const response = await axios.get<{ data?: { models?: CatalogModelResponse[]; trackerPorts?: number[] } }>(
        `${this.config.auth.serviceUrl}/auth/internal/device-catalog/models`,
        {
          headers,
          timeout: 3000,
          validateStatus: () => true,
        },
      );

      if (response.status !== 200) return null;
      this.trackerPorts = (response.data?.data?.trackerPorts ?? []).filter((p) => Number.isInteger(p) && p > 0);
      return (response.data?.data?.models ?? [])
        .map((entry) => this.toModel(entry))
        .filter((entry): entry is DeviceCatalogModel => entry !== null);
    }, null, (error) => this.logger.warn(`device_catalog_fetch_failed:${errorMessage(error)}`));
  }

  private toModel(entry: CatalogModelResponse): DeviceCatalogModel | null {
    const protocol = entry.protocolType?.toUpperCase() ?? "";
    if (!entry.manufacturer || !entry.model || !isDeviceProtocol(protocol)) {
      return null;
    }

    return {
      manufacturer: entry.manufacturer,
      model: entry.model,
      deviceType: entry.deviceType ?? null,
      protocol,
      defaultPort: entry.defaultPort ?? null,
      status: entry.status ?? "supported",
      configurationInstructions: entry.configurationInstructions ?? null,
      smsCommands: entry.smsCommands ?? [],
      wiringNotes: entry.wiringNotes ?? null,
      diagramUrls: entry.diagramUrls ?? [],
    };
  }
}
