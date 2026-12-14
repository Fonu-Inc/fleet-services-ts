import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';
import type { FleetDeviceCountsPort, StockModel, TenantDeviceCounts } from '../../domain/ports/fleet-device-counts.port';

@Injectable()
export class HttpFleetDeviceCountsAdapter implements FleetDeviceCountsPort {
  private readonly logger = new Logger(HttpFleetDeviceCountsAdapter.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  async freePlatformStock(model?: StockModel): Promise<number> {
    const params = {
      ...(model?.manufacturer ? { manufacturer: model.manufacturer } : {}),
      ...(model?.model ? { model: model.model } : {}),
    };
    return count((await this.get<{ available?: number }>('devices/stock/available', params)).available);
  }

  async tenantCounts(tenantId: string): Promise<TenantDeviceCounts> {
    const data = await this.get<Partial<TenantDeviceCounts>>(`tenants/${encodeURIComponent(tenantId)}/device-counts`);
    return { usable: count(data.usable), held: count(data.held) };
  }

  private async get<T>(path: string, params?: Record<string, string>): Promise<T> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) throw new ServiceUnavailableException('Device service is not configured');
    const response = await axios.get<{ data?: T }>(
      `${this.config.auth.fleetServiceUrl}/fleet/internal/${path}`,
      { headers, params, timeout: 15000, validateStatus: () => true },
    ).catch((error: unknown) => {
      this.logger.warn(`fleet_device_counts_failed:${errorMessage(error)}`);
      return null;
    });
    if (!response || response.status < 200 || response.status >= 300 || !response.data?.data) {
      if (response) this.logger.warn(`fleet_device_counts_refused:${response.status}`);
      throw new ServiceUnavailableException('Device stock could not be checked. Try again.');
    }
    return response.data.data;
  }
}

function count(value: unknown): number {
  return Math.max(0, Number(value ?? 0) || 0);
}
