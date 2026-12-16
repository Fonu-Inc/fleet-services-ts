import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { TRACKER_PORT_STORE, type TrackerPortStore } from '@auth/installation/domain/ports/tracker-port-store.port';
import {
  activePorts,
  enrollingPorts,
  heldPorts,
  inGrace,
  rotate,
  rotationDue,
  type ProxyPorts,
  type TrackerPortSettings,
} from '@auth/installation/domain/tracker-ports';

export const TRACKER_PORT_ROTATION_LOCK_ID = 8_246_113_070_121;
const TICK_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 45 * 1000;
/** A tracker not heard from on an old enrolment port for this long no longer keeps the port open. */
export const HELD_PORT_WINDOW_MS = 7 * 24 * 3_600_000;

/** Rotates the enrolment port and answers which ports trackers and installers use. */
@Injectable()
export class TrackerPortsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TrackerPortsService.name);
  private timer: NodeJS.Timeout | null = null;
  private starter: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(TRACKER_PORT_STORE) private readonly store: TrackerPortStore,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'tracker_port_rotation', () => this.rotateIfDue());
    this.starter = setTimeout(() => {
      void tick();
      this.timer = setInterval(tick, TICK_MS);
    }, FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async rotateIfDue(now: Date = new Date()): Promise<TrackerPortSettings | null> {
    const current = await this.store.settings();
    if (!current || !rotationDue(current, now)) return current;
    return this.exclusive(() => this.rotateFrom(current, now));
  }

  async rotateNow(now: Date = new Date()): Promise<TrackerPortSettings | null> {
    const current = await this.store.settings();
    return current ? this.exclusive(() => this.rotateFrom(current, now)) : null;
  }

  /** Old enrolment ports un-moved trackers still report on. */
  async unmovedPorts(now: Date = new Date()): Promise<number[]> {
    return (await this.store.unmovedPorts?.(new Date(now.getTime() - HELD_PORT_WINDOW_MS))) ?? [];
  }

  private async rotateFrom(current: TrackerPortSettings, now: Date): Promise<TrackerPortSettings> {
    const next = rotate(current, now, Math.random, await this.unmovedPorts(now));
    if (!(await this.store.saveRotation(next, current.rotatedAt))) return (await this.store.settings()) ?? current;
    this.logger.log(`tracker_port_rotated:${JSON.stringify({ previous: next.previousEnrolmentPort, current: next.enrolmentPort })}`);
    return next;
  }

  private async exclusive(task: () => Promise<TrackerPortSettings>): Promise<TrackerPortSettings | null> {
    if (this.config.persistence.backend !== 'mikro-orm') return task();
    const result = await runIfLockFree(await getAuthOrm(this.config.db), TRACKER_PORT_ROTATION_LOCK_ID, task);
    return result.acquired ? result.value : this.store.settings();
  }

  /** The active set and the rest of the settings, for staff and for the host proxy. */
  async view(now: Date = new Date()) {
    const s = await this.rotateIfDue(now);
    if (!s) return null;
    const unmoved = await this.unmovedPorts(now);
    return {
      proxyEnabled: this.config.trackerProxy.enabled,
      range: { start: s.rangeStart, end: s.rangeEnd },
      poolPorts: s.poolPorts,
      enrolmentPort: s.enrolmentPort,
      previousEnrolmentPort: s.previousEnrolmentPort,
      previousAcceptedUntil: s.previousEnrolmentPort && s.rotatedAt && inGrace(s, now)
        ? new Date(s.rotatedAt.getTime() + s.graceMinutes * 60_000).toISOString() : null,
      rotatedAt: s.rotatedAt?.toISOString() ?? null,
      nextRotationAt: s.rotatedAt ? new Date(s.rotatedAt.getTime() + s.rotationIntervalMinutes * 60_000).toISOString() : null,
      rotationIntervalMinutes: s.rotationIntervalMinutes,
      graceMinutes: s.graceMinutes,
      activePorts: activePorts(s, now, unmoved),
      heldPorts: heldPorts(s, now, unmoved),
    };
  }

  /** Null while the proxy is off: installers and the check then use the catalogue port as before. */
  async proxyPorts(now: Date = new Date()): Promise<ProxyPorts | null> {
    if (!this.config.trackerProxy.enabled) return null;
    const s = await this.rotateIfDue(now);
    if (!s) return null;
    const enrolling = enrollingPorts(s, now);
    const held = heldPorts(s, now, await this.unmovedPorts(now));
    return {
      enrolmentPort: s.enrolmentPort,
      enrolling,
      maskPorts: [...new Set([...enrolling, ...held, ...(s.previousEnrolmentPort ? [s.previousEnrolmentPort] : []), ...s.poolPorts, this.config.trackerProxy.directPort])],
      directPort: this.config.trackerProxy.directPort,
    };
  }

  async poolPortFor(fleetDeviceId: string, imei: string | null): Promise<number | null> {
    const s = await this.store.settings();
    return s ? this.store.assignPoolPort(fleetDeviceId, imei, s.poolPorts) : null;
  }

  async settings(): Promise<TrackerPortSettings | null> {
    return this.store.settings();
  }

  poolUsage() {
    return this.store.poolUsage();
  }

  fleetDeviceByImei(imei: string) {
    return this.store.fleetDeviceByImei(imei);
  }
}
