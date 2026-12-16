/**
 * Which public ports trackers may connect on. Installers only ever set the short-lived
 * enrolment port; the device check then moves each tracker to its permanent pool port.
 */
export type TrackerPortSettings = {
  rangeStart: number;
  rangeEnd: number;
  poolPorts: number[];
  enrolmentPort: number | null;
  previousEnrolmentPort: number | null;
  rotatedAt: Date | null;
  rotationIntervalMinutes: number;
  graceMinutes: number;
};

/** What installer views and the device check need while the proxy is on. */
export type ProxyPorts = {
  enrolmentPort: number | null;
  /** Ports a tracker may still be on before the check moves it: current and previous enrolment. */
  enrolling: number[];
  /** Every port an installer must never see. */
  maskPorts: number[];
  directPort: number;
};

const MINUTE_MS = 60_000;

export class TrackerPortSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TrackerPortSettingsError';
  }
}

export function rotationDue(s: TrackerPortSettings, now: Date): boolean {
  return !s.enrolmentPort || !s.rotatedAt || now.getTime() - s.rotatedAt.getTime() >= s.rotationIntervalMinutes * MINUTE_MS;
}

export function inGrace(s: TrackerPortSettings, now: Date): boolean {
  return !!s.rotatedAt && now.getTime() - s.rotatedAt.getTime() < s.graceMinutes * MINUTE_MS;
}

/**
 * A random port in the range that is neither a pool port, an enrolment port still in use, nor one an un-moved
 * tracker is still on. Null when none is free.
 */
export function pickEnrolmentPort(s: TrackerPortSettings, random: () => number = Math.random, held: number[] = []): number | null {
  const taken = new Set([...s.poolPorts, s.enrolmentPort, s.previousEnrolmentPort, ...held]);
  const free: number[] = [];
  for (let port = s.rangeStart; port <= s.rangeEnd; port++) if (!taken.has(port)) free.push(port);
  if (!free.length) return null;
  return free[Math.min(free.length - 1, Math.floor(random() * free.length))]!;
}

/** Moves to a new enrolment port; with none free the current one stays and only the timer restarts. */
export function rotate(s: TrackerPortSettings, now: Date, random: () => number = Math.random, held: number[] = []): TrackerPortSettings {
  const next = pickEnrolmentPort(s, random, held);
  if (next === null) return { ...s, rotatedAt: now };
  return { ...s, previousEnrolmentPort: s.enrolmentPort, enrolmentPort: next, rotatedAt: now };
}

export function enrollingPorts(s: TrackerPortSettings, now: Date): number[] {
  const out = s.enrolmentPort ? [s.enrolmentPort] : [];
  if (s.previousEnrolmentPort && inGrace(s, now)) out.push(s.previousEnrolmentPort);
  return out;
}

/** Old enrolment ports a tracker that has not moved to its pool port yet still reports on. */
export function heldPorts(s: TrackerPortSettings, now: Date, unmovedPorts: number[]): number[] {
  const current = new Set([...s.poolPorts, ...enrollingPorts(s, now)]);
  return [...new Set(unmovedPorts)].filter((p) => p >= s.rangeStart && p <= s.rangeEnd && !current.has(p)).sort((a, b) => a - b);
}

/**
 * The ports the host proxy listens on: the pool, the enrolment ports still accepted, and any retired enrolment
 * port an un-moved tracker still uses (it closes once no such tracker is left).
 */
export function activePorts(s: TrackerPortSettings, now: Date, unmovedPorts: number[] = []): number[] {
  return [...new Set([...s.poolPorts, ...enrollingPorts(s, now), ...heldPorts(s, now, unmovedPorts)])].sort((a, b) => a - b);
}

/** True for a model that reports on Traccar's GT06 port, or on none recorded: those go through the proxy. */
export function usesProxy(serverPort: number | null, proxy: ProxyPorts | null): proxy is ProxyPorts {
  return !!proxy && (serverPort === null || serverPort === proxy.directPort);
}

/** The port an installer's setup command carries; with no proxy and no model port, Traccar's direct port. */
export function installerPort(serverPort: number | null, proxy: ProxyPorts | null, directPort: number | null = null): number | null {
  return usesProxy(serverPort, proxy) ? proxy.enrolmentPort : serverPort ?? directPort;
}
