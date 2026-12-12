import { Inject, Injectable, Optional } from '@nestjs/common';
import { OnboardingStockHoldService } from '@auth/device-stock/application/services/onboarding-stock-hold.service';
import { DEVICE_MODEL_CATALOG_REPOSITORY, type DeviceModelCatalogRepository } from '@auth/device-catalog/domain/device-model-catalog.repository';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  assertDeviceRequestsEditable,
  isApplicationEditable,
  requestedDeviceCount,
} from '@auth/onboarding/domain/onboarding-application.support';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
  type StoredOnboardingPayment,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import {
  OnboardingValidationError,
  validateDeviceNotes,
  validateDeviceQuantity,
  validateDeviceUseCase,
} from '@auth/onboarding/domain/onboarding-application.validation';
import { loadApplicationView } from './support/load-application-view';
import { touchApplication } from './support/touch-application';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';
import { OnboardingDeviceInventoryService } from '../services/onboarding-device-inventory.service';

/** Approved and unpaid: the applicant may change devices only. Returns the latest payment so the caller can void a stale checkout. */
async function deviceEditGate(
  application: StoredOnboardingApplication,
  payments: OnboardingPaymentRepository | undefined,
): Promise<{ afterApproval: boolean; latest: StoredOnboardingPayment | null }> {
  const latest = payments ? await payments.findLatestForApplication(application.id) : null;
  assertDeviceRequestsEditable(application, latest);
  return { afterApproval: !isApplicationEditable(application), latest };
}

/** A checkout started for the old order must not be payable at its stale amount. */
async function voidStaleCheckout(payments: OnboardingPaymentRepository | undefined, latest: StoredOnboardingPayment | null) {
  if (payments && latest?.status === 'pending') {
    await payments.settlePending(latest.id, 'failed', null, { method: null, autoReconciled: true });
  }
}

export class DeviceRequestNotFoundError extends Error {
  constructor() {
    super('Device request not found');
    this.name = 'DeviceRequestNotFoundError';
  }
}

@Injectable()
export class RequestApplicationDevicesUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory: OnboardingDeviceInventoryService,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY) private readonly catalog?: DeviceModelCatalogRepository,
    @Optional() @Inject(OnboardingStockHoldService) private readonly holds?: OnboardingStockHoldService,
    @Optional() @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments?: OnboardingPaymentRepository,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    quantity: unknown;
    deviceModelId?: unknown;
    useCase: unknown;
    notes?: unknown;
    confirmAvailableQuantity?: unknown;
    /** Set to change that request in place instead of adding one. */
    requestId?: string;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    const gate = await deviceEditGate(application, this.payments);

    // The body is checked before stock is looked at: a malformed request must be
    // a 400, not a stock answer that reads as though the request was well formed.
    const quantity = validateDeviceQuantity(input.quantity);
    const useCase = validateDeviceUseCase(input.useCase);
    const notes = validateDeviceNotes(input.notes);
    const [vehicles, allRequests] = await Promise.all([
      this.applications.findVehiclesByApplicationId(application.id),
      this.applications.findDeviceRequestsByApplicationId(application.id),
    ]);
    const editing = input.requestId
      ? allRequests.find((request) => request.id === input.requestId)
      : undefined;
    if (input.requestId && !editing) throw new DeviceRequestNotFoundError();
    if (gate.afterApproval && editing) await this.holds?.assertRequestEditable(editing.id);
    // The edited request's own devices are freed for its new quantity.
    const requests = editing ? allRequests.filter((request) => request.id !== editing.id) : allRequests;

    // Each device is fitted to one vehicle, so the fleet on the application is
    // the ceiling. Device quantity and SIM allocation are one plan: a device
    // never reaches the workflow without its matching SIM count.
    const total = requestedDeviceCount(requests) + quantity;
    if (total > vehicles.length) {
      throw new OnboardingValidationError(
        'quantity',
        `Only ${vehicles.length} vehicle(s) have been added, so at most ${vehicles.length} device(s) can be requested`,
      );
    }

    const modelId = input.deviceModelId ?? editing?.deviceModelId;
    const model = typeof modelId === 'string'
      ? (await this.catalog?.findAll())?.find(m => m.id === modelId && m.status === 'supported')
      : null;
    if (modelId !== undefined && modelId !== null && !model) {
      throw new OnboardingValidationError('deviceModelId', 'Select a supported device model');
    }
    if (model && requests.some(r => !r.deviceModelId)) {
      throw new OnboardingValidationError('deviceModelId', 'Select a model on each device request before continuing');
    }
    const stock = await this.inventory.availability(model ?? undefined);
    const requestedForFleet = vehicles.length;
    const requestedForStock = model ? requests.filter(r => r.deviceModelId === model.id).reduce((sum,r)=>sum+r.quantity,quantity) : requestedForFleet;
    const stockShort = stock.tracked && stock.availableQuantity < requestedForStock;
    const confirmed = input.confirmAvailableQuantity === true;

    if (stockShort) {
      // Do not save an order the customer has not been told about. The first
      // answer discloses what is in stock; the same request repeated with
      // confirmAvailableQuantity is the customer accepting that. The full
      // request is then kept, not cut down to the stock: provisioning is manual
      // and waits for stock, and with none on the shelf a reduced order would be
      // an empty one that could never be priced or paid.
      if (!confirmed) {
        return {
          status: true,
          message: 'Requested quantity is not currently available',
          data: {
            requestSaved: false,
            requiresConfirmation: true,
            requestedQuantity: total,
            availableQuantity: stock.availableQuantity,
            simAllocationQuantity: stock.availableQuantity,
            message: `Only ${stock.availableQuantity} device(s) and SIM allocation(s) are currently available. Send the request again with confirmAvailableQuantity set to true to place it anyway; you can join the waitlist for the remainder.`,
          },
        };
      }
    } else if (!model && total !== requestedForFleet) {
      throw new OnboardingValidationError(
        'quantity',
        `Device and SIM allocation must equal the ${requestedForFleet} vehicle(s) on this application`,
      );
    }

    if (gate.afterApproval) await voidStaleCheckout(this.payments, gate.latest);
    const now = new Date();
    const requestId = editing?.id ?? this.idGenerator.generate();
    await this.applications.saveDeviceRequest({
      id: requestId,
      applicationId: application.id,
      quantity,
      useCase,
      notes,
      confirmedAvailableQuantity: stockShort ? stock.availableQuantity : null,
      deviceModelId: model?.id ?? null,
      createdAt: editing?.createdAt ?? now,
      updatedAt: now,
    });

    await this.holds?.recordPick(application.id, requestId, model?.id ?? null, quantity, stock.tracked && !stockShort);
    if (gate.afterApproval) await this.holds?.requestChanged(requestId, false);
    await touchApplication(this.applications, application);

    return {
      status: true,
      message: editing ? 'Device request updated' : 'Device request submitted',
      data: {
        ...(await loadApplicationView(this.applications, application)),
        requestSaved: true,
        requiresConfirmation: false,
        requestedQuantity: total,
        availableQuantity: stock.tracked ? stock.availableQuantity : null,
        simAllocationQuantity: total,
        stockHeld: !!model && stock.tracked && !stockShort,
      },
    };
  }
}

@Injectable()
export class RemoveApplicationDeviceRequestUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Optional() @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments?: OnboardingPaymentRepository,
    @Optional() @Inject(OnboardingStockHoldService) private readonly holds?: OnboardingStockHoldService,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    requestId: string;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    const gate = await deviceEditGate(application, this.payments);

    const request = await this.applications.findDeviceRequestById(
      input.requestId,
    );
    if (!request || request.applicationId !== application.id) {
      throw new DeviceRequestNotFoundError();
    }

    if (gate.afterApproval) {
      await this.holds?.assertRequestEditable(request.id);
      await voidStaleCheckout(this.payments, gate.latest);
    }
    await this.applications.deleteDeviceRequest(request.id);
    if (gate.afterApproval) await this.holds?.requestChanged(request.id, true);

    await touchApplication(this.applications, application);

    return {
      status: true,
      message: 'Device request removed',
      data: await loadApplicationView(this.applications, application),
    };
  }
}
