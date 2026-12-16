import { randomUUID } from 'node:crypto';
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
import { DEVICE_COMMAND_LOG, type DeviceCheck, type DeviceCommandLog, type DeviceCommandSend } from '@auth/installation/domain/ports/device-command-log.port';
import { DEVICE_LINK, type DeviceLink } from '@auth/installation/domain/ports/device-link.port';
import { TERMINAL_JOB_STATUSES } from '@auth/installation/domain/installation-order';
import {
  QUEUED_NOTE,
  compareSettings,
  expectedApn,
  hasRecentFix,
  judge,
  matchReply,
  mismatchMessage,
  parseGprsSettings,
  replyWindowMs,
  serverCommand,
  type ExpectedSettings,
  type GprsSettings,
  type SettingMismatch,
} from '@auth/installation/domain/device-check';
import { usesProxy } from '@auth/installation/domain/tracker-ports';
import { TrackerPortsService } from '../services/tracker-ports.service';
import { NotifyDeviceVerificationUseCase } from './notify-device-verification.use-case';
import { NotifyCustomerDeviceLiveUseCase } from './notify-customer-device-live.use-case';

const POLL_MS = 3_000;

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
    startedAt: check.startedAt.toISOString(),
    finishedAt: check.finishedAt?.toISOString() ?? null,
  };
}

/** The installer's view: whether each setting matches, never the server address, port or raw replies. */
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
    mismatches: check.mismatches.map((m) => mismatchMessage(m, check.expected)),
    corrected: check.corrected,
    startedAt: check.startedAt.toISOString(),
    finishedAt: check.finishedAt?.toISOString() ?? null,
  };
}

/** Reads a fitted tracker's settings back over GPRS, fixes the server and APN once if they are wrong, and judges the unit. */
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
    @Optional() @Inject(TrackerPortsService) private readonly ports?: TrackerPortsService,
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

  /** With the proxy on, a proxied model is expected on its pool port, and its enrolment port is accepted until the check moves it. */
  async expected(ctx: UnitContext): Promise<ExpectedSettings> {
    const { guide } = ctx;
    const base: ExpectedSettings = {
      host: this.config.fleet.telemetryIngestHost || null,
      port: guide?.serverPort ?? null,
      apn: guide ? expectedApn(guide.commands) : null,
    };
    const proxy = (await this.ports?.proxyPorts()) ?? null;
    if (!guide || !ctx.unit.fleetDeviceId || !this.ports || !usesProxy(guide.serverPort, proxy)) return base;
    const pool = await this.ports.poolPortFor(ctx.unit.fleetDeviceId, ctx.device?.imei ?? null);
    return pool ? { ...base, port: pool, enrollingPorts: proxy.enrolling } : base;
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
      startedAt: new Date(), finishedAt: null,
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
    const state = await this.link.state(imei);
    if (!state) {
      check.status = 'failed';
      check.reason = 'The tracking server could not be reached. Run the check again';
      return;
    }
    if (!state.configured) {
      check.status = 'skipped';
      check.reason = 'The tracking server is not set up here, so only telemetry is checked';
      return;
    }
    check.online = state.online;
    const expected = await this.expected(ctx);
    check.expected = expected;
    const expectedKnown = Boolean(expected.host || expected.port || expected.apn);

    if (state.online) {
      const first = await this.ask(ctx, imei, 'GPRSSET#');
      check.gprssetReply = first;
      check.readBack = first ? parseGprsSettings(first) : null;
      check.mismatches = check.readBack ? compareSettings(check.readBack, expected) : [];
      if (check.mismatches.length && (await this.correct(ctx, imei, check.readBack!, expected))) {
        check.corrected = true;
        const again = await this.ask(ctx, imei, 'GPRSSET#');
        check.gprssetReply = again ?? check.gprssetReply;
        check.readBack = again ? parseGprsSettings(again) : check.readBack;
        check.mismatches = check.readBack ? compareSettings(check.readBack, expected) : check.mismatches;
      }
      check.paramReply = await this.ask(ctx, imei, 'PARAM#');
    }

    const latest = await this.link.state(imei);
    check.online = latest?.online ?? check.online;
    check.gpsFix = hasRecentFix(latest?.gpsFix ?? state.gpsFix, new Date());
    const verdict = judge({
      online: Boolean(check.online),
      readBack: check.readBack,
      mismatches: check.mismatches,
      expectedKnown,
      gpsFix: check.gpsFix,
      expected,
    });
    check.status = verdict.status;
    check.reason = verdict.reason;
  }

  /** Sends the server and APN commands the read-back showed were wrong. False when there was nothing it could fix. */
  private async correct(ctx: UnitContext, imei: string, actual: GprsSettings, expected: ExpectedSettings): Promise<boolean> {
    const fixes: string[] = [];
    const serverWrong = compareSettings(actual, { ...expected, apn: null }).some((m) => m.field === 'server host' || m.field === 'server port');
    if (serverWrong && expected.host && expected.port) fixes.push(serverCommand(expected.host, expected.port));
    if (expected.apn && compareSettings(actual, { host: null, port: null, apn: expected.apn }).length) fixes.push(`APN,${expected.apn}#`);
    for (const command of fixes) await this.ask(ctx, imei, command);
    return fixes.length > 0;
  }

  /** Sends one command over GPRS, records it, and waits for its reply. */
  private async ask(ctx: UnitContext, imei: string, command: string): Promise<string | null> {
    const sentAt = new Date();
    const send: DeviceCommandSend = {
      id: randomUUID(), orderId: ctx.order.id, assignmentId: ctx.unit.id, command, via: 'gprs', status: 'awaiting_reply',
      reply: null, replyAt: null, error: null, sentBy: null, sentAt,
    };
    const outcome = await this.link.send(imei, command);
    if (!outcome.sent) {
      await this.log.record({ ...send, status: 'failed', error: outcome.reason });
      return null;
    }
    if (outcome.queued) send.error = QUEUED_NOTE;
    await this.log.record(send);
    const windowMs = replyWindowMs(send);
    const deadline = sentAt.getTime() + windowMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const reply = matchReply(sentAt, (await this.link.state(imei, sentAt))?.replies ?? [], windowMs);
      if (reply) {
        await this.log.settle(send.id, 'replied', reply.text, reply.at);
        return reply.text;
      }
    }
    await this.log.settle(send.id, 'no_reply', null, null);
    return null;
  }
}
