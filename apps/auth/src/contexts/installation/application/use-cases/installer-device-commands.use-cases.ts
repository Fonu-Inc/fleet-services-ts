import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredDeviceAssignment,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import { INSTALLER_REPOSITORY, type InstallerRepository } from '@auth/installation/domain/installer.repository';
import { INSTALLATION_JOB_READER, type InstallationJobReader } from '@auth/installation/domain/installation-job.reader';
import { JOB_DEVICE_LOOKUP, type JobDeviceLookup } from '@auth/installation/domain/ports/job-device-lookup.port';
import { JOB_DEVICE_GUIDES, type JobDeviceGuide, type JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import { DEVICE_COMMAND_LOG, type DeviceCommandLog, type DeviceCommandSend } from '@auth/installation/domain/ports/device-command-log.port';
import { DEVICE_SMS_SENDER, type DeviceSmsSender } from '@auth/installation/domain/ports/device-sms-sender.port';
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
  type SystemValues,
} from '@auth/installation/domain/device-command';
import { installerJob } from './support/current-installer';
import type { DeviceIndex } from './support/installation-job.views';

export class DeviceCommandSendFailedError extends Error {
  constructor(detail: string) {
    super(`The SMS could not be sent: ${detail}`);
    this.name = 'DeviceCommandSendFailedError';
  }
}

export type SendDeviceCommandInput = { unit?: unknown; command?: unknown; values?: unknown; simNumber?: unknown };

const SMS_MAX_LENGTH = 160;
const NOT_SENDABLE = 'Set off to the customer or start the installation to send commands to the device';

function canSend(order: StoredInstallationOrder): boolean {
  return (SEND_COMMAND_STATUSES as readonly string[]).includes(order.status);
}

const sameModel = (guide: JobDeviceGuide, manufacturer: string, model: string) =>
  `${guide.manufacturer}|${guide.model}`.toLowerCase() === `${manufacturer}|${model}`.toLowerCase();

export function toSendView(send: DeviceCommandSend) {
  return { id: send.id, command: send.command, status: send.status, error: send.error, sentAt: send.sentAt.toISOString() };
}

/** What the installer sees to send setup commands: whether they can now, and each unit's SIM and recent sends. */
export async function commandSetupView(
  log: DeviceCommandLog,
  order: StoredInstallationOrder,
  assignments: StoredDeviceAssignment[],
  devices: DeviceIndex,
) {
  const sends = await log.forOrder(order.id);
  const units = await Promise.all(assignments.map(async (a) => {
    const device = a.fleetDeviceId ? devices.get(a.fleetDeviceId) : undefined;
    return {
      index: a.deviceIndex,
      manufacturer: device?.manufacturer ?? a.expectedManufacturer ?? null,
      model: device?.model ?? a.expectedModel ?? null,
      imei: device?.imei ?? null,
      simNumber: await log.simNumber(a.id, device?.imei ?? null),
      sends: sends.filter((s) => s.assignmentId === a.id).slice(0, 20).map(toSendView),
    };
  }));
  return { canSend: canSend(order), reason: canSend(order) ? null : NOT_SENDABLE, units };
}

/** Each saved command with the values the installer must type, because the system has none for them. */
export function withInputs(guides: JobDeviceGuide[], serverAddress: string) {
  return guides.map((guide) => {
    const system: SystemValues = {
      server_address: serverAddress || null,
      server_port: guide.serverPort ? String(guide.serverPort) : null,
      imei: 'known',
      password: guide.smsPasswordSet ? 'known' : null,
    };
    return { ...guide, commands: guide.commands.map((c) => ({ ...c, inputs: inputsFor(c.command, system) })) };
  });
}

@Injectable()
export class InstallerDeviceCommandsUseCases {
  private readonly logger = new Logger(InstallerDeviceCommandsUseCases.name);

  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INSTALLATION_JOB_READER) private readonly jobs: InstallationJobReader,
    @Inject(JOB_DEVICE_LOOKUP) private readonly devices: JobDeviceLookup,
    @Inject(JOB_DEVICE_GUIDES) private readonly guides: JobDeviceGuides,
    @Inject(DEVICE_COMMAND_LOG) private readonly log: DeviceCommandLog,
    @Inject(DEVICE_SMS_SENDER) private readonly sms: DeviceSmsSender,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async send(accessToken: string, jobId: string, input: SendDeviceCommandInput, now: Date = new Date()): Promise<void> {
    const { installer, order } = await installerJob(
      { tokens: this.tokens, installers: this.installers, orders: this.orders },
      accessToken,
      jobId,
    );
    if (!canSend(order)) throw new InstallationJobConflictError(NOT_SENDABLE);

    const unit = (await this.orders.findAssignments(order.id)).find((a) => a.deviceIndex === Number(input.unit));
    if (!unit) throw new DeviceCommandError('Choose a unit on this job');
    if (!unit.fleetDeviceId) throw new DeviceCommandError('Bind the device to this unit before sending it commands');
    const device = (await this.devices.forTenant(order.tenantId, [unit.fleetDeviceId]))?.get(unit.fleetDeviceId);
    const manufacturer = device?.manufacturer ?? unit.expectedManufacturer ?? '';
    const model = device?.model ?? unit.expectedModel ?? '';

    const row = (await this.jobs.list({ orderId: order.id }, { page: 1, limit: 1 })).items[0] ?? null;
    const partnerId = row?.partner?.id ?? installer.partnerId ?? null;
    const guide = (await this.guides.forModels(partnerId, [{ manufacturer, model }])).find((g) => sameModel(g, manufacturer, model));
    if (!guide) throw new DeviceCommandError('No commands are saved for this device model');
    const template = savedCommand(guide.commands, input.command);
    const password = (await this.guides.smsPassword?.(partnerId, { manufacturer, model })) ?? null;
    const values = input.values && typeof input.values === 'object' ? (input.values as Record<string, unknown>) : {};
    const text = fillCommand(template, {
      server_address: this.config.fleet.telemetryIngestHost || null,
      server_port: guide.serverPort ? String(guide.serverPort) : null,
      imei: device?.imei ?? null,
      password,
    }, values);
    if (text.length > SMS_MAX_LENGTH) throw new DeviceCommandError(`The command is longer than ${SMS_MAX_LENGTH} characters`);

    const given = checkedSimNumber(input.simNumber);
    const simNumber = given ?? (await this.log.simNumber(unit.id, device?.imei ?? null));
    if (!simNumber) throw new DeviceCommandError("Enter the device's SIM number");
    if (given) await this.log.saveSimNumber(unit.id, given);

    const recent = await this.log.sendsSince(unit.id, new Date(now.getTime() - 60 * 60 * 1000));
    if (recent.length >= MAX_SENDS_PER_HOUR) throw new InstallationJobConflictError('Too many commands sent to this device in the last hour. Try again later');
    if (recent[0] && now.getTime() - recent[0].sentAt.getTime() < MIN_SECONDS_BETWEEN_SENDS * 1000) {
      throw new InstallationJobConflictError('Wait a few seconds before sending another command');
    }

    const send: DeviceCommandSend = {
      id: randomUUID(), orderId: order.id, assignmentId: unit.id, command: redact(text, password),
      status: 'sent', messageId: null, providerMessageId: null, error: null, sentBy: installer.id, sentAt: now,
    };
    try {
      const result = await this.sms.send(simNumber, text);
      send.messageId = result.messageId;
      send.providerMessageId = result.providerMessageId;
      if (result.status === 'failed') {
        send.status = 'failed';
        send.error = 'The SMS provider refused the message';
      }
    } catch (error) {
      send.status = 'failed';
      send.error = errorMessage(error).slice(0, 500);
      this.logger.warn(`device_command_send_failed:${order.id}:${unit.id}:${send.error}`);
    }
    await this.log.record(send);
    if (send.status === 'failed') throw new DeviceCommandSendFailedError(send.error ?? 'unknown error');
  }
}
