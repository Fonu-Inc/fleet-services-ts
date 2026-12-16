import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredDeviceAssignment,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { INSTALLATION_JOB_READER, type InstallationJobReader } from '@auth/installation/domain/installation-job.reader';
import { JOB_DEVICE_LOOKUP, type JobDevice, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { JOB_DEVICE_GUIDES, type JobDeviceGuide, type JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import { DEVICE_COMMAND_LOG, type CheckTelemetry, type DeviceCheck, type DeviceCommandLog } from '@auth/installation/domain/ports/device-command-log.port';
import { DEVICE_LINK, type DeviceLink } from '@auth/installation/domain/ports/device-link.port';
import { TERMINAL_JOB_STATUSES } from '@auth/installation/domain/installation-order';
import { mismatchMessage, type SettingMismatch } from '@auth/installation/domain/device-check';
import {
  REPORTS_JUDGED, judgeTelemetry, telemetryFacts, type DeviceTelemetry, type ExpectedIntervals,
} from '@auth/installation/domain/device-telemetry';
import { resolveSetupValues } from '@auth/installation/domain/platform-values';
import { TrackerConnectionsService } from '../services/tracker-connections.service';
import { ChecklistAutoTicker } from '../services/checklist-auto-ticker.service';
import { NotifyDeviceVerificationUseCase } from './notify-device-verification.use-case';
import { NotifyCustomerDeviceLiveUseCase } from './notify-customer-device-live.use-case';

const TELEMETRY_WINDOW_MS = 3 * 3_600_000;

export type UnitContext = {
  order: StoredInstallationOrder;
  unit: StoredDeviceAssignment;
  device: JobDevice | null;
  guide: JobDeviceGuide | null;
  partnerId: string | null;
};

const sameModel = (guide: JobDeviceGuide, manufacturer: string, model: string) =>
  `${guide.manufacturer}|${guide.model}`.toLowerCase() === `${manufacturer}|${model}`.toLowerCase();

/** Fonu staff's view: what the device read back and what was expected, values and raw replies included. */
export function toCheckView(check: DeviceCheck | null) {
  if (!check) return null;
  return {
    status: check.status,
    reason: check.reason,
    online: check.online,
    gpsFix: check.gpsFix,
    readBack: check.readBack,
    expected: check.expected,
    mismatches: check.mismatches,
    corrected: check.corrected,
    gprssetReply: check.gprssetReply,
    paramReply: check.paramReply,
    telemetry: check.telemetry ?? null,
    startedAt: check.startedAt.toISOString(),
    finishedAt: check.finishedAt?.toISOString() ?? null,
  };
}

/** The installer's view: the telemetry the check judged; older checks keep their read-back fields. Never the server, port or raw replies. */
export function toInstallerCheckView(check: DeviceCheck | null) {
  if (!check) return null;
  const answered = check.readBack !== null;
  const matches = (expected: unknown, field: SettingMismatch['field']) =>
    !expected || !answered ? null : !check.mismatches.some((m) => m.field === field);
  const reason = check.reason?.startsWith('Wrong ') && check.mismatches[0] ? mismatchMessage(check.mismatches[0]) : check.reason;
  return {
    status: check.status,
    reason,
    online: check.online,
    gpsFix: check.gpsFix,
    answered,
    gprsOn: check.readBack?.gprsOn ?? null,
    expectedKnown: Boolean(check.expected?.host || check.expected?.port || check.expected?.apn),
    serverMatches: matches(check.expected?.host, 'server host'),
    portMatches: matches(check.expected?.port, 'server port'),
    apnMatches: matches(check.expected?.apn, 'apn'),
    mismatches: check.mismatches.map((m) => mismatchMessage(m)),
    corrected: check.corrected,
    lastReportAt: check.telemetry?.lastReportAt ?? null,
    externalPower: check.telemetry?.externalPower ?? null,
    ignition: check.telemetry?.ignition ?? null,
    signal: check.telemetry?.signal ?? null,
    satellites: check.telemetry?.satellites ?? null,
    observedIntervalSeconds: check.telemetry?.observedIntervalSeconds ?? null,
    expectedIntervalSeconds: check.telemetry?.expectedIntervalSeconds ?? null,
    carrier: check.telemetry?.carrier ?? null,
    carrierBlocked: check.telemetry?.carrierBlocked ?? false,
    startedAt: check.startedAt.toISOString(),
    finishedAt: check.finishedAt?.toISOString() ?? null,
  };
}

/** Judges a fitted tracker from its telemetry: reporting to us, not carrier-blocked, a recent GPS fix and the expected interval. */
@Injectable()
export class DeviceCheckUseCases {
  private readonly logger = new Logger(DeviceCheckUseCases.name);

  constructor(
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLATION_JOB_READER) private readonly jobs: InstallationJobReader,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(JOB_DEVICE_GUIDES) private readonly guides: JobDeviceGuides,
    @Inject(DEVICE_COMMAND_LOG) private readonly log: DeviceCommandLog,
    @Inject(DEVICE_LINK) private readonly link: DeviceLink,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(NotifyDeviceVerificationUseCase) private readonly notify: NotifyDeviceVerificationUseCase,
    @Optional() @Inject(NotifyCustomerDeviceLiveUseCase) private readonly live?: NotifyCustomerDeviceLiveUseCase,
    @Optional() @Inject(TrackerConnectionsService) private readonly connections?: TrackerConnectionsService,
    @Optional() @Inject(ChecklistAutoTicker) private readonly ticker?: ChecklistAutoTicker,
  ) {}

  async unitContext(order: StoredInstallationOrder, unit: StoredDeviceAssignment, installerPartnerId: string | null = null): Promise<UnitContext> {
    const device = unit.fleetDeviceId ? (await this.devices.forTenant(order.tenantId, [unit.fleetDeviceId]))?.get(unit.fleetDeviceId) ?? null : null;
    const manufacturer = device?.manufacturer ?? unit.expectedManufacturer ?? '';
    const model = device?.model ?? unit.expectedModel ?? '';
    const row = (await this.jobs.list({ orderId: order.id }, { page: 1, limit: 1 })).items[0] ?? null;
    const partnerId = row?.partner?.id ?? installerPartnerId;
    const guide = (await this.guides.forModels(partnerId, [{ manufacturer, model }])).find((g) => sameModel(g, manufacturer, model)) ?? null;
    return { order, unit, device, guide, partnerId };
  }

  /** The intervals the model should report at: the catalogue override, else the platform's recommendation. */
  expectedIntervals(ctx: Pick<UnitContext, 'guide'>): ExpectedIntervals {
    const values = ctx.guide?.setupValues ?? resolveSetupValues(this.config.trackerSetup.ranges, this.config.trackerSetup.apn);
    return { moving: values.intervalMovingSeconds, parked: values.intervalParkedSeconds };
  }

  async telemetry(imei: string, now: Date = new Date()): Promise<DeviceTelemetry | null> {
    if (this.connections) return this.connections.telemetry(imei, now);
    return (await this.link.telemetry?.(imei, new Date(now.getTime() - TELEMETRY_WINDOW_MS), REPORTS_JUDGED).catch(() => null)) ?? null;
  }

  /** Starts a check for the fleet device's unit on its open job, without waiting for it. */
  startForFleetDevice(fleetDeviceId: string): void {
    void this.forFleetDevice(fleetDeviceId).catch((error) => this.logger.warn(`device_check_failed:${fleetDeviceId}:${errorMessage(error)}`));
  }

  private async forFleetDevice(fleetDeviceId: string): Promise<void> {
    const unit = await this.orders.findAssignmentByFleetDeviceId(fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (!unit || !order) return;
    if (!order.installerId || TERMINAL_JOB_STATUSES.includes(order.status)) {
      await this.live?.forUnit(order, unit);
      return;
    }
    await this.run(await this.unitContext(order, unit));
  }

  /** False when a check is already running on the unit. */
  async begin(ctx: UnitContext): Promise<boolean> {
    if (!(await this.log.startCheck(ctx.unit.id, ctx.order.id, new Date()))) return false;
    void this.execute(ctx).catch((error) => this.logger.warn(`device_check_failed:${ctx.unit.id}:${errorMessage(error)}`));
    return true;
  }

  async run(ctx: UnitContext): Promise<void> {
    if (!(await this.log.startCheck(ctx.unit.id, ctx.order.id, new Date()))) return;
    await this.execute(ctx);
  }

  private async execute(ctx: UnitContext): Promise<void> {
    const check: DeviceCheck = {
      assignmentId: ctx.unit.id, orderId: ctx.order.id, status: 'running', reason: null, online: null, gpsFix: null,
      readBack: null, expected: null, mismatches: [], corrected: false, gprssetReply: null, paramReply: null,
      startedAt: new Date(), finishedAt: null, telemetry: null,
    };
    try {
      await this.inspect(ctx, check);
    } catch (error) {
      check.status = 'failed';
      check.reason = 'The check could not finish. Run it again';
      this.logger.warn(`device_check_error:${ctx.unit.id}:${errorMessage(error)}`);
    }
    check.finishedAt = new Date();
    await this.log.saveCheck(check);
    if (ctx.unit.fleetDeviceId) {
      const t = check.telemetry;
      await this.ticker?.sync(ctx.order, t ? new Map([[ctx.unit.fleetDeviceId, { externalPower: t.externalPower, at: t.lastReportAt ? new Date(t.lastReportAt) : null }]]) : new Map());
    }
    if (check.status === 'passed' || check.status === 'skipped') await this.live?.forUnit(ctx.order, ctx.unit);
    if (check.status === 'failed' && ctx.device) {
      await this.notify.execute({
        eventId: `device-check:${ctx.unit.id}:${check.startedAt.getTime()}`,
        tenantId: ctx.order.tenantId,
        deviceId: ctx.device.id,
        outcome: 'failed',
        device: { manufacturer: ctx.device.manufacturer, model: ctx.device.model, imei: ctx.device.imei },
        reason: check.reason ?? undefined,
      });
    }
  }

  private async inspect(ctx: UnitContext, check: DeviceCheck): Promise<void> {
    const imei = ctx.device?.imei;
    if (!imei) {
      check.status = 'failed';
      check.reason = 'Bind the device to this unit first';
      return;
    }
    const now = new Date();
    const telemetry = await this.telemetry(imei, now);
    if (!telemetry) {
      check.status = 'failed';
      check.reason = 'The tracking server could not be reached. Run the check again';
      return;
    }
    if (!telemetry.configured) {
      check.status = 'skipped';
      check.reason = 'The tracking server is not set up here, so only telemetry is checked';
      return;
    }
    const carrier = (await this.connections?.evaluateCarrier(imei, telemetry, now)) ?? { carrier: null, blocked: false };
    const facts = telemetryFacts(telemetry, this.expectedIntervals(ctx), now);
    const verdict = judgeTelemetry(facts, carrier.blocked);
    check.online = facts.reporting;
    check.gpsFix = facts.gpsFix;
    check.telemetry = toCheckTelemetry(facts, carrier);
    check.status = verdict.status;
    check.reason = verdict.reason;
  }
}

function toCheckTelemetry(facts: ReturnType<typeof telemetryFacts>, carrier: { carrier: CheckTelemetry['carrier']; blocked: boolean }): CheckTelemetry {
  return {
    lastReportAt: facts.lastReportAt?.toISOString() ?? null,
    ignition: facts.ignition,
    externalPower: facts.externalPower,
    signal: facts.signal,
    satellites: facts.satellites,
    reports: facts.reports,
    observedIntervalSeconds: facts.observedIntervalSeconds,
    expectedIntervalSeconds: facts.expectedIntervalSeconds,
    carrier: carrier.carrier,
    carrierBlocked: carrier.blocked,
  };
}
