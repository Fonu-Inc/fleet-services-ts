import { BadRequestException, ConflictException, Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { DEVICE_STOCK_TRANSACTION_LOCK, readSetupRequestCharges, reviewDeviceRequestStock, type DeviceRequestStockInput } from "@shared/devices";
import {
  DeviceSetupRequest,
  setupRequestSearchFields,
  type DeviceSetupRequestStatus,
  type TrackerType,
} from "../../domain/entities/device-setup-request.entity";
import type {
  DeviceSetupRequestFilters,
  DeviceSetupRequestRepository,
} from "../../domain/repositories/device-setup-request.repository";
import {
  DeviceSetupRequestRecord,
  getFleetOrm,
} from "../../../shared/infrastructure/persistence/fleet-orm";
import { DEVICE_STOCK_PORT, type DeviceStockPort } from "../../domain/ports/device-stock.port";

@Injectable()
export class MikroDeviceSetupRequestRepository implements DeviceSetupRequestRepository {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DEVICE_STOCK_PORT) private readonly stock: DeviceStockPort,
  ) {}

  async reviewStock(input: DeviceRequestStockInput) {
    return reviewDeviceRequestStock((await getFleetOrm(this.config.db)).em.fork(), SYSTEM_TENANT_ID, input);
  }

  async saveReviewed(request: DeviceSetupRequest, input: DeviceRequestStockInput, fingerprint: string, waitForRemainder: boolean) {
    const orm = await getFleetOrm(this.config.db);
    await orm.em.fork().transactional(async em => {
      await em.execute("select pg_advisory_xact_lock(?)", [DEVICE_STOCK_TRANSACTION_LOCK]);
      const review = await reviewDeviceRequestStock(em, SYSTEM_TENANT_ID, input);
      const line = review.lines[0]!;
      if (review.fingerprint !== fingerprint ||
        input.selections.length !== line.replacements.length ||
        input.selections.some(s => !line.replacements.some(r => r.modelId === s.modelId && r.quantity === s.quantity)))
        throw new ConflictException("Device stock changed. Review your selections before submitting again.");
      if (line.waiting && !waitForRemainder) throw new BadRequestException("Choose alternatives or join the waitlist for the remaining devices.");
      const p = request.toPrimitives();
      if (p.manufacturer !== line.manufacturer.trim() || p.model !== line.model.trim()) throw new ConflictException("The model changed. Review stock again.");
      if (!p.requestingEmail || !/^[^\s@]+@[^\s@]+$/.test(p.requestingEmail)) throw new BadRequestException("A valid account email is required for stock offers.");
      await this.persist(em, request);
      // Last before commit, so an auth refusal leaves no request behind.
      await this.stock.recordReview({ requestId: p.id, tenantId: p.tenantId, modelId: input.modelId, mix: review.mix, waitForRemainder });
    });
  }

  async saveTransition(request: DeviceSetupRequest, previousStatus: DeviceSetupRequestStatus) {
    const orm = await getFleetOrm(this.config.db);
    const p = request.toPrimitives();
    await orm.em.fork().transactional(async em => {
      await em.execute("select pg_advisory_xact_lock(?)", [DEVICE_STOCK_TRANSACTION_LOCK]);
      if (await this.stock.isStockManaged(p.id, p.tenantId)) throw new ConflictException("Manage stock offers from your offer link. The installer completes paid setup requests.");
      const rows = await em.execute<{id:string}[]>(
        "update fleet_device_setup_requests set status=?,timeline=?::jsonb,updated_at=now() where id=? and tenant_id=? and status=? returning id",
        [p.status, JSON.stringify(p.timeline), p.id, p.tenantId, previousStatus],
      );
      if (!rows.length) throw new ConflictException("The request changed. Refresh and try again.");
    });
  }

  async saveStatusChange(request: DeviceSetupRequest, previousStatus: DeviceSetupRequestStatus): Promise<boolean> {
    const p = request.toPrimitives();
    const changed = await (await getFleetOrm(this.config.db)).em.fork().nativeUpdate(
      DeviceSetupRequestRecord,
      { id: p.id, tenantId: p.tenantId, status: previousStatus },
      {
        status: p.status,
        timeline: p.timeline,
        assignedTo: p.assignedTo ?? null,
        charges: p.charges ?? null,
        decidedBy: p.decidedBy ?? null,
        decidedAt: p.decidedAt ? new Date(p.decidedAt) : null,
        decisionReason: p.decisionReason ?? null,
        updatedAt: new Date(p.updatedAt),
      },
    );
    return changed > 0;
  }

  async save(request: DeviceSetupRequest): Promise<void> {
    return this.persist((await getFleetOrm(this.config.db)).em.fork(), request);
  }

  private async persist(em: ReturnType<Awaited<ReturnType<typeof getFleetOrm>>["em"]["fork"]>, request: DeviceSetupRequest) {
    const p = request.toPrimitives();
    await em.upsert(DeviceSetupRequestRecord, {
      id: p.id,
      tenantId: p.tenantId,
      requestedByUserId: p.requestedByUserId ?? null,
      organisationName: p.organisationName ?? null,
      requestingEmail: p.requestingEmail ?? null,
      referenceNumber: p.referenceNumber,
      manufacturer: p.manufacturer ?? null,
      model: p.model ?? null,
      trackerType: p.trackerType ?? null,
      quantity: p.quantity,
      simRequired: p.simRequired,
      carrierId: p.carrierId ?? null,
      planType: p.planType ?? null,
      bundleId: p.bundleId ?? null,
      vehicleId: p.vehicleId ?? null,
      state: p.state ?? null,
      city: p.city ?? null,
      preferredDate: p.preferredDate ?? null,
      preferredTime: p.preferredTime ?? null,
      pickupLocationId: p.pickupLocationId ?? null,
      useCase: p.useCase,
      notes: p.notes ?? null,
      status: p.status,
      timeline: p.timeline,
      assignedTo: p.assignedTo ?? null,
      charges: p.charges ?? null,
      decidedBy: p.decidedBy ?? null,
      decidedAt: p.decidedAt ? new Date(p.decidedAt) : null,
      decisionReason: p.decisionReason ?? null,
      createdAt: new Date(p.createdAt),
      updatedAt: new Date(p.updatedAt),
    });
  }

  async findAll(filters: DeviceSetupRequestFilters): Promise<DeviceSetupRequest[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(
      DeviceSetupRequestRecord,
      {
        tenantId: filters.tenantId,
        ...(filters?.status ? { status: filters.status } : {}),
      },
      { orderBy: { createdAt: "desc" } },
    );

    const requests = records.map((record) => this.toDomain(record));
    const query = filters?.query?.trim().toLowerCase();
    if (!query) return requests;
    return requests.filter((request) =>
      setupRequestSearchFields(request.toPrimitives()).some((value) => value.toLowerCase().includes(query)),
    );
  }

  async findById(id: string, tenantId: string): Promise<DeviceSetupRequest | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(DeviceSetupRequestRecord, { id, tenantId });
    return record ? this.toDomain(record) : null;
  }

  async referenceExists(referenceNumber: string): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    return (await orm.em.fork().count(DeviceSetupRequestRecord, { referenceNumber })) > 0;
  }

  async deleteById(id: string, tenantId: string): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    await em.nativeDelete(DeviceSetupRequestRecord, { id, tenantId });
  }

  private toDomain(record: DeviceSetupRequestRecord): DeviceSetupRequest {
    return DeviceSetupRequest.fromPrimitives({
      id: record.id,
      tenantId: record.tenantId,
      requestedByUserId: record.requestedByUserId ?? null,
      organisationName: record.organisationName ?? null,
      requestingEmail: record.requestingEmail ?? null,
      referenceNumber: record.referenceNumber,
      manufacturer: record.manufacturer ?? null,
      model: record.model ?? null,
      trackerType: (record.trackerType as TrackerType | null) ?? null,
      quantity: record.quantity,
      simRequired: record.simRequired,
      carrierId: record.carrierId ?? null,
      planType: record.planType ?? null,
      bundleId: record.bundleId ?? null,
      vehicleId: record.vehicleId ?? null,
      state: record.state ?? null,
      city: record.city ?? null,
      preferredDate: record.preferredDate ?? null,
      preferredTime: record.preferredTime ?? null,
      pickupLocationId: record.pickupLocationId ?? null,
      useCase: record.useCase,
      notes: record.notes ?? null,
      status: record.status as DeviceSetupRequestStatus,
      assignedTo: record.assignedTo ?? null,
      charges: readSetupRequestCharges(record.charges),
      decidedBy: record.decidedBy ?? null,
      decidedAt: record.decidedAt?.toISOString() ?? null,
      decisionReason: record.decisionReason ?? null,
      timeline: (record.timeline ?? []).map((t) => ({
        status: t.status as DeviceSetupRequestStatus,
        at: t.at,
        note: t.note ?? null,
      })),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    });
  }
}
