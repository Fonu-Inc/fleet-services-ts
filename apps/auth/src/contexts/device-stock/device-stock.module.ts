import type { Provider } from '@nestjs/common';
import { DeviceSetupRequestPricingService } from './application/services/device-setup-request-pricing.service';
import { LicencePurchaseService } from './application/services/licence-purchase.service';
import { DeviceSetupStockApprovalService } from './application/services/device-setup-stock-approval.service';
import { DeviceStockOfferCheckoutService } from './application/services/device-stock-offer-checkout.service';
import { DeviceStockOfferLinks } from './application/services/device-stock-offer-links';
import { DeviceStockPurchaseService } from './application/services/device-stock-purchase.service';
import { DeviceStockSweepService } from './application/services/device-stock-sweep.service';
import { DeviceStockWaitlistService } from './application/services/device-stock-waitlist.service';
import { ManufacturerStockImportService } from './application/services/manufacturer-stock-import.service';
import { OnboardingStockHoldService } from './application/services/onboarding-stock-hold.service';
import { StockInstallationService } from './application/services/stock-installation.service';
import { FLEET_SETUP_REQUEST_PORT } from './domain/fleet-setup-request.port';
import { FLEET_STOCK_PORT } from './domain/fleet-stock.port';
import { HttpFleetSetupRequestAdapter } from './infrastructure/fleet/http-fleet-setup-request.adapter';
import { HttpFleetStockAdapter } from './infrastructure/fleet/http-fleet-stock.adapter';
import { DeviceStockAssignmentRepository } from './infrastructure/persistence/device-stock-assignment.repository';
import { DeviceSetupPricingRepository } from './infrastructure/persistence/device-setup-pricing.repository';
import { DeviceStockCheckoutRepository } from './infrastructure/persistence/device-stock-checkout.repository';
import { DeviceStockInventoryRepository } from './infrastructure/persistence/device-stock-inventory.repository';
import { DeviceStockNoticeRepository } from './infrastructure/persistence/device-stock-notice.repository';
import { DeviceStockWaitlistRepository } from './infrastructure/persistence/device-stock-waitlist.repository';
import { ManufacturerStockImportRepository } from './infrastructure/persistence/manufacturer-stock-import.repository';
import { OnboardingStockHoldRepository } from './infrastructure/persistence/onboarding-stock-hold.repository';
import { StockInstallationRepository } from './infrastructure/persistence/stock-installation.repository';
import { DeviceStockWaitlistWorker } from './infrastructure/scheduling/device-stock-waitlist.worker';

export const deviceStockProviders: Provider[] = [
  DeviceStockWaitlistService,
  DeviceStockOfferCheckoutService,
  DeviceSetupStockApprovalService,
  DeviceStockPurchaseService,
  DeviceStockSweepService,
  DeviceStockOfferLinks,
  StockInstallationService,
  DeviceStockWaitlistRepository,
  ManufacturerStockImportService,
  DeviceStockWaitlistWorker,
  DeviceSetupRequestPricingService,
  LicencePurchaseService,
  OnboardingStockHoldService,
  OnboardingStockHoldRepository,
  DeviceStockCheckoutRepository,
  DeviceSetupPricingRepository,
  StockInstallationRepository,
  ManufacturerStockImportRepository,
  DeviceStockAssignmentRepository,
  DeviceStockNoticeRepository,
  DeviceStockInventoryRepository,
  { provide: FLEET_STOCK_PORT, useClass: HttpFleetStockAdapter },
  { provide: FLEET_SETUP_REQUEST_PORT, useClass: HttpFleetSetupRequestAdapter },
];
