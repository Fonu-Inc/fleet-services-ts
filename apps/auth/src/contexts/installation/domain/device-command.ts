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
};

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
};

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
    return !known || !system[known];
  });
}

export function fillCommand(template: string, system: SystemValues, values: Record<string, unknown> = {}): string {
  const given = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]));
  return template.replace(PLACEHOLDER, (_, raw: string) => {
    const name = raw.toLowerCase();
    const known = SYSTEM_ALIASES[name];
    const systemValue = known ? system[known] : null;
    if (systemValue) return systemValue;
    const value = typeof given[name] === 'string' ? (given[name] as string).trim() : '';
    if (!value) throw new DeviceCommandError(`Enter a value for ${name.replace(/_/g, ' ')}`);
    if (!INPUT_VALUE.test(value)) throw new DeviceCommandError(`${name.replace(/_/g, ' ')} must be up to 64 letters, digits or . , : + - @ / _`);
    return value;
  });
}

/** Only commands the device partner saved for this model may be sent, so this is never a free SMS relay. */
export function savedCommand(commands: { command: string }[], template: unknown): string {
  const wanted = typeof template === 'string' ? template.trim() : '';
  const found = commands.find((c) => c.command.trim() === wanted);
  if (!wanted || !found) throw new DeviceCommandError('This command is not one the device partner saved for this model');
  return found.command.trim();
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
