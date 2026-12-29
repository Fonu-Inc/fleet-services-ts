import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';
import type { FleetStockPort, StockImportOutcome, StockUnit } from '../../domain/fleet-stock.port';

@Injectable()
export class HttpFleetStockAdapter implements FleetStockPort {
  private readonly logger = new Logger(HttpFleetStockAdapter.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  async importUnits(units: StockUnit[]): Promise<StockImportOutcome> {
    const data = await this.post<Partial<StockImportOutcome>>('stock/import', { rows: units }, 120000);
    return { created: data.created ?? 0, skippedExisting: data.skippedExisting ?? 0, rejectedTotal: data.rejectedTotal ?? 0 };
  }

  async holdUnits(manufacturer: string, model: string, quantity: number, imeis?: string[]): Promise<string[]> {
    return (await this.post<{ deviceIds?: string[] }>('stock-offers/hold', { manufacturer, model, quantity, imeis })).deviceIds ?? [];
  }

  async releaseUnits(deviceIds: string[]): Promise<void> {
    if (deviceIds.length) await this.post('stock-offers/release', { deviceIds });
  }

  async transferUnits(tenantId: string, deviceIds: string[]): Promise<string[]> {
    if (!deviceIds.length) return [];
    return (await this.post<{ deviceIds?: string[] }>('stock-offers/transfer', { tenantId, deviceIds })).deviceIds ?? [];
  }

  async returnUnits(tenantId: string, deviceIds: string[]): Promise<string[]> {
    if (!deviceIds.length) return [];
    return (await this.post<{ deviceIds?: string[] }>('stock-offers/return', { tenantId, deviceIds })).deviceIds ?? [];
  }

  private async post<T>(path: string, body: unknown, timeout = 30000): Promise<T> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) throw new ServiceUnavailableException('Device service is not configured');
    const response = await axios.post<{ data?: T }>(
      `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/${path}`,
      body,
      { headers, timeout, maxBodyLength: Infinity, validateStatus: () => true },
    ).catch((error: unknown) => {
      this.logger.warn(`fleet_stock_${path}_failed:${error instanceof Error ? error.message : 'unknown'}`);
      return null;
    });
    if (!response || response.status < 200 || response.status >= 300 || !response.data?.data) {
      if (response) this.logger.warn(`fleet_stock_${path}_refused:${response.status}`);
      throw new ServiceUnavailableException('Device stock could not be updated. Try again.');
    }
    return response.data.data;
  }
}
