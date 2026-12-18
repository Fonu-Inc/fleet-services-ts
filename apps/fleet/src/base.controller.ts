import { BadRequestException, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { errorMessage, orFallback, rethrowAs } from "@shared/errors";
import { Inject } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { clientIpFrom, type IncomingLike } from "@shared/http";
import { randomUUID } from "node:crypto";
import { AuditLogService, type AuditEntityType } from "./audit-log.service";
import { fleetUseCaseRules } from "./fleet-error-rules";
import { registrationKey } from "./contexts/fleet/waybills/domain/vehicle-registration";
import { ownedDriverIdsFrom } from "./contexts/fleet/drivers/domain/driver-roster";
import { hasNoTenantAccess } from "@shared/access";
import { Role } from "@shared/rbac";

export type FleetRequestContext = {
  user?: {
    tenantId?: string;
    userId?: string;
    role?: string;
    email?: string;
    service?: string;
    organizationType?: string | null;
  };
  ip?: string;
  headers?: IncomingLike["headers"];
  socket?: IncomingLike["socket"];
};

/** The part of the Express response a file download writes to. */
export type DownloadResponse = {
  setHeader(name: string, value: string | number): unknown;
  send(body: unknown): unknown;
};

export abstract class BaseFleetController {
  protected readonly logger = new Logger(this.constructor.name);

  // Property-injected so no subclass constructor has to pass it along.
  @Inject(AppConfigService) protected readonly appConfig?: AppConfigService;

  constructor(
    protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
  ) {}

  /**
   * Defence in depth only: an owner operator outside their own organisation
   * is refused before any handler runs, but if one ever got here they would
   * be limited to vehicles they own. Everyone else sees the whole tenant.
   */
  protected ownerOperatorIdFromRequest(req: FleetRequestContext): string | undefined {
    if (req.user?.service || req.user?.role !== Role.OWNER_OPERATOR) return undefined;
    if (!hasNoTenantAccess(req.user.role, req.user.organizationType)) return undefined;
    return req.user?.userId ?? "__no_owner_operator__";
  }

  /**
   * Who owns a vehicle the caller adds: an owner operator owns their own, even in their own organisation.
   * Anyone else adding to an owner-operator organisation leaves it to the use case, which uses that organisation's owner.
   */
  protected vehicleOwnerFromRequest(req: FleetRequestContext): string | undefined {
    if (req.user?.service || req.user?.role !== Role.OWNER_OPERATOR) return undefined;
    return req.user.userId ?? this.ownerOperatorIdFromRequest(req);
  }

  /**
   * The ids of the vehicles an owner operator owns, or null for every other
   * role. Vehicle ids scope anything hung off a vehicle: positions, geofence
   * alerts, devices.
   */
  protected async ownedVehicleIdsVia(
    lister: { execute(query: { tenantId: string; ownerOperatorId?: string }): Promise<unknown[]> },
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId) return null;

    const vehicles = (await lister.execute({ tenantId, ownerOperatorId })) as Array<{ id: string }>;
    return new Set(vehicles.map((vehicle) => vehicle.id));
  }

  /**
   * The registrationKey()s of an owner operator's own vehicles, or null for
   * every other role. Waybills and invoices name a vehicle by its plate, not
   * its id, so this is their scoping key.
   */
  protected async ownedRegistrationKeysVia(
    lister: { execute(query: { tenantId: string; ownerOperatorId?: string }): Promise<unknown[]> },
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId) return null;

    const vehicles = (await lister.execute({ tenantId, ownerOperatorId })) as Array<{ plateNumber?: string }>;
    return new Set(vehicles.map((vehicle) => registrationKey(vehicle.plateNumber)).filter(Boolean));
  }

  /** An owner operator may act only on their own vehicles; a stranger's reads as not found. */
  protected async assertOwnsVehicle(
    lister: { execute(query: { tenantId: string; ownerOperatorId?: string }): Promise<unknown[]> },
    tenantId: string,
    vehicleId: string,
    req: FleetRequestContext,
  ): Promise<void> {
    this.assertAmongOwned(await this.ownedVehicleIdsVia(lister, tenantId, req), [vehicleId]);
  }

  /** Refuses, as not found, any vehicle outside the owned set. Null owns everything. */
  protected assertAmongOwned(owned: ReadonlySet<string> | null, vehicleIds: Iterable<string>): void {
    if (owned === null) return;
    for (const vehicleId of vehicleIds) {
      if (!owned.has(vehicleId)) throw new NotFoundException("Vehicle not found");
    }
  }

  protected async ownedVehicleIdsFor(
    repository: { findAllByOwnerOperatorId(ownerOperatorId: string, tenantId: string): Promise<Array<{ id: string }>> },
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId) return null;

    const vehicles = await repository.findAllByOwnerOperatorId(ownerOperatorId, tenantId);
    return new Set(vehicles.map((vehicle) => vehicle.id));
  }

  /** Drivers a limited owner operator may see: those on their own vehicles. Null when unrestricted. */
  protected async ownedDriverIdsFor(
    vehicles: { findAllByOwnerOperatorId(ownerOperatorId: string, tenantId: string): Promise<Array<{ id: string }>> },
    drivers: { findAll(filters: { tenantId: string }): Promise<Array<{ id: string; assignedVehicleId: string | null }>> },
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    const ownedVehicles = await this.ownedVehicleIdsFor(vehicles, tenantId, req);
    if (!ownedVehicles) return null;
    return ownedDriverIdsFrom(ownedVehicles, await drivers.findAll({ tenantId }));
  }

  protected tenantIdFromRequest(req: FleetRequestContext): string {
    const tenantId = req.user?.tenantId?.trim();
    if (!tenantId) {
      throw new UnauthorizedException("Tenant context is missing from the access token");
    }
    return tenantId;
  }

  protected async recordActivity(
    req: FleetRequestContext,
    activity: {
      entityType: AuditEntityType;
      entityId: string;
      action: string;
      summary: string;
      metadata?: Record<string, unknown>;
      service?: string;
      occurredAt?: string;
    },
  ): Promise<void> {
    await orFallback(async () => {
      const tenantId = this.tenantIdFromRequest(req);
      const actorId = req.user?.userId ?? "system";
      const actorRole = req.user?.role ?? "system";
      const occurredAt = activity.occurredAt ?? new Date().toISOString();
      const ipAddress = this.clientIp(req);
      const agent = req.headers?.["user-agent"];
      const userAgent = typeof agent === "string" && agent.trim() ? agent.slice(0, 300) : null;
      const metadata = { ...(activity.metadata ?? {}), ...(ipAddress ? { ipAddress } : {}), ...(userAgent ? { userAgent } : {}) };

      await this.auditLog.record({
        tenantId,
        entityType: activity.entityType,
        entityId: activity.entityId,
        action: activity.action,
        actorId,
        metadata,
        occurredAt,
      });

      await this.bus.publish(`tm.${tenantId}.activity.logged`, {
        id: randomUUID(),
        type: "activity.logged",
        version: 1,
        occurred_at: occurredAt,
        tenant_id: tenantId,
        actor: { id: actorId, role: actorRole },
        data: {
          service: activity.service ?? "fleet",
          action: activity.action,
          entity_type: activity.entityType,
          entity_id: activity.entityId,
          summary: activity.summary,
          metadata,
        },
      });
    }, undefined, (error) => this.logger.warn(`fleet_activity_log_failed:${activity.action}:${errorMessage(error)}`));
  }

  private clientIp(req: FleetRequestContext): string | null {
    if (!this.appConfig || !req.headers) return null;
    const { trustedProxies, clientIpHeader } = this.appConfig.audit;
    return clientIpFrom({ headers: req.headers, socket: req.socket }, { trustedProxies, header: clientIpHeader });
  }

  protected parseOptionalBoolean(
    value: string | undefined,
    field: string,
  ): boolean | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (value === "true") {
      return true;
    }
    if (value === "false") {
      return false;
    }
    throw new BadRequestException(`${field} must be either "true" or "false"`);
  }

  protected runFleetUseCase<T>(fn: () => Promise<T>): Promise<T> {
    return rethrowAs(fn, fleetUseCaseRules);
  }
}
