import type { FleetStockPort } from "@auth/device-stock/domain/fleet-stock.port";
import { DeviceSetupStockApprovalService } from "@auth/device-stock/application/services/device-setup-stock-approval.service";
import { DeviceStockOfferCheckoutService } from "@auth/device-stock/application/services/device-stock-offer-checkout.service";
import { DeviceStockOfferLinks } from "@auth/device-stock/application/services/device-stock-offer-links";
import { DeviceStockPurchaseService } from "@auth/device-stock/application/services/device-stock-purchase.service";
import { DeviceStockSweepService } from "@auth/device-stock/application/services/device-stock-sweep.service";
import { DeviceStockWaitlistService } from "@auth/device-stock/application/services/device-stock-waitlist.service";
import { DeviceStockAssignmentRepository } from "@auth/device-stock/infrastructure/persistence/device-stock-assignment.repository";
import { DeviceStockCheckoutRepository } from "@auth/device-stock/infrastructure/persistence/device-stock-checkout.repository";
import { DeviceStockInventoryRepository } from "@auth/device-stock/infrastructure/persistence/device-stock-inventory.repository";
import { DeviceStockNoticeRepository } from "@auth/device-stock/infrastructure/persistence/device-stock-notice.repository";
import type { DeviceStockWaitlistRepository } from "@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository";
import type { OnboardingStockHoldRepository } from "@auth/device-stock/infrastructure/persistence/onboarding-stock-hold.repository";

type Deps = {
  fleet: FleetStockPort; config: unknown; gateway: unknown; pricing: unknown;
  mailer?: unknown; alerts?: unknown; installations?: unknown; onboardingPayments?: unknown; quotations?: unknown;
  confirmOnboarding?: unknown; applications?: unknown; plans?: unknown; settings?: unknown;
  notifications?: unknown; holds?: OnboardingStockHoldRepository;
};

/** Wires the device-stock services by name; an omitted collaborator is an empty stub, an omitted optional one is absent. */
export function deviceStockServices(repo: DeviceStockWaitlistRepository, d: Deps) {
  const stub = (value: unknown) => (value ?? {}) as never;
  const pricing = d.pricing as object | undefined;
  // Spreading a service instance drops its prototype methods, so only plain stubs get the default.
  if (!pricing || !('coveredBySubscription' in pricing)) d = { ...d, pricing: { coveredBySubscription: async () => false, ...pricing } };
  const checkouts = new DeviceStockCheckoutRepository();
  const assignments = new DeviceStockAssignmentRepository(repo, d.fleet);
  const links = new DeviceStockOfferLinks(stub(d.config));
  const purchases = new DeviceStockPurchaseService(repo, checkouts, stub(d.pricing));
  return {
    waitlist: new DeviceStockWaitlistService(repo, new DeviceStockInventoryRepository(repo), assignments, checkouts, links,
      stub(d.installations), stub(d.onboardingPayments), d.holds),
    offers: new DeviceStockOfferCheckoutService(repo, checkouts, purchases, links, stub(d.config), stub(d.gateway),
      stub(d.applications), stub(d.plans), stub(d.settings), stub(d.pricing), stub(d.alerts), stub(d.onboardingPayments),
      stub(d.quotations), stub(d.confirmOnboarding)),
    approvals: new DeviceSetupStockApprovalService(repo, checkouts, stub(d.pricing), purchases),
    sweep: new DeviceStockSweepService(repo, assignments, new DeviceStockNoticeRepository(repo), purchases, links, stub(d.config),
      stub(d.mailer), stub(d.gateway), stub(d.installations), stub(d.confirmOnboarding), d.notifications as never),
  };
}
