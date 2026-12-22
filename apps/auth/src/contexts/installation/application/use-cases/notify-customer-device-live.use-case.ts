import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, signNotification, type EventBus } from '@shared/eventbus';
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
import {
  DEVICE_COMMAND_LOG, type DeviceCommandLog, type NoticeChannelStatus, type UnitNoticeKind,
} from '@auth/installation/domain/ports/device-command-log.port';
import { INSTALLATION_FLEET, type InstallationFleet } from '@auth/installation/domain/ports/installation-fleet.port';
import { JOB_DEVICE_LOOKUP, type JobDevice, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { InstalledSimRegistrar } from '@auth/sims/application/services/installed-sim.registrar';
import { TenantNotificationPublisher, type TenantNotification } from '../../../../tenant-notification.publisher';

export const DEVICE_LIVE_EVENT = 'device.live';
export const DEVICE_COMMUNICATING_EVENT = 'device.communicating';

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

/** The email for one unit; the in-app notice goes out as a DEVICE_LIVE_EVENT. */
export function deviceLiveMessages(
  unit: LiveUnit,
  customerEmail: string | null,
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
  ];
}

/** The email when a unit first sends verified data during its job; the in-app notice is a DEVICE_COMMUNICATING_EVENT. */
export function deviceCommunicatingMessages(
  plate: string,
  customerEmail: string | null,
): Pick<TenantNotification, 'channel' | 'recipient' | 'content' | 'contentType'>[] {
  const subject = `Your tracker on ${plate} is now communicating with FleetPro`;
  const body = emailParagraph(`The tracker being fitted to ${escapeHtml(plate)} has sent its first data to FleetPro. The installer is finishing the setup; we will tell you when it is live.`);
  return [
    ...(customerEmail
      ? [{ channel: 'email' as const, recipient: customerEmail, content: `${subject}\n\n${emailLayout({ title: subject, body })}`, contentType: 'html' as const }]
      : []),
  ];
}

/**
 * Fits a unit's device to the customer's vehicle once it has passed its check, then tells the
 * customer it is live, once per unit. A failed link sends nothing; the completion handover retries it.
 * Each notice's outcome is stored per unit, so a failed send shows to staff and the sweep tries it again.
 */
@Injectable()
export class NotifyCustomerDeviceLiveUseCase {
  private readonly logger = new Logger(NotifyCustomerDeviceLiveUseCase.name);

  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(INSTALLATION_FLEET) private readonly fleet: InstallationFleet,
    @Inject(TenantNotificationPublisher) private readonly publisher: TenantNotificationPublisher,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(DEVICE_COMMAND_LOG) private readonly log?: DeviceCommandLog,
    @Optional() @Inject(InstalledSimRegistrar) private readonly sims?: InstalledSimRegistrar,
  ) {}

  /** A device fleet verified where no device check runs for it. */
  async forFleetDevice(fleetDeviceId: string, now: Date = new Date()): Promise<void> {
    const unit = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (unit && order) await this.forUnit(order, unit, now);
  }

  /** The unit passed: link it to the vehicle, then tell the customer. */
  async forUnit(order: StoredInstallationOrder, unit: StoredDeviceAssignment, now: Date = new Date()): Promise<void> {
    if (order.status === 'cancelled') return;
    await this.run(order, [unit], true, now);
  }

  /** Tells the customer once per unit that its tracker sent its first verified data. */
  async communicating(fleetDeviceId: string, now: Date = new Date()): Promise<boolean> {
    if (!this.log?.claimNotice) return false;
    const unit = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (!unit || !order || order.status === 'cancelled' || order.status === 'completed') return false;
    const vehicles = order.applicationId
      ? await this.applications.findVehiclesByApplicationId(order.applicationId)
      : order.stockInstallation?.vehicles ?? [];
    const plate = vehicles.find((v) => v.id === unit.vehicleId)?.registrationNumber;
    if (!plate) return false;
    const claim = await this.log.claimNotice(unit.id, order.id, 'communicating', now);
    if (!claim) return false;
    const email = await this.customerEmail(order);
    const sends: { channel: string; send: () => Promise<unknown> }[] = deviceCommunicatingMessages(plate, email).map((message) => ({
      channel: message.channel,
      send: () => this.publisher.notify({ tenantId: order.tenantId, notificationType: 'device_communicating', ...message }),
    }));
    sends.push({
      channel: 'in_app',
      send: () => this.publishEvent(order.tenantId, DEVICE_COMMUNICATING_EVENT, { device_id: fleetDeviceId, plate, order_number: order.orderNumber }),
    });
    return this.deliver(order, unit, 'communicating', claim.sentChannels, sends, now);
  }

  /**
   * Sends each channel not sent on an earlier try and stores every channel's outcome, so a retry re-sends only
   * the channels that failed.
   */
  private async deliver(
    order: StoredInstallationOrder, unit: StoredDeviceAssignment, kind: UnitNoticeKind, alreadySent: string[],
    sends: { channel: string; send: () => Promise<unknown> }[], now: Date,
  ): Promise<boolean> {
    const channels: Record<string, NoticeChannelStatus> = {};
    const errors: string[] = [];
    for (const { channel, send } of sends) {
      if (alreadySent.includes(channel)) continue;
      try {
        await send();
        channels[channel] = 'sent';
      } catch (error) {
        channels[channel] = 'failed';
        errors.push(`${channel}: ${errorMessage(error)}`);
      }
    }
    const sent = errors.length === 0;
    await this.log!.settleNotice?.(unit.id, kind, { sent, error: sent ? null : errors.join('; '), channels }, now)
      .catch((error: unknown) => this.logger.error(`device_${kind}_notice_settle_failed:${order.orderNumber}:${unit.id}:${errorMessage(error)}`));
    if (!sent) this.logger.error(`device_${kind}_notice_failed:${order.orderNumber}:${unit.id}:${errors.join('; ')}`);
    return sent;
  }

  /** Completed orders whose live notice never went out (or failed): tries them again. */
  async retryMissing(now: Date = new Date(), days = 14): Promise<number> {
    if (!this.log?.ordersMissingLiveNotice) return 0;
    const ids = await this.log.ordersMissingLiveNotice(new Date(now.getTime() - days * 86_400_000), 50);
    for (const id of ids) {
      const order = await this.orders.findById(id);
      if (order) await this.forOrder(order, now);
    }
    return ids.length;
  }

  /** After the completion handover linked every unit: tells the customer about any not yet told. */
  async forOrder(order: StoredInstallationOrder, now: Date = new Date()): Promise<void> {
    if (order.status !== 'completed') return;
    await this.run(order, await this.orders.findAssignments(order.id), false, now);
  }

  private async run(order: StoredInstallationOrder, all: StoredDeviceAssignment[], link: boolean, now: Date): Promise<void> {
    if (!this.log) return;
    try {
      const units = all.filter((unit) => unit.fleetDeviceId);
      if (units.length === 0) return;
      const ids = units.map((unit) => unit.fleetDeviceId!);
      const vehicles = order.applicationId
        ? await this.applications.findVehiclesByApplicationId(order.applicationId)
        : order.stockInstallation?.vehicles ?? [];
      let devices = await this.devices.forTenant(order.tenantId, ids);
      if (!devices) return;
      const ready: StoredDeviceAssignment[] = [];
      for (const unit of units) {
        const device = devices.get(unit.fleetDeviceId!);
        const vehicle = vehicles.find((candidate) => candidate.id === unit.vehicleId);
        if (!device || !vehicle || !(await this.ready(unit, device))) continue;
        if (link && !device.vehicleId && !(await this.link(order, unit, vehicle))) continue;
        ready.push(unit);
      }
      if (ready.length === 0) return;
      if (link) devices = (await this.devices.forTenant(order.tenantId, ids)) ?? devices;
      for (const unit of ready) {
        const device = devices.get(unit.fleetDeviceId!)!;
        const vehicle = vehicles.find((candidate) => candidate.id === unit.vehicleId)!;
        if (!device.vehicleId) continue;
        await this.registerSim(order, unit, device, vehicle);
        const live: LiveUnit = {
          vehicleName: vehicleName(vehicle),
          plate: vehicle.registrationNumber,
          fleetVehicleId: device.vehicleId,
          device,
          connectedAt: device.lastSeen ? new Date(device.lastSeen) : now,
          orderNumber: order.orderNumber,
        };
        if (!this.log.claimNotice) {
          if (await this.log.claimLiveNotice(unit.id, order.id)) await this.deliver(order, unit, 'live', [], await this.liveSends(order, live), now);
          continue;
        }
        const claim = await this.log.claimNotice(unit.id, order.id, 'live', now);
        if (claim) await this.deliver(order, unit, 'live', claim.sentChannels, await this.liveSends(order, live), now);
      }
    } catch (error) {
      this.logger.error(`device_live_notice_failed:${order.orderNumber}:${errorMessage(error)}`);
    }
  }

  private async customerEmail(order: StoredInstallationOrder): Promise<string | null> {
    return order.stockInstallation?.customerEmail
      ?? (order.applicationId ? (await this.applications.findById(order.applicationId))?.businessEmail : null)
      ?? null;
  }

  /** The fitted unit's SIM goes on the customer's SIM list; a failure here never holds back the notice. */
  private async registerSim(order: StoredInstallationOrder, unit: StoredDeviceAssignment, device: JobDevice, vehicle: InstallationVehicle) {
    if (!this.sims || !this.log) return;
    try {
      const msisdn = await this.log.simNumber(unit.id, device.imei ?? null);
      if (!msisdn) return;
      await this.sims.register({
        tenantId: order.tenantId,
        msisdn,
        fleetDeviceId: unit.fleetDeviceId!,
        imei: device.imei ?? null,
        fleetVehicleId: device.vehicleId ?? null,
        deviceName: vehicleName(vehicle) || null,
      });
    } catch (error) {
      this.logger.warn(`installed_sim_register_failed:${order.orderNumber}:${unit.id}:${errorMessage(error)}`);
    }
  }

  private async link(order: StoredInstallationOrder, unit: StoredDeviceAssignment, vehicle: InstallationVehicle): Promise<boolean> {
    try {
      await this.fleet.handOver(order.tenantId, { deviceId: unit.fleetDeviceId!, vehicle });
      return true;
    } catch (error) {
      this.logger.warn(`device_live_link_failed:${order.orderNumber}:${unit.id}:${errorMessage(error)}`);
      return false;
    }
  }

  private async ready(unit: StoredDeviceAssignment, device: JobDevice): Promise<boolean> {
    if (device.verificationStatus !== 'verified') return false;
    const check = await this.log!.check(unit.id);
    return !check || check.status === 'passed' || check.status === 'skipped';
  }

  private async liveSends(order: StoredInstallationOrder, unit: LiveUnit): Promise<{ channel: string; send: () => Promise<unknown> }[]> {
    const email = await this.customerEmail(order);
    const messages = deviceLiveMessages(unit, email, this.config.app.tenantAppUrl).map((message) => ({
      channel: message.channel,
      send: () => this.publisher.notify({ tenantId: order.tenantId, notificationType: 'device_live', ...message }),
    }));
    return [...messages, {
      channel: 'in_app',
      send: () => this.publishEvent(order.tenantId, DEVICE_LIVE_EVENT, {
        vehicle_id: unit.fleetVehicleId,
        vehicle_name: unit.vehicleName,
        plate: unit.plate,
        imei_last4: unit.device.imei.slice(-4),
        connected_at: unit.connectedAt.toISOString(),
      }),
    }];
  }

  /** Signed so the notification service also pushes it to the customer's phone. */
  private publishEvent(tenantId: string, type: string, data: Record<string, unknown>) {
    const envelope = { id: randomUUID(), type, version: 1, occurred_at: new Date().toISOString(), tenant_id: tenantId, data };
    const secret = this.config.eventSigningSecret;
    return this.bus.publish(`tm.${tenantId}.${type}`, secret ? signNotification(secret, envelope) : envelope);
  }
}
