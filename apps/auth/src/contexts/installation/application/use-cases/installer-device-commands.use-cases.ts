import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredDeviceAssignment,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import { JOB_DEVICE_GUIDES, type JobDeviceGuide, type JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog, type DeviceCommandSend } from '@auth/installation/domain/ports/device-command-log.port';
import { smsUri } from '@auth/installation/domain/device-check';
import { stepValues, type StepValue } from '@auth/installation/domain/platform-values';
import { telemetryFacts, type Carrier } from '@auth/installation/domain/device-telemetry';
import { carrierBlocked } from '@auth/installation/domain/tracker-connection';
import { TrackerConnectionsService } from '../services/tracker-connections.service';
import { ChecklistAutoTicker } from '../services/checklist-auto-ticker.service';
import { ServerDetailsAlert } from '../services/server-details-alert.service';
import { INSTALLER_SETUP_ORDER, maskEndpoint, revealsEndpoint, type CommandPurpose, type ServerEndpoint } from '@shared/devices';
import { installerPort, type ProxyPorts } from '@auth/installation/domain/tracker-ports';
import { TrackerPortsService } from '../services/tracker-ports.service';
import { DeviceCheckUseCases, toInstallerCheckView } from './device-check.use-cases';
import { InstallationJobConflictError } from '@auth/installation/domain/installation-job.errors';
import {
  DeviceCommandError,
  MAX_SENDS_PER_HOUR,
  MIN_SECONDS_BETWEEN_SENDS,
  SEND_COMMAND_STATUSES,
  checkedSimNumber,
  fillCommand,
  inputsFor,
  needsMissingServerDetails,
  SERVER_DETAILS_MISSING,
  redact,
  savedCommand,
  savedCommandName,
  setupSystemValues,
  type SystemValues,
} from '@auth/installation/domain/device-command';
import { installerJob } from './support/current-installer';
import type { DeviceIndex } from './support/installation-job.views';

const SERVER_SETTINGS = 'Server settings';
const HIDDEN_ERROR = 'The tracking server reported an error';

export class DeviceCommandSendFailedError extends Error {
  constructor(detail: string) {
    super(`The command could not be sent: ${detail}`);
    this.name = 'DeviceCommandSendFailedError';
  }
}

export type UnitLiveView = {
  connected: boolean;
  onPermanentPort: boolean | null;
  carrier: Carrier | null;
  carrierBlocked: boolean;
  lastReportAt: string | null;
  gpsFix: boolean;
  externalPower: boolean | null;
  ignition: boolean | null;
  signal: number | null;
  satellites: number | null;
  observedIntervalSeconds: number | null;
  expectedIntervalSeconds: { moving: number; parked: number };
};

export type SendDeviceCommandInput = { unit?: unknown; command?: unknown; values?: unknown; simNumber?: unknown };

const SMS_MAX_LENGTH = 160;
const NOT_SENDABLE = 'Set off to the customer or start the installation to send commands to the device';

function canSend(order: StoredInstallationOrder): boolean {
  return (SEND_COMMAND_STATUSES as readonly string[]).includes(order.status);
}

/** A send as the installer sees it: the saved command's name or a safe label. Replies on old rows stay readable unless they show the server. */
export function toSendView(send: DeviceCommandSend, endpoint: ServerEndpoint, commands: { name: string; command: string }[] = []) {
  const name = savedCommandName(send.command, commands);
  const label = name && !revealsEndpoint(name, endpoint) ? name : revealsEndpoint(send.command, endpoint) ? SERVER_SETTINGS : name ?? send.command;
  const replyHidden = revealsEndpoint(send.reply, endpoint);
  return {
    id: send.id, command: label, via: send.via, status: send.status, reply: replyHidden ? null : send.reply, replyHidden,
    replyAt: send.replyAt?.toISOString() ?? null, error: revealsEndpoint(send.error, endpoint) ? HIDDEN_ERROR : send.error,
    sentAt: send.sentAt.toISOString(),
  };
}

/** Fonu staff's view of a send: the text as sent (password still masked) and the raw reply. */
export function toAdminSendView(send: DeviceCommandSend) {
  return {
    id: send.id, command: send.command, via: send.via, status: send.status, reply: send.reply,
    replyAt: send.replyAt?.toISOString() ?? null, error: send.error, sentBy: send.sentBy, sentAt: send.sentAt.toISOString(),
  };
}

const sameModel = (guide: JobDeviceGuide, manufacturer: string | null, model: string | null) =>
  `${guide.manufacturer}|${guide.model}`.toLowerCase() === `${manufacturer ?? ''}|${model ?? ''}`.toLowerCase();

/** The values the installer's view treats as known: real ones only go into the sms: body. */
function knownValues(guide: Pick<JobDeviceGuide, 'smsPasswordSet' | 'setupValues'>, serverAddress: string | null, port: number | null): SystemValues {
  return {
    server_address: serverAddress || null,
    server_port: port ? String(port) : null,
    imei: 'known',
    password: guide.smsPasswordSet ? 'known' : null,
    ...setupSystemValues(guide.setupValues),
  };
}

export type SetupStep = {
  purpose: CommandPurpose; name: string; command: string; inputs: string[]; values: StepValue[];
  /** Why the step cannot be sent yet; the other steps still can. */
  blocked?: string;
};

/** The required setup commands in the order the installer sends them, masked; the model's other commands stay available as extras. */
export function setupSteps(guide: JobDeviceGuide | undefined | null, endpoint: ServerEndpoint, system: SystemValues): SetupStep[] {
  if (!guide) return [];
  const mask = (text: string) => maskEndpoint(text, endpoint);
  return INSTALLER_SETUP_ORDER.flatMap((purpose) => {
    const found = guide.commands.find((c) => c.purpose === purpose);
    if (!found) return [];
    const command = mask(found.command);
    const name = mask(found.name);
    return [{
      purpose, name: revealsEndpoint(name, endpoint) ? SERVER_SETTINGS : name, command, inputs: inputsFor(command, system),
      values: stepValues(found.command, guide.setupValues),
      ...(purpose === 'server_setup' && (!system.server_address || !system.server_port || needsMissingServerDetails(command, system))
        ? { blocked: SERVER_DETAILS_MISSING } : {}),
    }];
  });
}

/** What the installer sees to send setup commands: whether they can now, and each unit's SIM and recent sends. */
export async function commandSetupView(
  log: DeviceCommandLog,
  order: StoredInstallationOrder,
  assignments: StoredDeviceAssignment[],
  devices: DeviceIndex,
  guides: JobDeviceGuide[],
  serverAddress: string | null,
  proxy: ProxyPorts | null = null,
  directPort: number | null = null,
) {
  const [sends, checks] = await Promise.all([log.forOrder(order.id), log.checksForOrder(order.id)]);
  const units = await Promise.all(assignments.map(async (a) => {
    const device = a.fleetDeviceId ? devices.get(a.fleetDeviceId) : undefined;
    const manufacturer = device?.manufacturer ?? a.expectedManufacturer ?? null;
    const model = device?.model ?? a.expectedModel ?? null;
    const guide = guides.find((g) => sameModel(g, manufacturer, model));
    const endpoint = { host: serverAddress || null, port: guide?.serverPort ?? null, ports: proxy?.maskPorts };
    return {
      index: a.deviceIndex,
      manufacturer,
      model,
      imei: device?.imei ?? null,
      simNumber: await log.simNumber(a.id, device?.imei ?? null),
      steps: guide ? setupSteps(guide, endpoint, knownValues(guide, serverAddress, installerPort(guide.serverPort, proxy, directPort))) : [],
      sends: sends.filter((s) => s.assignmentId === a.id).slice(0, 20).map((s) => toSendView(s, endpoint, guide?.commands)),
      check: toInstallerCheckView(checks.find((c) => c.assignmentId === a.id) ?? null),
    };
  }));
  return { canSend: canSend(order), reason: canSend(order) ? null : NOT_SENDABLE, units };
}

/**
 * Each saved command with the values the installer must type, because the system has none for them.
 * The server port is left out, and a literal address or port in the partner's text goes back to its placeholder.
 * With the proxy on, the port filled in is the current enrolment port.
 */
export function withInputs(guides: JobDeviceGuide[], serverAddress: string, proxy: ProxyPorts | null = null, directPort: number | null = null) {
  return guides.map(({ serverPort, ...guide }) => {
    const endpoint = { host: serverAddress || null, port: serverPort, ports: proxy?.maskPorts };
    const mask = (text: string) => maskEndpoint(text, endpoint);
    const system = knownValues(guide, serverAddress, installerPort(serverPort, proxy, directPort));
    const { setupValues: _values, ...rest } = guide;
    return {
      ...rest,
      wiringNotes: guide.wiringNotes && mask(guide.wiringNotes),
      installGuide: guide.installGuide && mask(guide.installGuide),
      setupSequence: guide.setupSequence.map(mask),
      commands: guide.commands.map((c) => {
        const command = mask(c.command);
        return { name: mask(c.name), command, purpose: c.purpose, description: c.description && mask(c.description), inputs: inputsFor(command, system) };
      }),
    };
  });
}

export type SendResult = { via: 'installer_phone'; smsLink: string };

@Injectable()
export class InstallerDeviceCommandsUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(JOB_DEVICE_GUIDES) private readonly guides: JobDeviceGuides,
    @Inject(DEVICE_COMMAND_LOG) private readonly log: DeviceCommandLog,
    @Inject(DeviceCheckUseCases) private readonly checks: DeviceCheckUseCases,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(TrackerPortsService) private readonly ports?: TrackerPortsService,
    @Optional() @Inject(TrackerConnectionsService) private readonly connections?: TrackerConnectionsService,
    @Optional() @Inject(ChecklistAutoTicker) private readonly ticker?: ChecklistAutoTicker,
    @Optional() @Inject(ServerDetailsAlert) private readonly serverAlert?: ServerDetailsAlert,
  ) {}

  private async jobUnit(accessToken: string, jobId: string, unitIndex: unknown) {
    const { installer, order } = await installerJob(
      { tokens: this.tokens, installers: this.installers, orders: this.orders },
      accessToken,
      jobId,
    );
    if (!canSend(order)) throw new InstallationJobConflictError(NOT_SENDABLE);
    const unit = (await this.orders.findAssignments(order.id)).find((a) => a.deviceIndex === Number(unitIndex));
    if (!unit) throw new DeviceCommandError('Choose a unit on this job');
    if (!unit.fleetDeviceId) throw new DeviceCommandError('Bind the device to this unit before sending it commands');
    return { installer, ctx: await this.checks.unitContext(order, unit, installer.partnerId ?? null) };
  }

  /** Runs the device check on a unit again, in the background. */
  async runCheck(accessToken: string, jobId: string, unitIndex: unknown): Promise<void> {
    const { ctx } = await this.jobUnit(accessToken, jobId, unitIndex);
    if (!(await this.checks.begin(ctx))) throw new InstallationJobConflictError('The device check is already running');
  }

  /** What the unit's tracker is doing now, from its telemetry. Never a port, address or IP. */
  async live(accessToken: string, jobId: string, unitIndex: unknown, now: Date = new Date()): Promise<UnitLiveView> {
    const { ctx } = await this.jobUnit(accessToken, jobId, unitIndex);
    const expected = this.checks.expectedIntervals(ctx);
    const imei = ctx.device?.imei ?? null;
    const telemetry = imei ? await this.checks.telemetry(imei, now) : null;
    const carrier = imei && telemetry?.configured ? await this.connections?.evaluateCarrier(imei, telemetry, now) : null;
    const connection = imei ? await this.connections?.get(imei) : null;
    const facts = telemetryFacts(telemetry, expected, now);
    if (ctx.unit.fleetDeviceId && telemetry?.configured) await this.ticker?.sync(ctx.order, new Map([[ctx.unit.fleetDeviceId, { externalPower: facts.externalPower, at: facts.lastReportAt }]]), now);
    return {
      connected: facts.reporting,
      onPermanentPort: connection?.at ? connection.onPermanentPort === true : null,
      carrier: carrier?.carrier ?? connection?.carrier ?? null,
      carrierBlocked: carrier?.blocked ?? carrierBlocked(connection ?? null),
      lastReportAt: facts.lastReportAt?.toISOString() ?? null,
      gpsFix: facts.gpsFix,
      externalPower: facts.externalPower,
      ignition: facts.ignition,
      signal: facts.signal,
      satellites: facts.satellites,
      observedIntervalSeconds: facts.observedIntervalSeconds,
      expectedIntervalSeconds: expected,
    };
  }

  async send(accessToken: string, jobId: string, input: SendDeviceCommandInput, now: Date = new Date()): Promise<SendResult> {
    const { installer, ctx } = await this.jobUnit(accessToken, jobId, input.unit);
    const { order, unit, device, guide, partnerId } = ctx;
    if (!guide) throw new DeviceCommandError('No commands are saved for this device model');
    const proxy = (await this.ports?.proxyPorts()) ?? null;
    const endpoint = { host: this.config.fleet.telemetryIngestHost || null, port: guide.serverPort, ports: proxy?.maskPorts };
    const port = installerPort(guide.serverPort, proxy, this.config.trackerProxy.directPort);
    const template = savedCommand(guide.commands, input.command, endpoint);
    const server = { server_address: this.config.fleet.telemetryIngestHost || null, server_port: port ? String(port) : null };
    if (needsMissingServerDetails(template, { ...server, imei: null, password: null })) {
      if (!server.server_address) await this.serverAlert?.raise(order, now);
      throw new InstallationJobConflictError(SERVER_DETAILS_MISSING);
    }
    const model = { manufacturer: guide.manufacturer, model: guide.model };
    const password = (await this.guides.smsPassword?.(partnerId, model)) ?? null;
    const values = input.values && typeof input.values === 'object' ? (input.values as Record<string, unknown>) : {};
    const text = fillCommand(template, {
      ...server,
      imei: device?.imei ?? null,
      password,
      ...setupSystemValues(guide.setupValues),
    }, values);
    if (text.length > SMS_MAX_LENGTH) throw new DeviceCommandError(`The command is longer than ${SMS_MAX_LENGTH} characters`);

    const recent = await this.log.sendsSince(unit.id, new Date(now.getTime() - 60 * 60 * 1000));
    if (recent.length >= MAX_SENDS_PER_HOUR) throw new InstallationJobConflictError('Too many commands sent to this device in the last hour. Try again later');
    if (recent[0] && now.getTime() - recent[0].sentAt.getTime() < MIN_SECONDS_BETWEEN_SENDS * 1000) {
      throw new InstallationJobConflictError('Wait a few seconds before sending another command');
    }

    const imei = device?.imei ?? null;
    const send: DeviceCommandSend = {
      id: randomUUID(), orderId: order.id, assignmentId: unit.id, command: redact(text, password), via: 'installer_phone',
      status: 'opened_on_phone', reply: null, replyAt: null, error: null, sentBy: installer.id, sentAt: now,
    };

    const given = checkedSimNumber(input.simNumber);
    const simNumber = given ?? (await this.log.simNumber(unit.id, imei));
    if (!simNumber) throw new DeviceCommandError("Enter the device's SIM number");
    if (given) await this.log.saveSimNumber(unit.id, given);
    await this.log.record(send);
    return { via: 'installer_phone', smsLink: smsUri(simNumber, text) };
  }
}
