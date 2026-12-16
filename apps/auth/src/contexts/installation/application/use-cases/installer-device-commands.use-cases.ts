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
import { DEVICE_LINK, type DeviceLink } from '@auth/installation/domain/ports/device-link.port';
import { QUEUED_NOTE, chooseTransport, matchReply, replyWindowMs, smsUri } from '@auth/installation/domain/device-check';
import { maskEndpoint, revealsEndpoint, type ServerEndpoint } from '@shared/devices';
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
  redact,
  savedCommand,
  savedCommandName,
  type SystemValues,
} from '@auth/installation/domain/device-command';
import { installerJob } from './support/current-installer';
import type { DeviceIndex } from './support/installation-job.views';

const SERVER_SETTINGS = 'Server settings';
const REPLY_RECEIVED = 'Reply received';
const HIDDEN_ERROR = 'The tracking server reported an error';

export class DeviceCommandSendFailedError extends Error {
  constructor(detail: string) {
    super(`The command could not be sent: ${detail}`);
    this.name = 'DeviceCommandSendFailedError';
  }
}

export type SendDeviceCommandInput = { unit?: unknown; command?: unknown; values?: unknown; simNumber?: unknown };

const SMS_MAX_LENGTH = 160;
const NOT_SENDABLE = 'Set off to the customer or start the installation to send commands to the device';

function canSend(order: StoredInstallationOrder): boolean {
  return (SEND_COMMAND_STATUSES as readonly string[]).includes(order.status);
}

/** A send as the installer sees it: the saved command's name or a safe label, and no reply or error that shows the server. */
export function toSendView(send: DeviceCommandSend, endpoint: ServerEndpoint, commands: { name: string; command: string }[] = []) {
  const name = savedCommandName(send.command, commands);
  const label = name && !revealsEndpoint(name, endpoint) ? name : revealsEndpoint(send.command, endpoint) ? SERVER_SETTINGS : name ?? send.command;
  const replyHidden = revealsEndpoint(send.reply, endpoint);
  return {
    id: send.id, command: label, via: send.via, status: send.status, reply: replyHidden ? REPLY_RECEIVED : send.reply, replyHidden,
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

/** Settles GPRS commands still waiting: the reply Traccar stored for each, or no reply once the window has closed. */
export async function settleReplies(log: DeviceCommandLog, link: DeviceLink, sends: DeviceCommandSend[], imeiOf: (assignmentId: string) => string | null, now = new Date()) {
  const waiting = sends.filter((s) => s.via === 'gprs' && s.status === 'awaiting_reply');
  const byUnit = new Map<string, DeviceCommandSend[]>();
  for (const s of waiting) byUnit.set(s.assignmentId, [...(byUnit.get(s.assignmentId) ?? []), s]);
  await Promise.all([...byUnit].map(async ([assignmentId, unitSends]) => {
    const imei = imeiOf(assignmentId);
    if (!imei) return;
    const since = new Date(Math.min(...unitSends.map((s) => s.sentAt.getTime())));
    const replies = (await link.state(imei, since))?.replies ?? [];
    for (const send of unitSends.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime())) {
      const reply = matchReply(send.sentAt, replies, replyWindowMs(send));
      if (reply) {
        replies.splice(replies.indexOf(reply), 1);
        Object.assign(send, { status: 'replied', reply: reply.text, replyAt: reply.at });
        await log.settle(send.id, 'replied', reply.text, reply.at);
      } else if (now.getTime() - send.sentAt.getTime() > replyWindowMs(send)) {
        send.status = 'no_reply';
        await log.settle(send.id, 'no_reply', null, null);
      }
    }
  }));
}

/** What the installer sees to send setup commands: whether they can now, and each unit's SIM and recent sends. */
export async function commandSetupView(
  log: DeviceCommandLog,
  order: StoredInstallationOrder,
  assignments: StoredDeviceAssignment[],
  devices: DeviceIndex,
  link: DeviceLink | undefined,
  guides: JobDeviceGuide[],
  serverAddress: string | null,
  proxy: ProxyPorts | null = null,
) {
  const [sends, checks] = await Promise.all([log.forOrder(order.id), log.checksForOrder(order.id)]);
  const imeiOf = (assignmentId: string) => {
    const a = assignments.find((x) => x.id === assignmentId);
    return (a?.fleetDeviceId ? devices.get(a.fleetDeviceId)?.imei : null) || null;
  };
  if (link) await settleReplies(log, link, sends, imeiOf);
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
export function withInputs(guides: JobDeviceGuide[], serverAddress: string, proxy: ProxyPorts | null = null) {
  return guides.map(({ serverPort, ...guide }) => {
    const endpoint = { host: serverAddress || null, port: serverPort, ports: proxy?.maskPorts };
    const mask = (text: string) => maskEndpoint(text, endpoint);
    const port = installerPort(serverPort, proxy);
    const system: SystemValues = {
      server_address: serverAddress || null,
      server_port: port ? String(port) : null,
      imei: 'known',
      password: guide.smsPasswordSet ? 'known' : null,
    };
    return {
      ...guide,
      wiringNotes: guide.wiringNotes && mask(guide.wiringNotes),
      installGuide: guide.installGuide && mask(guide.installGuide),
      setupSequence: guide.setupSequence.map(mask),
      commands: guide.commands.map((c) => {
        const command = mask(c.command);
        return { name: mask(c.name), command, description: c.description && mask(c.description), inputs: inputsFor(command, system) };
      }),
    };
  });
}

export type SendResult = { via: 'gprs' | 'installer_phone'; smsLink: string | null };

@Injectable()
export class InstallerDeviceCommandsUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(JOB_DEVICE_GUIDES) private readonly guides: JobDeviceGuides,
    @Inject(DEVICE_COMMAND_LOG) private readonly log: DeviceCommandLog,
    @Inject(DEVICE_LINK) private readonly link: DeviceLink,
    @Inject(DeviceCheckUseCases) private readonly checks: DeviceCheckUseCases,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(TrackerPortsService) private readonly ports?: TrackerPortsService,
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

  async send(accessToken: string, jobId: string, input: SendDeviceCommandInput, now: Date = new Date()): Promise<SendResult> {
    const { installer, ctx } = await this.jobUnit(accessToken, jobId, input.unit);
    const { order, unit, device, guide, partnerId } = ctx;
    if (!guide) throw new DeviceCommandError('No commands are saved for this device model');
    const proxy = (await this.ports?.proxyPorts()) ?? null;
    const endpoint = { host: this.config.fleet.telemetryIngestHost || null, port: guide.serverPort, ports: proxy?.maskPorts };
    const port = installerPort(guide.serverPort, proxy);
    const template = savedCommand(guide.commands, input.command, endpoint);
    const model = { manufacturer: guide.manufacturer, model: guide.model };
    const password = (await this.guides.smsPassword?.(partnerId, model)) ?? null;
    const values = input.values && typeof input.values === 'object' ? (input.values as Record<string, unknown>) : {};
    const text = fillCommand(template, {
      server_address: this.config.fleet.telemetryIngestHost || null,
      server_port: port ? String(port) : null,
      imei: device?.imei ?? null,
      password,
    }, values);
    if (text.length > SMS_MAX_LENGTH) throw new DeviceCommandError(`The command is longer than ${SMS_MAX_LENGTH} characters`);

    const recent = await this.log.sendsSince(unit.id, new Date(now.getTime() - 60 * 60 * 1000));
    if (recent.length >= MAX_SENDS_PER_HOUR) throw new InstallationJobConflictError('Too many commands sent to this device in the last hour. Try again later');
    if (recent[0] && now.getTime() - recent[0].sentAt.getTime() < MIN_SECONDS_BETWEEN_SENDS * 1000) {
      throw new InstallationJobConflictError('Wait a few seconds before sending another command');
    }

    const imei = device?.imei ?? null;
    const via = chooseTransport(imei ? await this.link.state(imei) : null);
    const send: DeviceCommandSend = {
      id: randomUUID(), orderId: order.id, assignmentId: unit.id, command: redact(text, password), via,
      status: via === 'gprs' ? 'awaiting_reply' : 'opened_on_phone', reply: null, replyAt: null, error: null, sentBy: installer.id, sentAt: now,
    };

    if (via === 'gprs') {
      const waiting = recent.find((s) => s.via === 'gprs' && s.status === 'awaiting_reply' && now.getTime() - s.sentAt.getTime() < replyWindowMs(s));
      if (waiting) throw new InstallationJobConflictError('Wait for the device to answer the last command');
      const outcome = await this.link.send(imei!, text);
      if (!outcome.sent) {
        await this.log.record({ ...send, status: 'failed', error: outcome.reason });
        throw new DeviceCommandSendFailedError(revealsEndpoint(outcome.reason, endpoint) ? 'the tracking server reported an error' : outcome.reason ?? 'unknown error');
      }
      await this.log.record(outcome.queued ? { ...send, error: QUEUED_NOTE } : send);
      return { via, smsLink: null };
    }

    const given = checkedSimNumber(input.simNumber);
    const simNumber = given ?? (await this.log.simNumber(unit.id, imei));
    if (!simNumber) throw new DeviceCommandError("Enter the device's SIM number");
    if (given) await this.log.saveSimNumber(unit.id, given);
    await this.log.record(send);
    return { via, smsLink: smsUri(simNumber, text) };
  }
}
