import { BadRequestException, Get, NotFoundException, Param, Query, UseGuards } from "@nestjs/common";
import { PlatformActorGuard } from "./platform-actor.guard";
import { deviceHeartbeat, heartbeatWindow } from "./contexts/fleet/devices";
import { Device } from "./contexts/fleet/devices/domain/entities/device.entity";
import { DEVICE_LIFECYCLE_LABELS } from "@shared/devices";
import {
  deviceExport,
  driverExport,
  isTenantExportScope,
  TENANT_EXPORT_SCOPES,
  vehicleExport,
  type TenantExportScope,
  type TenantExportTable,
} from "./tenant-export-rows";
import { InternalFleetControllerBase } from "./internal-fleet-base.controller";

/** The tenant drawer shows a handful of rows; an operator manages the rest elsewhere. */
const DRAWER_ROW_LIMIT = 25;
const UNFITTABLE_LIFECYCLE: readonly string[] = ["faulty", "suspended", "decommissioned"];
/** A job lists a handful of units; a page of them at most. */
const MAX_DEVICE_IDS = 100;

/** The forms a number is stored in: bare digits, with a plus, and, for Nigeria, with a local leading zero. */
function phoneVariants(raw: string | undefined): string[] {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return [];
  const local = digits.startsWith("234") ? [`0${digits.slice(3)}`] : [];
  return [digits, `+${digits}`, ...local];
}

export class InternalTenantRecordsController extends InternalFleetControllerBase {
  /**
   * A tenant's fleet, for the platform admin's tenant drawer.
   *
   * Capped rather than paginated: the drawer is a review surface showing a
   * handful of rows, and an administrator who needs the whole roster opens the
   * tenant's own pages. Cross-tenant, so it carries the platform roles.
   */
  @Get("tenants/:tenantId/vehicles")
  @UseGuards(PlatformActorGuard)
  async tenantVehicles(@Param("tenantId") tenantId: string) {
    const vehicles = await this.vehicles.findAll({ tenantId });
    const rows = (vehicles as unknown as Array<Record<string, unknown>>)
      .slice(0, DRAWER_ROW_LIMIT)
      .map((vehicle) => ({
        vehicleId: String(vehicle["id"]),
        registrationNumber: vehicle["registrationNumber"] ?? null,
        make: vehicle["make"] ?? null,
        model: vehicle["model"] ?? null,
        status: vehicle["status"] ?? null,
        vin: vehicle["vin"] ?? null,
        year: vehicle["year"] ?? null,
        vehicleType: vehicle["type"] ?? null,
        capacity: vehicle["capacity"] ?? null,
        capacityUnit: vehicle["capacityUnit"] ?? null,
      }));

    return {
      status: true,
      message: "success",
      // The total is the whole fleet, not the page: the usage bar counts every
      // vehicle even when only twenty-five are listed.
      data: { total: vehicles.length, limit: DRAWER_ROW_LIMIT, items: rows },
    };
  }

  /**
   * The registration plate for each vehicle id asked about, so a platform screen that only
   * holds an id (a SIM's vehicle) can name it. An id that is not this tenant's is left out.
   */
  @Get("tenants/:tenantId/vehicle-labels")
  @UseGuards(PlatformActorGuard)
  async tenantVehicleLabels(@Param("tenantId") tenantId: string, @Query("ids") ids?: string) {
    const wanted = new Set((ids ?? "").split(",").map(id => id.trim()).filter(Boolean).slice(0, 200));
    const vehicles = (await this.vehicles.findAll({ tenantId })) as unknown as Array<Record<string, unknown>>;
    const labels: Record<string, string> = {};
    for (const vehicle of vehicles) {
      const id = String(vehicle["id"]);
      if (wanted.has(id))
        labels[id] = String(vehicle["registrationNumber"] ?? vehicle["plateNumber"] ?? id);
    }
    return { status: true, message: "success", data: { labels } };
  }

  /**
   * Which drivers, in any tenant, list this number. Platform staff use it to
   * tie a WhatsApp conversation to a person; nothing beyond who and where.
   */
  @Get("drivers/by-phone")
  @UseGuards(PlatformActorGuard)
  async driversByPhone(@Query("phone") phone?: string) {
    const numbers = phoneVariants(phone);
    if (numbers.length === 0) throw new BadRequestException("phone is required");
    const found = await this.drivers.findByNumbersAcrossTenants(numbers, DRAWER_ROW_LIMIT);
    const items = (found as unknown as Array<Record<string, unknown>>).map((driver) => ({
      driverId: String(driver["id"]),
      name: driver["name"] ?? null,
      tenantId: String(driver["tenantId"]),
      status: driver["status"] ?? null,
    }));
    return { status: true, message: "success", data: { items } };
  }

  /** How notification reaches one driver: numbers, email and the channel they prefer. */
  @Get("tenants/:tenantId/drivers/:driverId/contact")
  @UseGuards(PlatformActorGuard)
  async driverContact(@Param("tenantId") tenantId: string, @Param("driverId") driverId: string) {
    const driver = await this.drivers.findById(driverId, tenantId);
    if (!driver) throw new NotFoundException("driver not found");
    return {
      status: true,
      message: "success",
      data: {
        driverId: driver.id,
        name: driver.name,
        phone: driver.phone,
        email: driver.email,
        whatsappNumber: driver.contactChannels.whatsappNumber,
        smsNumber: driver.contactChannels.smsNumber,
        preferredChannel: driver.communicationPreference,
      },
    };
  }

  @Get("tenants/:tenantId/drivers")
  @UseGuards(PlatformActorGuard)
  async tenantDrivers(@Param("tenantId") tenantId: string) {
    const drivers = await this.drivers.findAll({ tenantId });
    const rows = (drivers as unknown as Array<Record<string, unknown>>)
      .slice(0, DRAWER_ROW_LIMIT)
      .map((driver) => ({
        driverId: String(driver["id"]),
        name: driver["name"] ?? null,
        phone: driver["phone"] ?? null,
        licenseNumber: driver["licenseNumber"] ?? null,
        status: driver["status"] ?? null,
      }));

    return {
      status: true,
      message: "success",
      data: { total: drivers.length, limit: DRAWER_ROW_LIMIT, items: rows },
    };
  }

  /**
   * With `ids`, the named devices this tenant holds, as the installer's job
   * details show them. A device held by another tenant is left out, which is
   * how auth checks a unit binding belongs to the order's customer.
   */
  @Get("tenants/:tenantId/devices")
  @UseGuards(PlatformActorGuard)
  async tenantDevices(@Param("tenantId") tenantId: string, @Query("ids") ids?: string, @Query("unfitted") unfitted?: string) {
    if (ids !== undefined) return this.devicesByIds(tenantId, ids);
    if (unfitted === "true") return this.unfittedDevices(tenantId);
    const devices = await this.devices.findAll({ tenantId });
    const rows = devices.slice(0, DRAWER_ROW_LIMIT).map((device) => ({
      deviceId: device.id,
      manufacturer: device.manufacturer,
      model: device.model,
      imei: device.imei,
      status: device.status,
      assignedVehicleId: device.vehicleId,
      holdCause: device.holdCause,
      firmwareVersion: device.firmwareVersion ?? null,
      protocol: device.protocol ?? null,
    }));

    return {
      status: true,
      message: "success",
      data: { total: devices.length, limit: DRAWER_ROW_LIMIT, items: rows },
    };
  }

  /**
   * Every row of one resource for a tenant, as columns and rows, for the
   * platform's data export. Uncapped, unlike the drawer lists above.
   */
  @Get("tenants/:tenantId/export/:scope")
  @UseGuards(PlatformActorGuard)
  async tenantExport(@Param("tenantId") tenantId: string, @Param("scope") scope: string) {
    if (!isTenantExportScope(scope)) {
      throw new BadRequestException(`scope must be one of: ${TENANT_EXPORT_SCOPES.join(", ")}`);
    }
    const table = await this.exportTable(tenantId, scope);
    return { status: true, message: "success", data: { scope, total: table.rows.length, ...table } };
  }

  private async exportTable(tenantId: string, scope: TenantExportScope): Promise<TenantExportTable> {
    if (scope === "vehicles") return vehicleExport(await this.vehicles.findAll({ tenantId }));
    if (scope === "drivers") return driverExport(await this.drivers.findAll({ tenantId }));
    return deviceExport(await this.devices.findAll({ tenantId }));
  }

  /** Uncapped: the devices a tenant holds that sit on no vehicle, are not on hold and can still be fitted. */
  private async unfittedDevices(tenantId: string) {
    const devices = await this.devices.findAll({ tenantId });
    const items = devices
      .filter((device) => !device.vehicleId && !device.holdCause && !UNFITTABLE_LIFECYCLE.includes(device.lifecycleStatus))
      .map((device) => ({ deviceId: device.id }));
    return { status: true, message: "success", data: { total: items.length, items } };
  }

  private async devicesByIds(tenantId: string, ids: string) {
    const wanted = idList(ids);
    const [devices, deviceType] = await Promise.all([this.devices.findByIds(tenantId, wanted), this.deviceTypes()]);
    const window = heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds);
    const items = devices.map((device) => ({
      id: device.id,
      name: device.name,
      imei: device.imei,
      manufacturer: device.manufacturer,
      model: device.model,
      status: device.lifecycleStatus,
      statusLabel: DEVICE_LIFECYCLE_LABELS[device.lifecycleStatus],
      deviceType: deviceType(device),
      verificationStatus: device.verificationStatus,
      vehicleId: device.vehicleId ?? null,
      lastSeen: device.lastSeen,
      heartbeat: deviceHeartbeat(device.lastSeen, window),
    }));
    return { status: true, message: "success", data: { total: items.length, items } };
  }

  /** Each device's type from its catalogue model; unknown when the catalogue has none. */
  private async deviceTypes(): Promise<(device: Device) => string | null> {
    const key = (manufacturer: string, model: string) => `${manufacturer.trim().toLowerCase()}|${model.trim().toLowerCase()}`;
    const models = await this.catalog.findAll().catch(() => []);
    const types = new Map(models.map((entry) => [key(entry.manufacturer, entry.model), entry.deviceType]));
    return (device) => types.get(key(device.manufacturer, device.model)) ?? null;
  }

  /**
   * Whether a tenant's devices are reporting; with `deviceIds`, only those.
   *
   * Read from the devices themselves rather than accepted from the caller:
   * this closes the onboarding, and a customer who says the fitting worked is
   * not evidence that the hardware is talking to us.
   */
  @Get("tenants/:tenantId/connectivity")
  @UseGuards(PlatformActorGuard)
  async tenantConnectivity(@Param("tenantId") tenantId: string, @Query("deviceIds") deviceIds?: string) {
    const devices = deviceIds === undefined
      ? await this.devices.findAll({ tenantId })
      : await this.devices.findByIds(tenantId, idList(deviceIds));

    const items = devices.map((device) => ({
      deviceId: device.id,
      imei: device.imei,
      manufacturer: device.manufacturer,
      model: device.model,
      assignedVehicleId: device.vehicleId,
      verificationStatus: device.verificationStatus,
      lastSeen: device.lastSeen,
      reporting: device.verificationStatus === "verified",
    }));

    return {
      status: true,
      message: "success",
      data: {
        total: items.length,
        reporting: items.filter((item) => item.reporting).length,
        items,
      },
    };
  }

  /**
   * A snapshot of one record, for a support ticket's auto-attached context.
   *
   * Read here rather than accepted from the client: a ticket that carries
   * device state the reporter typed is a ticket that can claim a device was
   * offline when it never was, and support would act on it.
   */
  @Get("tenants/:tenantId/context/:resource/:recordId")
  @UseGuards(PlatformActorGuard)
  async contextSnapshot(
    @Param("tenantId") tenantId: string,
    @Param("resource") resource: string,
    @Param("recordId") recordId: string,
  ) {
    const snapshot = await this.buildSnapshot(tenantId, resource, recordId);
    if (!snapshot) throw new NotFoundException("Record not found");

    return { status: true, message: "success", data: snapshot };
  }

  private async buildSnapshot(
    tenantId: string,
    resource: string,
    recordId: string,
  ): Promise<Record<string, unknown> | null> {
    if (resource === "device") return this.deviceSnapshot(tenantId, recordId);
    if (resource === "vehicle") return this.vehicleSnapshot(tenantId, recordId);
    return null;
  }

  /** The wizard may know a device only by its IMEI, so either identifies it. */
  private async deviceSnapshot(tenantId: string, recordId: string): Promise<Record<string, unknown> | null> {
    const device = (await this.devices.findById(recordId, tenantId)) ?? (await this.devices.findByImei(recordId, tenantId));
    if (!device) return null;
    return {
      deviceId: device.id,
      imei: device.imei,
      manufacturer: device.manufacturer,
      model: device.model,
      status: device.status,
      lifecycleStatus: device.lifecycleStatus,
      // Derived from the last fix rather than stored: a device is offline
      // because nothing has arrived, which no column records on its own.
      healthStatus: deviceHeartbeat(device.lastSeen, heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds)),
      lastSeen: device.lastSeen,
    };
  }

  /** Likewise a vehicle by its registration. */
  private async vehicleSnapshot(tenantId: string, recordId: string): Promise<Record<string, unknown> | null> {
    const vehicle = (await this.vehicles.findById(recordId, tenantId))
      ?? (await this.vehicles.findByPlateNumber(recordId, tenantId));
    if (!vehicle) return null;
    const primitives = vehicle as unknown as Record<string, unknown>;
    return {
      vehicleId: vehicle.id,
      registrationNumber: primitives["registrationNumber"] ?? null,
      make: primitives["make"] ?? null,
      model: primitives["model"] ?? null,
      status: primitives["status"] ?? null,
    };
  }
}

function idList(ids: string): string[] {
  return ids.split(",").map((id) => id.trim()).filter(Boolean).slice(0, MAX_DEVICE_IDS);
}
