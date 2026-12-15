import { BadRequestException, Inject, Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { checkDeviceRequestStockInput, parseStockSelections } from "@shared/devices";
import { requireCity, requireState } from "@shared/nigeria";
import { FLEET_RUNTIME, type FleetRuntime } from "@fleet/shared/domain/ports/fleet-runtime.port";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";
import {
  BUNDLE_CATALOG_READER,
  type BundleCatalogReader,
  type SimSelection,
  readBundleCatalog,
  simSelectionProblem,
} from "../../../carriers";
import {
  DeviceSetupRequest,
  setupRequestView,
  type TrackerType,
} from "../../domain/entities/device-setup-request.entity";
import { nextSetupRequestReference } from "../../domain/device-setup-request-reference";
import {
  DEVICE_SETUP_REQUEST_REPOSITORY,
  type DeviceSetupRequestRepository,
} from "../../domain/repositories/device-setup-request.repository";
import { rethrowAs } from "@shared/errors";
import { setupRequestErrorRules } from "./setup-request-error-rules";
import { VehiclePapersGate } from "../../../vehicles/infrastructure/papers/vehicle-papers.gate";

export type CreateDeviceSetupRequestCommand = {
  stockModelId?: string;
  stockFingerprint?: string;
  stockSelections?: unknown;
  waitForRemainder?: boolean;
  tenantId?: string;
  requestedByUserId?: string | null;
  organisationName?: string | null;
  requestingEmail?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  trackerType?: TrackerType | null;
  quantity?: number;
  simRequired?: boolean;
  carrierId?: string | null;
  planType?: string | null;
  bundleId?: string | null;
  vehicleId?: string | null;
  state?: string | null;
  city?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  pickupLocationId?: string | null;
  useCase: string;
  notes?: string | null;
};

@Injectable()
export class CreateDeviceSetupRequestUseCase {
  constructor(
    @Inject(DEVICE_SETUP_REQUEST_REPOSITORY)
    private readonly repository: DeviceSetupRequestRepository,
    @Inject(FLEET_RUNTIME)
    private readonly runtime: FleetRuntime,
    @Inject(BUNDLE_CATALOG_READER)
    private readonly catalog: BundleCatalogReader,
    @Optional() @Inject(VehiclePapersGate) private readonly papers?: VehiclePapersGate,
  ) {}

  async review(modelId: unknown, quantity: unknown, useCase: unknown, selections: unknown) {
    if (!this.repository.reviewStock) throw new ServiceUnavailableException("Device inventory is unavailable.");
    return this.repository.reviewStock({ ...checkDeviceRequestStockInput(modelId, quantity, useCase), selections: parseStockSelections(selections ?? []) });
  }

  async execute(command: CreateDeviceSetupRequestCommand) {
    // In-memory mode is used in tests and local demos; real submissions require
    // a fresh review against physical inventory.
    const reviewed = this.repository.saveReviewed && command.stockFingerprint
      ? await this.review(command.stockModelId, command.quantity, command.useCase, command.stockSelections) : null;
    if (this.repository.saveReviewed && !reviewed) throw new BadRequestException("Review device stock before submitting a request.");
    const model = reviewed?.lines[0];
    await this.assertSimSelection(command);
    const state = command.state?.trim() ? requireState(command.state) : null;
    const city = command.city?.trim() ? requireCity(command.city, state, false) : null;
    const tenantId = command.tenantId ?? this.runtime.getDefaultTenantId();
    if (command.vehicleId) await this.papers?.assertCleared(tenantId, command.vehicleId);
    const referenceNumber = await nextSetupRequestReference((reference) =>
      this.repository.referenceExists(reference),
    );
    return rethrowAs(async () => {
      const request = DeviceSetupRequest.create({
        id: this.runtime.generateId(),
        tenantId,
        requestedByUserId: command.requestedByUserId ?? null,
        organisationName: command.organisationName ?? null,
        requestingEmail: command.requestingEmail ?? null,
        referenceNumber,
        manufacturer: model?.manufacturer ?? command.manufacturer ?? null,
        model: model?.model ?? command.model ?? null,
        trackerType: command.trackerType ?? null,
        quantity: command.quantity,
        simRequired: command.simRequired,
        carrierId: command.carrierId ?? null,
        planType: command.planType ?? null,
        bundleId: command.bundleId ?? null,
        vehicleId: command.vehicleId ?? null,
        state,
        city,
        preferredDate: command.preferredDate ?? null,
        preferredTime: command.preferredTime ?? null,
        pickupLocationId: command.pickupLocationId ?? null,
        useCase: command.useCase,
        notes: command.notes ?? null,
      });
      if (this.repository.saveReviewed && command.stockFingerprint && reviewed) {
        await this.repository.saveReviewed(request, {
          ...checkDeviceRequestStockInput(command.stockModelId, command.quantity, command.useCase),
          selections: parseStockSelections(command.stockSelections ?? []),
        }, command.stockFingerprint, command.waitForRemainder === true);
      } else {
        await this.repository.save(request);
      }
      return setupRequestView(request);
    }, setupRequestErrorRules);
  }

  // Outside the rule try/catch so an auth outage stays a 503, not a 400.
  private async assertSimSelection(selection: SimSelection) {
    if (!selection.carrierId && !selection.bundleId) return;
    const problem = simSelectionProblem(await readBundleCatalog(this.catalog), selection);
    if (problem) throw new FleetRuleError(problem);
  }
}
