import type { Device } from "../../domain/entities/device.entity";
import type {
  DeviceIdentityAction,
  DeviceIdentityEventPublisher,
} from "../../domain/ports/device-identity-event.publisher";

/**
 * Best-effort identity emit: a broker outage must never fail the device
 * lifecycle operation that triggered it.
 */
export async function emitDeviceIdentity(
  publisher: DeviceIdentityEventPublisher,
  device: Device,
  action: DeviceIdentityAction,
): Promise<void> {
  // A stock-offer reservation is not a suspension.
  const suspension = device.holdCause === "stock_offer" ? null : device.holdCause;
  try {
    await publisher.publish({
      tenant_id: device.tenantId,
      device_id: device.id,
      imei: device.imei,
      manufacturer: device.manufacturer,
      model: device.model,
      vehicle_id: device.vehicleId,
      action,
      suspended: suspension !== null,
      suspension_cause: suspension,
    });
  } catch {
    // swallow — identity propagation is eventually reconciled, not transactional.
  }
}
