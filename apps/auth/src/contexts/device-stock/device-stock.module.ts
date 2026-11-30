import type { Provider } from '@nestjs/common';
import { DeviceSetupRequestPricingService } from './application/services/device-setup-request-pricing.service';
import { DeviceStockWaitlistService } from './application/services/device-stock-waitlist.service';
import { ManufacturerStockImportService } from './application/services/manufacturer-stock-import.service';
import { StockInstallationService } from './application/services/stock-installation.service';
import { DeviceStockWaitlistRepository } from './infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockWaitlistWorker } from './infrastructure/scheduling/device-stock-waitlist.worker';

export const deviceStockProviders: Provider[] = [
  DeviceStockWaitlistService,
  StockInstallationService,
  DeviceStockWaitlistRepository,
  ManufacturerStockImportService,
  DeviceStockWaitlistWorker,
  DeviceSetupRequestPricingService,
];
