import { maskEndpoint, type ServerEndpoint } from '@shared/devices';

/** A setup command an installer sends to a device by SMS, built from the device partner's saved commands. */

export class DeviceCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceCommandError';
  }
}

/** Values the system fills in; null when this deployment or model does not know it, so the installer is asked. */
export type SystemValues = {
  server_address: string | null;
  server_port: string | null;
  imei: string | null;
  password: string | null;
  interval_moving?: string | null;
  interval_parked?: string | null;
  heartbeat_minutes?: string | null;
  apn?: string | null;
};

/** Platform values for a model: config defaults with the catalogue's per-model overrides. */
export type SetupValues = { intervalMovingSeconds: number; intervalParkedSeconds: number; heartbeatMinutes: number; apn: string | null };

export function setupSystemValues(values: SetupValues | null | undefined): Pick<SystemValues, 'interval_moving' | 'interval_parked' | 'heartbeat_minutes' | 'apn'> {
  return {
    interval_moving: values ? String(values.intervalMovingSeconds) : null,
    interval_parked: values ? String(values.intervalParkedSeconds) : null,
    heartbeat_minutes: values ? String(values.heartbeatMinutes) : null,
    apn: values?.apn || null,
  };
}

const PLACEHOLDER = /\{([a-z0-9_]+)\}/gi;
const INPUT_VALUE = /^[\w.,:+\-@/]{1,64}$/;
const SYSTEM_ALIASES: Record<string, keyof SystemValues> = {
  server_address: 'server_address',
  server_ip: 'server_address',
  server_host: 'server_address',
  server_port: 'server_port',
  port: 'server_port',
  imei: 'imei',
  password: 'password',
  sms_password: 'password',
  interval_moving: 'interval_moving',
  interval_parked: 'interval_parked',
  heartbeat_minutes: 'heartbeat_minutes',
  apn: 'apn',
};

/** Values only the platform fills: the installer is never asked to type them. */
const PLATFORM_ONLY = new Set<keyof SystemValues>(['server_address', 'server_port', 'password']);

export const SERVER_DETAILS_MISSING = 'FleetPro has not set the server details yet. Contact support.';

/** True when the command points the tracker at a server and the platform has no address or port to fill in. */
export function needsMissingServerDetails(template: string, system: SystemValues): boolean {
  return placeholdersOf(template).some((name) => {
    const known = SYSTEM_ALIASES[name];
    return (known === 'server_address' || known === 'server_port') && !system[known];
  });
}

export const SEND_COMMAND_STATUSES = ['en_route', 'in_progress'] as const;
export const MIN_SECONDS_BETWEEN_SENDS = 5;
export const MAX_SENDS_PER_HOUR = 40;

export function placeholdersOf(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!.toLowerCase()))];
}

/** The placeholders the installer has to type, because the system has no value for them. */
export function inputsFor(template: string, system: SystemValues): string[] {
  return placeholdersOf(template).filter((name) => {
    const known = SYSTEM_ALIASES[name];
    return !known || (!PLATFORM_ONLY.has(known) && !system[known]);
  });
}

export function fillCommand(template: string, system: SystemValues, values: Record<string, unknown> = {}): string {
  const given = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  return template.replace(PLACEHOLDER, (_, raw: string) => {
    const name = raw.toLowerCase();
    const known = SYSTEM_ALIASES[name];
    const systemValue = known ? system[known] ?? null : null;
    if (systemValue) return systemValue;
    if (known === 'password') throw new DeviceCommandError('This command uses the SMS password, but the model has none. Ask the device partner to add it');
    if (known === 'server_address' || known === 'server_port') throw new DeviceCommandError(SERVER_DETAILS_MISSING);
    const value = typeof given[name] === 'string' ? (given[name] as string).trim() : '';
    if (!value) throw new DeviceCommandError(`Enter a value for ${name.replace(/_/g, ' ')}`);
    if (!INPUT_VALUE.test(value)) throw new DeviceCommandError(`${name.replace(/_/g, ' ')} must be up to 64 letters, digits or . , : + - @ / _`);
    return value;
  });
}

/**
 * Only commands the device partner saved for this model may be sent, so this is never a free SMS relay.
 * Installers see a saved command with its literal server address or port masked, so either form matches.
 */
export function savedCommand(commands: { command: string }[], template: unknown, endpoint: ServerEndpoint = { host: null, port: null }): string {
  const wanted = typeof template === 'string' ? template.trim() : '';
  const found = wanted ? commands.find((c) => c.command.trim() === wanted || maskEndpoint(c.command, endpoint).trim() === wanted) : undefined;
  if (!found) throw new DeviceCommandError('This command is not one the device partner saved for this model');
  return found.command.trim() === wanted ? wanted : maskEndpoint(found.command, endpoint).trim();
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The name of the saved command this sent text was filled from, if any. */
export function savedCommandName(sent: string, commands: { name: string; command: string }[]): string | null {
  const text = sent.trim();
  const found = commands.find((c) => {
    const parts = c.command.trim().split(PLACEHOLDER).filter((_, i) => i % 2 === 0).map(escaped);
    return new RegExp(`^${parts.join('.+?')}$`, 'is').test(text);
  });
  return found?.name ?? null;
}

/** A Nigerian or international SIM number in +E.164 form; null when blank. */
export function checkedSimNumber(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.replace(/[\s()-]/g, '') : '';
  if (!raw) return null;
  const e164 = /^0\d{10}$/.test(raw) ? `+234${raw.slice(1)}` : /^234\d{10}$/.test(raw) ? `+${raw}` : raw;
  if (!/^\+\d{8,15}$/.test(e164)) throw new DeviceCommandError('Enter the SIM number as 080… or +234…');
  return e164;
}

/** The password is never stored or shown in the job's command history. */
export function redact(command: string, password: string | null): string {
  return password ? command.split(password).join('••••') : command;
}
