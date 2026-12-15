import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, type EventBus } from '@shared/eventbus';
import { errorMessage } from '@shared/errors';
import { emailButton, emailDetails, emailLayout, emailParagraph } from '@shared/mailer';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type InstallationVehicle,
  type StoredDeviceAssignment,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog } from '@auth/installation/domain/ports/device-command-log.port';
import { JOB_DEVICE_LOOKUP, type JobDevice, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { TenantNotificationPublisher, type TenantNotification } from '../../../../tenant-notification.publisher';

export const DEVICE_LIVE_EVENT = 'device.live';

const lagosTime = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });

export type LiveUnit = {
  vehicleName: string;
  plate: string;
  fleetVehicleId: string;
  device: Pick<JobDevice, 'manufacturer' | 'model' | 'imei'>;
  connectedAt: Date;
  orderNumber: string;
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function vehicleName(vehicle: InstallationVehicle): string {
  return [vehicle.make, vehicle.model, vehicle.registrationNumber].map((part) => part?.trim()).filter(Boolean).join(' ');
}

export function liveMapUrl(appUrl: string, fleetVehicleId: string): string {
  return new URL(`/map?vehicle=${encodeURIComponent(fleetVehicleId)}`, appUrl).toString();
}

/** Email and SMS for one unit; the notification service drops channels the tenant has turned off. */
export function deviceLiveMessages(
  unit: LiveUnit,
  customerEmail: string | null,
  phone: string | null,
  appUrl: string,
): Pick<TenantNotification, 'channel' | 'recipient' | 'content' | 'contentType'>[] {
  const subject = `Your tracker on ${unit.plate} is live`;
  const url = liveMapUrl(appUrl, unit.fleetVehicleId);
  const model = [unit.device.manufacturer, unit.device.model].filter(Boolean).join(' ');
  const body = emailParagraph(`The tracker on ${escapeHtml(unit.vehicleName)} is connected and sending its location.`)
    + emailDetails([
      ['Vehicle', escapeHtml(unit.vehicleName)],
      ['Device', escapeHtml(model || 'Tracker')],
      ['IMEI', `•••• ${escapeHtml(unit.device.imei.slice(-4))}`],
      ['Connected', escapeHtml(lagosTime.format(unit.connectedAt))],
      ['Installation', escapeHtml(unit.orderNumber)],
    ])
    + emailButton('View on map', escapeHtml(url));
  return [
    ...(customerEmail
      ? [{ channel: 'email' as const, recipient: customerEmail, content: `${subject}\n\n${emailLayout({ title: subject, body })}`, contentType: 'html' as const }]
      : []),
    ...(phone
      ? [{ channel: 'sms' as const, recipient: phone, content: `FleetPro: The tracker on ${unit.plate} is live and sending its location. See it on the map: ${url}` }]
      : []),
  ];
}

/**
 * Tells the customer a unit is live, once per unit, when it has passed its check and the
 * job's handover has fitted it to their vehicle, so the map link shows something.
 */
@Injectable()
export class NotifyCustomerDeviceLiveUseCase {
  private readonly logger = new Logger(NotifyCustomerDeviceLiveUseCase.name);

  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(TenantNotificationPublisher) private readonly publisher: TenantNotificationPublisher,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(DEVICE_COMMAND_LOG) private readonly log?: DeviceCommandLog,
  ) {}

  /** For a device verified after its job was already complete. */
  async forFleetDevice(fleetDeviceId: string): Promise<void> {
    const unit = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (order) await this.forOrder(order);
  }

  async forOrder(order: StoredInstallationOrder, now: Date = new Date()): Promise<void> {
    if (order.status !== 'completed' || !this.log) return;
    try {
      const units = (await this.orders.findAssignments(order.id)).filter((unit) => unit.fleetDeviceId);
      if (units.length === 0) return;
      const devices = await this.devices.forTenant(order.tenantId, units.map((unit) => unit.fleetDeviceId!));
      if (!devices) return;
      const vehicles = order.applicationId
        ? await this.applications.findVehiclesByApplicationId(order.applicationId)
        : order.stockInstallation?.vehicles ?? [];
      for (const unit of units) {
        const device = devices.get(unit.fleetDeviceId!);
        const vehicle = vehicles.find((candidate) => candidate.id === unit.vehicleId);
        if (!device?.vehicleId || !vehicle || !(await this.ready(unit, device))) continue;
        if (!(await this.log.claimLiveNotice(unit.id, order.id))) continue;
        await this.send(order, {
          vehicleName: vehicleName(vehicle),
          plate: vehicle.registrationNumber,
          fleetVehicleId: device.vehicleId,
          device,
          connectedAt: device.lastSeen ? new Date(device.lastSeen) : now,
          orderNumber: order.orderNumber,
        });
      }
    } catch (error) {
      this.logger.warn(`device_live_notice_failed:${order.orderNumber}:${errorMessage(error)}`);
    }
  }

  private async ready(unit: StoredDeviceAssignment, device: JobDevice): Promise<boolean> {
    if (device.verificationStatus !== 'verified') return false;
    const check = await this.log!.check(unit.id);
    return !check || check.status === 'passed' || check.status === 'skipped';
  }

  private async send(order: StoredInstallationOrder, unit: LiveUnit): Promise<void> {
    const email = order.stockInstallation?.customerEmail
      ?? (order.applicationId ? (await this.applications.findById(order.applicationId))?.businessEmail : null)
      ?? null;
    for (const message of deviceLiveMessages(unit, email, order.siteContactPhone || null, this.config.app.tenantAppUrl)) {
      await this.publisher.notify({ tenantId: order.tenantId, notificationType: 'device_live', ...message });
    }
    await this.bus.publish(`tm.${order.tenantId}.${DEVICE_LIVE_EVENT}`, {
      id: randomUUID(),
      type: DEVICE_LIVE_EVENT,
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: order.tenantId,
      data: {
        vehicle_id: unit.fleetVehicleId,
        vehicle_name: unit.vehicleName,
        plate: unit.plate,
        imei_last4: unit.device.imei.slice(-4),
        connected_at: unit.connectedAt.toISOString(),
      },
    }).catch((error: unknown) => this.logger.warn(`device_live_event_failed:${order.orderNumber}:${errorMessage(error)}`));
  }
}
