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

/** A random port in the range that is neither a pool port nor an enrolment port still in use. */
export function pickEnrolmentPort(s: TrackerPortSettings, random: () => number = Math.random): number {
  const taken = new Set([...s.poolPorts, s.enrolmentPort, s.previousEnrolmentPort]);
  const free: number[] = [];
  for (let port = s.rangeStart; port <= s.rangeEnd; port++) if (!taken.has(port)) free.push(port);
  if (!free.length) throw new TrackerPortSettingsError('No free port left in the tracker port range for enrolment');
  return free[Math.min(free.length - 1, Math.floor(random() * free.length))]!;
}

export function rotate(s: TrackerPortSettings, now: Date, random: () => number = Math.random): TrackerPortSettings {
  return { ...s, previousEnrolmentPort: s.enrolmentPort, enrolmentPort: pickEnrolmentPort(s, random), rotatedAt: now };
}

export function enrollingPorts(s: TrackerPortSettings, now: Date): number[] {
  const out = s.enrolmentPort ? [s.enrolmentPort] : [];
  if (s.previousEnrolmentPort && inGrace(s, now)) out.push(s.previousEnrolmentPort);
  return out;
}

/** The ports the host proxy listens on: the pool plus the enrolment ports still accepted. */
export function activePorts(s: TrackerPortSettings, now: Date): number[] {
  return [...new Set([...s.poolPorts, ...enrollingPorts(s, now)])].sort((a, b) => a - b);
}

/** True for a model that reports on Traccar's GT06 port, or on none recorded: those go through the proxy. */
export function usesProxy(serverPort: number | null, proxy: ProxyPorts | null): proxy is ProxyPorts {
  return !!proxy && (serverPort === null || serverPort === proxy.directPort);
}

/** The port an installer's setup command carries. */
export function installerPort(serverPort: number | null, proxy: ProxyPorts | null): number | null {
  return usesProxy(serverPort, proxy) ? proxy.enrolmentPort : serverPort;
}
