import {
  BadRequestException,
  Body,
  ConflictException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { PlatformActorGuard, PlatformOrTrackingGuard } from "./platform-actor.guard";
import { TenantHoldDto, TenantHoldPreviewDto } from "./dto/tenant-hold.dto";
import { Device } from "./contexts/fleet/devices/domain/entities/device.entity";
import type {
  DeviceLifecycleStatus,
  DeviceProtocol,
  DeviceStatus,
} from "./contexts/fleet/devices/domain/entities/device.entity";
import {
  PlatformAssignDevicesDto,
  PlatformAllocateStockDto,
  PlatformRetryProvisioningDto,
  PlatformStockImportDto,
  PlatformUpdateDeviceDto,
  StockOfferHoldDto,
  StockOfferReleaseDto,
  StockOfferTransferDto,
} from "./dto/platform-device.dto";
import { DeviceNotFoundError } from "./contexts/fleet/devices/domain/errors/device-not-found.error";
import { FleetRuleError } from "./contexts/fleet/shared/domain/errors/fleet-rule.error";
import { SuspendDeviceDto } from "./dto/vehicle.dto";
import {
  PlatformSetupRequestAssignDto,
  PlatformSetupRequestDecisionDto,
  PlatformSetupRequestStepDto,
  PlatformPaidOrderDto,
} from "./dto/device-setup-request.dto";
import { BeginJobVerificationDto, InstalledUnitDto, VehiclePapersDto } from "./dto/device-installation.dto";
import { VehicleNotFoundError, VehicleQuotaExceededError } from "./contexts/fleet/vehicles";
import { readSetupRequestCharges, deviceStatusFromLifecycle } from "@shared/devices";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { claimFromStock, devicesStillNeeded, isHealthyStock } from "./contexts/fleet/devices/domain/platform-stock";
import { on, rethrowAs } from "@shared/errors";
import { anyErrorAsBadRequest } from "./fleet-error-rules";
import { InternalFleetControllerBase } from "./internal-fleet-base.controller";

const deviceActionRules = [
  on(DeviceNotFoundError, (error) => new NotFoundException(error.message)),
  on(VehicleNotFoundError, (error) => new NotFoundException(error.message)),
  on(FleetRuleError, (error) => new BadRequestException(error.message)),
  on(VehicleQuotaExceededError, (error) => new ConflictException(error.message)),
];

/** Tracking pages the held-device list; this is the most it may take at once. */
const MAX_HELD_PAGE = 5000;
const DEFAULT_IDENTITY_PAGE = 1000;
const MAX_IDENTITY_PAGE = 5000;

export class InternalDevicesController extends InternalFleetControllerBase {
  /**
   * Suspend a device on the platform's instruction, whatever tenant holds it.
   *
   * Platform-only: the roles here are the internal ones, never a customer's. An
   * administrator acting on a device does not know which tenant it belongs to,
   * which is why this is not on the tenant-scoped devices controller.
   */
  @Post("devices/:deviceId/suspend")
  @UseGuards(PlatformActorGuard)
  async suspendDevice(@Param("deviceId") deviceId: string, @Body() payload: SuspendDeviceDto) {
    const data = await this.runDeviceAction(() =>
      this.suspendDeviceUseCase.execute(deviceId, payload?.reason ?? null),
    );
    return { status: true, message: "Device suspended", data };
  }

  @Post("devices/:deviceId/reinstate")
  @UseGuards(PlatformActorGuard)
  async reinstateDevice(@Param("deviceId") deviceId: string) {
    const data = await this.runDeviceAction(() => this.reinstateDeviceUseCase.execute(deviceId));
    return { status: true, message: "Device reinstated", data };
  }

  /** Permanent, so platform-only like suspension; tenants can only mark a device faulty. */
  @Post("devices/:deviceId/decommission")
  @UseGuards(PlatformActorGuard)
  async decommissionDevice(@Param("deviceId") deviceId: string) {
    const data = await this.runDeviceAction(() => this.decommissionDeviceUseCase.execute(deviceId));
    return { status: true, message: "Device decommissioned", data };
  }

  /**
   * Corrects a device record from the platform inventory.
   *
   * Tenant-scoped editing cannot serve this screen: the administrator does not
   * know which tenant holds the device. The fields are descriptive (make,
   * model, firmware, protocol, service state); assignment has its own route
   * below because it moves the device between tenants.
   */
  @Patch("devices/:deviceId")
  @UseGuards(PlatformActorGuard)
  async updateDevice(@Param("deviceId") deviceId: string, @Body() payload: PlatformUpdateDeviceDto) {
    const device = await this.devices.findByIdAcrossTenants(deviceId);
    if (!device) throw new NotFoundException(`Device ${deviceId} was not found`);

    return rethrowAs(async () => {
      const updated = device.update({
        manufacturer: payload.manufacturer,
        model: payload.model,
        firmwareVersion: payload.firmwareVersion,
        protocol: payload.protocol as DeviceProtocol | undefined,
        port: payload.port,
        lifecycleStatus: payload.lifecycleStatus as DeviceLifecycleStatus | undefined,
        status: payload.status as DeviceStatus | undefined,
      });
      await this.devices.save(updated);
      return { status: true, message: "Device updated", data: updated.toPrimitives() };
    }, anyErrorAsBadRequest);
  }

  /**
   * Records that one or more devices now belong to a tenant.
   *
   * Device assignment in fleet is vehicle assignment, which needs a tenant to
   * scope the lookup. The platform is moving stock between tenants, so it sets
   * the holder and the assigned date directly; the device is then assignable
   * to a vehicle from the tenant's own screen.
   */
  @Post("devices/assign")
  @UseGuards(PlatformActorGuard)
  async assignDevicesToTenant(@Body() payload: PlatformAssignDevicesDto) {
    const found = await Promise.all(
      payload.deviceIds.map((id) => this.devices.findByIdAcrossTenants(id)),
    );
    const missing = payload.deviceIds.filter((_, index) => !found[index]);
    if (missing.length > 0) {
      throw new NotFoundException(`Device ${missing[0]} was not found`);
    }

    const devices = found as Device[];
    for (const device of devices) {
      if (device.tenantId === payload.tenantId) continue;
      if (device.tenantId !== SYSTEM_TENANT_ID || !isHealthyStock(device)) {
        throw new ConflictException(`Device ${device.imei} is not available in platform stock`);
      }
    }

    const now = new Date().toISOString();
    const updated: Device[] = [];
    for (const device of devices) {
      // Retrying a stock transfer must not reset a device already held or fitted.
      if (device.tenantId === payload.tenantId) {
        updated.push(device);
        continue;
      }
      const moved = device.update({
        tenantId: payload.tenantId,
        // The tenant holds the device but no vehicle yet. `assigned` lifecycle
        // requires a vehicle, so the holder is recorded as the operational
        // status and the device stays ready for the tenant to fit.
        lifecycleStatus: "assignable",
        status: "assigned",
        assignedAt: now,
        vehicleId: null,
        holdCause: null,
      });
      if (!(await this.devices.claimStockDevice(device, moved))) {
        throw new ConflictException(`Device ${device.imei} is no longer available in platform stock. Refresh inventory before retrying.`);
      }
      updated.push(moved);
    }

    return {
      status: true,
      message: "Devices assigned",
      data: { tenantId: payload.tenantId, updated: updated.length },
    };
  }

  /**
   * Tops a tenant up to `target` devices from platform stock, oldest first.
   *
   * Platform stock is what the system tenant holds. The target is a total, so
   * a repeat call moves nothing the tenant already has. A device taken by a
   * concurrent caller is skipped, and a short stock moves what exists.
   */
  @Post("devices/allocate-from-stock")
  @UseGuards(PlatformActorGuard)
  async allocateFromStock(@Body() payload: PlatformAllocateStockDto) {
    return this.devices.withTenantAllocationLock(payload.tenantId, () => this.allocateFromStockLocked(payload));
  }

  private async allocateFromStockLocked(payload: PlatformAllocateStockDto) {
    const { held } = await this.devices.countTenantDevices(payload.tenantId);
    const needed = devicesStillNeeded(payload.target, held);
    let deviceIds: string[] = [];

    if (needed > 0) {
      const stock = await this.devices.findHealthyStock({ limit: needed * 2 + 10 });
      const now = new Date().toISOString();
      deviceIds = await claimFromStock(stock, needed, async (device) => {
        const moved = device.update({
          tenantId: payload.tenantId,
          lifecycleStatus: "assignable",
          status: "assigned",
          assignedAt: now,
          vehicleId: null,
          holdCause: null,
        });
        return this.devices.claimStockDevice(device, moved);
      });
    }

    return {
      status: true,
      message: "Devices allocated",
      data: {
        tenantId: payload.tenantId,
        deviceIds,
        held: held + deviceIds.length,
        shortfall: needed - deviceIds.length,
      },
    };
  }

  /** Hands back every unit an onboarding tenant was given but never fitted, so stock is not stranded on an account that is being removed. */
  @Post("tenants/:tenantId/devices/return-to-stock")
  @UseGuards(PlatformActorGuard)
  async returnTenantDevicesToStock(@Param("tenantId") tenantId: string) {
    if (tenantId === SYSTEM_TENANT_ID) throw new BadRequestException("Platform stock cannot be returned to itself");
    const held = (await this.devices.findAll({ tenantId })).filter((device) => device.lifecycleStatus !== "decommissioned");
    const returnable = held.filter((device) => !device.vehicleId && !device.holdCause && device.lifecycleStatus === "assignable");
    let returned = 0;
    for (const device of returnable) {
      const back = device.update({ tenantId: SYSTEM_TENANT_ID, lifecycleStatus: "assignable", status: deviceStatusFromLifecycle("assignable"), assignedAt: null, vehicleId: null, holdCause: null });
      if (await this.devices.claimStockDevice(device, back)) returned += 1;
    }
    return { status: true, message: "Devices returned", data: { tenantId, returned, remaining: held.length - returned } };
  }

  /**
   * Registers devices the platform holds itself, ready for allocate-from-stock.
   *
   * An IMEI already on any account is counted and left untouched, so a repeat
   * call creates nothing. `line` in a rejection is the row's 1-based position
   * in this request.
   */
  @Post("devices/stock/import")
  @UseGuards(PlatformActorGuard)
  async importStock(@Body() payload: PlatformStockImportDto) {
    if (!this.importPlatformStock) throw new ServiceUnavailableException("Stock import is not available");
    const data = await this.importPlatformStock.execute(payload.rows);
    return { status: true, message: "Stock imported", data };
  }

  /** Auth's stock offers reserve platform units here; fleet stays the only writer of device rows. */
  /** Counts auth's onboarding checks against; fleet stays the only reader of device rows. */
  @Get("devices/stock/available")
  @UseGuards(PlatformActorGuard)
  async availablePlatformStock(@Query("manufacturer") manufacturer?: string, @Query("model") model?: string) {
    const available = await this.requireDeviceCounts().freePlatformStock(manufacturer?.trim() || undefined, model?.trim() || undefined);
    return { status: true, message: "success", data: { available } };
  }

  @Get("tenants/:tenantId/device-counts")
  @UseGuards(PlatformActorGuard)
  async tenantDeviceCounts(@Param("tenantId") tenantId: string) {
    return { status: true, message: "success", data: await this.requireDeviceCounts().tenantCounts(tenantId) };
  }

  @Post("devices/stock-offers/hold")
  @UseGuards(PlatformActorGuard)
  async holdForStockOffer(@Body() payload: StockOfferHoldDto) {
    const deviceIds = await this.requireStockOffers().hold(payload.manufacturer, payload.model, payload.quantity, payload.imeis);
    return { status: true, message: "Stock held", data: { deviceIds } };
  }

  @Post("devices/stock-offers/release")
  @UseGuards(PlatformActorGuard)
  async releaseStockOfferHolds(@Body() payload: StockOfferReleaseDto) {
    const released = await this.requireStockOffers().release(payload.deviceIds);
    return { status: true, message: "Stock released", data: { released } };
  }

  @Post("devices/stock-offers/transfer")
  @UseGuards(PlatformActorGuard)
  async transferStockOfferUnits(@Body() payload: StockOfferTransferDto) {
    const deviceIds = await this.requireStockOffers().transfer(payload.tenantId, payload.deviceIds);
    return { status: true, message: "Stock transferred", data: { deviceIds } };
  }

  @Post("devices/stock-offers/return")
  @UseGuards(PlatformActorGuard)
  async returnStockOfferUnits(@Body() payload: StockOfferTransferDto) {
    const deviceIds = await this.requireStockOffers().returnUnits(payload.tenantId, payload.deviceIds);
    return { status: true, message: "Stock returned", data: { deviceIds } };
  }

  /** Auth's platform queue changes setup request status here; fleet is the only writer of the row. */
  @Post("device-setup-requests/:id/decision")
  @UseGuards(PlatformActorGuard)
  async decideSetupRequest(@Param("id") id: string, @Body() p: PlatformSetupRequestDecisionDto) {
    const data = await this.requireSetupRequests().decide(id, p.tenantId, {
      status: p.status, decidedBy: p.decidedBy, reason: p.reason ?? null,
      charges: readSetupRequestCharges(p.charges ?? null), note: p.note ?? null,
    });
    return { status: true, message: "Decision recorded", data };
  }

  @Post("device-setup-requests/:id/installation-started")
  @UseGuards(PlatformActorGuard)
  async startSetupRequestInstallation(@Param("id") id: string, @Body() p: PlatformSetupRequestAssignDto) {
    const data = await this.requireSetupRequests().startInstallation(id, p.tenantId, p.installerId ?? null, p.note ?? null);
    return { status: true, message: "Installation started", data };
  }

  @Post("device-setup-requests/:id/payment-confirmed")
  @UseGuards(PlatformActorGuard)
  async confirmSetupRequestPayment(@Param("id") id: string, @Body() p: PlatformSetupRequestStepDto) {
    const data = await this.requireSetupRequests().confirmPayment(id, p.tenantId, p.note?.trim() || "Payment confirmed");
    return { status: true, message: "Payment confirmed", data };
  }

  @Post("device-setup-requests/:id/paid-order")
  @UseGuards(PlatformActorGuard)
  async recordPaidOrder(@Param("id") id: string, @Body() p: PlatformPaidOrderDto) {
    const data = await this.requireSetupRequests().recordPaidOrder(id, { ...p, note: p.note?.trim() || "Paid order" });
    return { status: true, message: "Paid order recorded", data };
  }

  @Post("device-setup-requests/:id/completed")
  @UseGuards(PlatformActorGuard)
  async completeSetupRequest(@Param("id") id: string, @Body() p: PlatformSetupRequestStepDto) {
    const data = await this.requireSetupRequests().completeInstallation(id, p.tenantId, p.note ?? null);
    return { status: true, message: "Installation completed", data };
  }

  private requireSetupRequests() {
    if (!this.setupRequests) throw new ServiceUnavailableException("Device setup requests are not available");
    return this.setupRequests;
  }

  private requireStockOffers() {
    if (!this.stockOffers) throw new ServiceUnavailableException("Stock offers are not available");
    return this.stockOffers;
  }

  private requireDeviceCounts() {
    if (!this.deviceCounts) throw new ServiceUnavailableException("Device counts are not available");
    return this.deviceCounts;
  }

  /** Gives failed Traccar registrations fresh attempts; the sweeper retries them on its next tick. */
  @Post("devices/retry-provisioning")
  @UseGuards(PlatformActorGuard)
  async retryProvisioning(@Body() payload: PlatformRetryProvisioningDto) {
    if (!this.requeueRegistrations) throw new ServiceUnavailableException("Registration retry is not available");
    const data = await this.requeueRegistrations.execute(payload.deviceIds);
    return { status: true, message: `${data.requeued} registrations re-queued`, data };
  }

  private runDeviceAction<T>(action: () => Promise<T>): Promise<T> {
    return rethrowAs(action, deviceActionRules);
  }

  /** Holds a tenant's devices, vehicles and share links. Nothing is detached or deleted. */
  @Post("tenants/:tenantId/suspend")
  @UseGuards(PlatformActorGuard)
  async suspendTenant(@Param("tenantId") tenantId: string, @Body() payload: TenantHoldDto) {
    const counts = await this.tenantHolds.suspend(tenantId, payload.cause, payload.reason ?? "");
    return { status: true, message: "Tenant assets held", data: { tenantId, ...counts, complete: true } };
  }

  @Post("tenants/:tenantId/reinstate")
  @UseGuards(PlatformActorGuard)
  async reinstateTenant(@Param("tenantId") tenantId: string, @Body() payload: TenantHoldDto) {
    const counts = await this.tenantHolds.reinstate(tenantId, payload.cause);
    return { status: true, message: "Tenant assets released", data: { tenantId, ...counts, complete: true } };
  }

  /** What a suspension would hold, for every listed tenant in one call. */
  @Post("tenants/suspension-preview")
  @UseGuards(PlatformActorGuard)
  async suspensionPreview(@Body() payload: TenantHoldPreviewDto) {
    const items = await this.tenantHolds.preview(payload.tenantIds);
    return { status: true, message: "success", data: { items } };
  }

  /** Every held device, paged, so tracking can heal events it missed. */
  @Get("suspended-devices")
  @UseGuards(PlatformOrTrackingGuard)
  async suspendedDevices(@Query("limit") limit?: string, @Query("cursor") cursor?: string) {
    const size = Math.min(Math.max(Number.parseInt(limit ?? "", 10) || MAX_HELD_PAGE, 1), MAX_HELD_PAGE);
    const data = await this.tenantHolds.heldDevices(size, cursor?.trim() || null);
    return { status: true, message: "success", data };
  }

  /** Every live device's identity, paged by device id, so tracking can fill its IMEI cache. */
  @Get("device-identities")
  @UseGuards(PlatformOrTrackingGuard)
  async deviceIdentities(@Query("limit") limit?: string, @Query("cursor") cursor?: string) {
    const size = Math.min(Math.max(Number.parseInt(limit ?? "", 10) || DEFAULT_IDENTITY_PAGE, 1), MAX_IDENTITY_PAGE);
    const data = await this.identities.page(size, cursor?.trim() || null);
    return { status: true, message: "success", data };
  }

  /** One device's identity by IMEI, for tracking's read-through on a cache miss. */
  @Get("device-identities/:imei")
  @UseGuards(PlatformOrTrackingGuard)
  async deviceIdentity(@Param("imei") imei: string) {
    const data = await this.identities.byImei(imei);
    if (!data) throw new NotFoundException("Device not found");
    return { status: true, message: "success", data };
  }

  /** Register bound trackers on demand, then start device verification for the install job. */
  @Post("tenants/:tenantId/devices/verification")
  @UseGuards(PlatformActorGuard)
  async beginJobVerification(@Param("tenantId") tenantId: string, @Body() payload: BeginJobVerificationDto) {
    const items = await this.handover.beginVerification(tenantId, payload.deviceIds, payload.reconcile);
    return { status: true, message: "success", data: { items } };
  }

  /** An installer completed a job: the unit's vehicle joins the fleet once per registration, with its device. */
  @Post("tenants/:tenantId/installed-units")
  @UseGuards(PlatformActorGuard)
  async installedUnit(@Param("tenantId") tenantId: string, @Body() payload: InstalledUnitDto) {
    const data = await this.runDeviceAction(() => this.handover.handOver(tenantId, payload));
    return { status: true, message: "Unit handed over", data };
  }

  /** A vehicle paper that passed its check in the app; a repeat changes nothing. */
  @Post("tenants/:tenantId/vehicles/:vehicleId/papers")
  @UseGuards(PlatformActorGuard)
  async vehiclePapers(@Param("tenantId") tenantId: string, @Param("vehicleId") vehicleId: string, @Body() payload: VehiclePapersDto) {
    await this.runDeviceAction(() => this.handover.recordPapers(tenantId, vehicleId, payload.papers));
    return { status: true, message: "Papers filed", data: null };
  }
}
