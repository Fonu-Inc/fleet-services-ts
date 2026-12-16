import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import { emailLayout, emailParagraph } from '@shared/mailer';
import { DEVICE_LINK, type DeviceLink } from '@auth/installation/domain/ports/device-link.port';
import { JOB_DEVICE_GUIDES, type JobDeviceGuides } from '@auth/installation/domain/ports/job-device-guides.port';
import { TRACKER_CONNECTION_STORE, type TrackerConnectionStore } from '@auth/installation/domain/ports/tracker-connection-store.port';
import { INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository } from '@auth/installation/domain/installation-order.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY, type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { DeviceCommandError, fillCommand } from '@auth/installation/domain/device-command';
import { resolveSetupValues } from '@auth/installation/domain/platform-values';
import {
  APN_PROBE_WINDOW_MS, MAX_MOVE_ATTEMPTS, blockCleared, emptyConnection, carrierBlocked, connectionView, moveAlertDue, moveDue, type TrackerConnection,
} from '@auth/installation/domain/tracker-connection';
import {
  CARRIER_BLOCK_MESSAGE, REPORTS_JUDGED, apnAllowed, apnInReply, carrierOf, foreignIccid, type Carrier, type DeviceTelemetry,
} from '@auth/installation/domain/device-telemetry';
import { InstallationJobConflictError, InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';
import { TenantNotificationPublisher } from '../../../../tenant-notification.publisher';
import { InstallerNotifier } from './installer-notifier.service';
import { TrackerPortsService } from './tracker-ports.service';

const IMEI = /^\d{14,17}$/;
const TELEMETRY_WINDOW_MS = 3 * 3_600_000;
/** Un-moved trackers seen (or sent a move) within this long are re-sent their move and alerted on. */
const MOVE_SWEEP_WINDOW_MS = 7 * 24 * 3_600_000;

export class TrackerConnectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackerConnectionInputError';
  }
}

/** The only commands staff may send over data from Platform Admin: they read the tracker and change nothing. */
export const QUERY_PURPOSES = ['settings_read', 'location'] as const;
export type QueryPurpose = (typeof QUERY_PURPOSES)[number];

export type CarrierState = { carrier: Carrier | null; blocked: boolean };

/**
 * Each tracker's latest proxy connection, its move from the enrolment port to its pool port, and the carrier check
 * (cell network, ICCID and APN) that blocks trackers not on a FleetPro MTN SIM.
 */
@Injectable()
export class TrackerConnectionsService {
  private readonly logger = new Logger(TrackerConnectionsService.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(TRACKER_CONNECTION_STORE) private readonly store: TrackerConnectionStore,
    @Inject(TrackerPortsService) private readonly ports: TrackerPortsService,
    @Inject(DEVICE_LINK) private readonly link: DeviceLink,
    @Optional() @Inject(JOB_DEVICE_GUIDES) private readonly guides?: JobDeviceGuides,
    @Optional() @Inject(PlatformAlertPublisher) private readonly alerts?: PlatformAlertPublisher,
    @Optional() @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders?: InstallationOrderRepository,
    @Optional() @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications?: OnboardingApplicationRepository,
    @Optional() @Inject(TenantNotificationPublisher) private readonly publisher?: TenantNotificationPublisher,
    @Optional() @Inject(InstallerNotifier) private readonly installers?: InstallerNotifier,
  ) {}

  get(imei: string) {
    return this.store.get(imei);
  }

  /** The host proxy saw the tracker connect. A tracker still on an enrolment port is sent its pool port. */
  async record(input: { imei?: unknown; port?: unknown; at?: unknown }, now: Date = new Date()): Promise<TrackerConnection> {
    const imei = typeof input.imei === 'string' ? input.imei.trim() : '';
    const port = Number(input.port);
    const at = typeof input.at === 'string' ? new Date(input.at) : null;
    if (!IMEI.test(imei)) throw new TrackerConnectionInputError('imei must be 14 to 17 digits');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new TrackerConnectionInputError('port must be a TCP port');
    if (!at || Number.isNaN(at.getTime())) throw new TrackerConnectionInputError('at must be an ISO date');
    const when = at.getTime() > now.getTime() + 60_000 ? now : at;
    const settings = await this.ports.settings();
    const onPool = !!settings?.poolPorts.includes(port);
    const saved = await this.store.recordConnection(imei, port, when, onPool);
    if (!onPool) await this.moveIfDue(saved, now).catch((e: unknown) => this.logger.warn(`tracker_move_failed:${imei.slice(-4)}:${errorMessage(e)}`));
    return saved;
  }

  /** True / false once the proxy has seen the tracker; null when it never has. */
  async onPermanentPort(imei: string): Promise<boolean | null> {
    const c = await this.store.get(imei);
    return c?.at ? c.onPermanentPort === true : null;
  }

  /** Sends the model's server-setup command with the pool port, if the tracker is due one. */
  async moveIfDue(current: TrackerConnection, now: Date = new Date()): Promise<boolean> {
    if (!moveDue(current, now)) return false;
    const host = this.config.fleet.telemetryIngestHost;
    const template = await this.store.serverSetupFor(current.imei);
    const attempt = { moveAttempts: current.moveAttempts + 1, lastMoveAt: now };
    // An unregistered tracker is not counted against its attempts; it is moved once it is on the platform.
    if (!template) return false;
    if (!template.serverSetup) return this.moveFailed(current.imei, attempt, 'The device model has no server setup command');
    if (!host) return this.moveFailed(current.imei, attempt, 'TELEMETRY_INGEST_HOST is not set');
    const poolPort = await this.ports.poolPortFor(template.fleetDeviceId, current.imei);
    if (!poolPort) return this.moveFailed(current.imei, attempt, 'The tracker port settings are missing');
    const password = (await this.guides?.smsPassword?.(template.partnerId, template).catch(() => null)) ?? null;
    const setup = this.config.trackerSetup;
    const values = resolveSetupValues(setup.ranges, setup.apn, template.overrides);
    let text: string;
    try {
      text = fillCommand(template.serverSetup, {
        server_address: host, server_port: String(poolPort), imei: current.imei, password,
        interval_moving: String(values.intervalMovingSeconds), interval_parked: String(values.intervalParkedSeconds),
        heartbeat_minutes: String(values.heartbeatMinutes), apn: values.apn,
      }, {});
    } catch (e) {
      return this.moveFailed(current.imei, attempt, errorMessage(e));
    }
    const outcome = await this.link.send(current.imei, text);
    await this.store.patch(current.imei, { ...attempt, moveError: outcome.sent ? null : (outcome.reason ?? 'not sent') });
    this.logger.log(`tracker_move_sent:${JSON.stringify({ imei: current.imei.slice(-4), attempt: attempt.moveAttempts, sent: outcome.sent })}`);
    return outcome.sent;
  }

  /** Staff move a tracker now: the attempt count starts again and the command goes out at once. */
  async moveNow(imei: string, now: Date = new Date()) {
    const current = (await this.store.get(imei)) ?? emptyConnection(imei);
    const fresh: TrackerConnection = { ...current, onPermanentPort: false, movedAt: null, moveAttempts: 0, lastMoveAt: null, moveAlertedAt: null };
    await this.store.patch(imei, { onPermanentPort: false, movedAt: null, moveAttempts: 0, lastMoveAt: null, moveAlertedAt: null, moveError: null });
    const sent = await this.moveIfDue(fresh, now);
    return { sent, ...(await this.adminView(imei)) };
  }

  private async moveFailed(imei: string, attempt: { moveAttempts: number; lastMoveAt: Date }, error: string): Promise<boolean> {
    await this.store.patch(imei, { ...attempt, moveError: error });
    return false;
  }

  /** Re-sends due moves, raises the "not moved" alert, and reads APN probe replies. */
  async sweep(now: Date = new Date()): Promise<void> {
    const since = new Date(now.getTime() - MOVE_SWEEP_WINDOW_MS);
    for (const c of await this.store.unmoved(since, 200)) {
      if (moveDue(c, now)) await this.moveIfDue(c, now).catch((e: unknown) => this.logger.warn(`tracker_move_failed:${c.imei.slice(-4)}:${errorMessage(e)}`));
      else if (moveAlertDue(c, now)) await this.alertNotMoved(c, now);
    }
    for (const c of await this.store.awaitingApn(new Date(now.getTime() - APN_PROBE_WINDOW_MS), 100)) {
      await this.readApnReply(c, now).catch((e: unknown) => this.logger.warn(`tracker_apn_read_failed:${c.imei.slice(-4)}:${errorMessage(e)}`));
    }
  }

  private async alertNotMoved(c: TrackerConnection, now: Date) {
    await this.store.patch(c.imei, { moveAlertedAt: now });
    await this.alerts?.raise({
      alertType: 'installation_issues',
      severity: 'high',
      subject: `Tracker ending ${c.imei.slice(-4)} has not moved to its permanent port`,
      body: `The server setup command was sent ${MAX_MOVE_ATTEMPTS} times over data and the tracker still reports on an enrolment port. Check it in Platform Admin > Devices and move it by SMS if needed.`,
      context: { imei: c.imei, lastSeenAt: c.at?.toISOString() ?? null, attempts: c.moveAttempts, error: c.moveError },
    });
  }

  /** The latest connection, move and carrier state for staff. */
  async adminView(imei: string) {
    const c = await this.store.get(imei.trim());
    return { imei: imei.trim(), ...connectionView(c) };
  }

  async clearBlock(imei: string, staffId: string, now: Date = new Date()) {
    const c = await this.store.get(imei.trim());
    if (!c?.carrierBlockedAt) throw new InstallationJobNotFoundError('This tracker is not blocked');
    await this.store.patch(c.imei, {
      carrierBlockedAt: null, carrierBlockReason: null, carrierBlockClearedBy: staffId, carrierBlockClearedAt: now,
      carrierBlockClearedReason: c.carrierBlockReason,
    });
    return this.adminView(c.imei);
  }

  /** Sends the model's read-only command of this purpose over data. */
  async query(imei: string, purpose: unknown, now: Date = new Date()) {
    if (!QUERY_PURPOSES.includes(purpose as QueryPurpose)) {
      throw new DeviceCommandError(`purpose must be one of: ${QUERY_PURPOSES.join(', ')}`);
    }
    const found = await this.store.commandFor(imei, purpose as QueryPurpose);
    if (!found) throw new InstallationJobNotFoundError('No fleet device has this IMEI');
    const command = found.command?.trim() ?? '';
    if (!command) throw new InstallationJobConflictError(`The ${found.manufacturer} ${found.model} model has no ${String(purpose).replace('_', ' ')} command`);
    if (/\{[a-z0-9_]+\}/i.test(command)) throw new InstallationJobConflictError('This command needs values filled in, so it cannot be sent from here');
    const outcome = await this.link.send(imei, command);
    return { sent: outcome.sent, queued: outcome.queued ?? false, reason: outcome.reason, command, sentAt: now.toISOString(), fleetDeviceId: found.fleetDeviceId };
  }

  /** Replies and session state the tracking server holds for the tracker since `since`. */
  async replies(imei: string, since: unknown) {
    const from = typeof since === 'string' && since ? new Date(since) : null;
    if (from && Number.isNaN(from.getTime())) throw new DeviceCommandError('since must be an ISO date');
    const state = await this.link.state(imei, from);
    if (!state) return { reachable: false, replies: [], online: false, gpsFix: null };
    return {
      reachable: true,
      replies: state.replies.map((r) => ({ text: r.text, at: r.at.toISOString() })),
      online: state.online,
      gpsFix: state.gpsFix ? { valid: state.gpsFix.valid, fixTime: state.gpsFix.fixTime?.toISOString() ?? null } : null,
    };
  }

  /** The tracker's recent reports; null when the tracking server could not be asked. */
  async telemetry(imei: string, now: Date = new Date()): Promise<DeviceTelemetry | null> {
    return (await this.link.telemetry?.(imei, new Date(now.getTime() - TELEMETRY_WINDOW_MS), REPORTS_JUDGED).catch(() => null)) ?? null;
  }

  /**
   * Judges the carrier from the serving cell (MTN Nigeria or not) and the ICCID, and blocks a tracker on another
   * network when the check is enforced. Sends the APN probe once for trackers that look like MTN.
   */
  async evaluateCarrier(imei: string, telemetry: DeviceTelemetry | null, now: Date = new Date()): Promise<CarrierState> {
    const mode = this.config.trackerSetup.carrierCheck;
    const current = await this.store.get(imei);
    if (mode === 'off') return { carrier: current?.carrier ?? null, blocked: carrierBlocked(current) };
    const rules = this.config.trackerSetup;
    const { carrier, detail } = carrierOf(telemetry, rules);
    const iccid = foreignIccid(telemetry, rules.iccidPrefix);
    const changed = carrier !== 'unknown' || !current?.carrier;
    if (changed) await this.store.patch(imei, { carrier, carrierDetail: detail, carrierCheckedAt: now });
    const reason = carrier === 'other' ? `Network ${detail}` : iccid ? `SIM ICCID ${iccid.slice(0, 7)}… is not an MTN Nigeria SIM` : null;
    if (reason) {
      const blocked = await this.block(imei, current, reason, now);
      return { carrier, blocked };
    }
    if (carrier === 'mtn' && !current?.apnProbeSentAt) await this.probeApn(imei, now);
    return { carrier: changed ? carrier : current?.carrier ?? carrier, blocked: carrierBlocked(current) };
  }

  /** Sends the model's settings-read command once over data; a reply naming another APN blocks the tracker. */
  private async probeApn(imei: string, now: Date) {
    const template = await this.store.serverSetupFor(imei).catch(() => null);
    if (!template?.settingsRead || /\{[a-z0-9_]+\}/i.test(template.settingsRead)) return;
    if (!(await this.store.claimApnProbe(imei, now))) return;
    void this.link.send(imei, template.settingsRead).catch((e: unknown) => this.logger.warn(`tracker_apn_probe_failed:${imei.slice(-4)}:${errorMessage(e)}`));
  }

  private async readApnReply(c: TrackerConnection, now: Date) {
    if (!c.apnProbeSentAt) return;
    const replies = (await this.link.state(c.imei, c.apnProbeSentAt))?.replies ?? [];
    const apn = replies.map((r) => apnInReply(r.text)).find((a): a is string => !!a);
    if (!apn) return;
    await this.store.patch(c.imei, { apnReported: apn.slice(0, 100) });
    if (!apnAllowed(apn, this.config.trackerSetup.allowedApns)) await this.block(c.imei, c, `APN ${apn} is not the MTN APN`, now);
  }

  private async block(imei: string, current: TrackerConnection | null, reason: string, now: Date): Promise<boolean> {
    if (carrierBlocked(current)) return true;
    const mode = this.config.trackerSetup.carrierCheck;
    const text = reason.slice(0, 500);
    if (mode !== 'enforce' || blockCleared(current, text)) {
      this.logger.warn(`tracker_carrier_not_mtn:${JSON.stringify({ imei: imei.slice(-4), mode, cleared: blockCleared(current, text), reason })}`);
      return false;
    }
    if (!(await this.store.claimBlock(imei, text, now))) return carrierBlocked(await this.store.get(imei));
    this.logger.warn(`tracker_carrier_blocked:${JSON.stringify({ imei: imei.slice(-4), reason })}`);
    await this.notifyBlocked(imei, now).catch((e: unknown) => this.logger.error(`tracker_block_notice_failed:${imei.slice(-4)}:${errorMessage(e)}`));
    return true;
  }

  /** Tells the customer (email and SMS) and the installer of the open job. */
  private async notifyBlocked(imei: string, now: Date) {
    if (!this.orders) return;
    const template = await this.store.serverSetupFor(imei);
    if (!template) return;
    const unit = await this.orders.findAssignmentByFleetDeviceId(template.fleetDeviceId);
    const order = unit ? await this.orders.findById(unit.orderId) : null;
    if (!unit || !order || order.status === 'cancelled') return;
    const vehicles = order.applicationId
      ? (await this.applications?.findVehiclesByApplicationId(order.applicationId)) ?? []
      : order.stockInstallation?.vehicles ?? [];
    const plate = vehicles.find((v) => v.id === unit.vehicleId)?.registrationNumber ?? 'your vehicle';
    const subject = `The tracker on ${plate} has been blocked`;
    const text = `The tracker on ${plate} is not using a FleetPro MTN SIM, so it has been blocked. The installer will fit an MTN SIM supplied for FleetPro.`;
    const email = order.stockInstallation?.customerEmail
      ?? (order.applicationId ? (await this.applications?.findById(order.applicationId))?.businessEmail : null)
      ?? null;
    if (this.publisher) {
      if (email) {
        await this.publisher.notify({
          tenantId: order.tenantId, notificationType: 'device_carrier_blocked', channel: 'email', recipient: email,
          content: `${subject}\n\n${emailLayout({ title: subject, body: emailParagraph(text) })}`, contentType: 'html',
        });
      }
      if (order.siteContactPhone) {
        await this.publisher.notify({
          tenantId: order.tenantId, notificationType: 'device_carrier_blocked', channel: 'sms', recipient: order.siteContactPhone, content: `FleetPro: ${text}`,
        });
      }
    }
    if (order.installerId && order.status !== 'completed') {
      await this.installers?.deliver({
        type: 'device_verification_failed', order, stamp: `carrier:${imei}:${now.toISOString()}`,
        device: { manufacturer: template.manufacturer, model: template.model, imei }, reason: CARRIER_BLOCK_MESSAGE,
      });
    }
  }
}
