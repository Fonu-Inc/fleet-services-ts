/** What a device partner's saved command does, so the platform knows which one to send for each setup step. */
export const COMMAND_PURPOSES = [
  "server_setup",
  "reporting_interval",
  "heartbeat",
  "apn",
  "settings_read",
  "restart",
  "engine_cut",
  "engine_restore",
  "other",
] as const;
export type CommandPurpose = (typeof COMMAND_PURPOSES)[number];

/** A model cannot be approved without these. */
export const REQUIRED_COMMAND_PURPOSES = ["server_setup", "reporting_interval", "heartbeat", "apn"] as const satisfies readonly CommandPurpose[];

/** The order an installer sends the setup commands in: server setup last, because after it the tracker reports to us. */
export const INSTALLER_SETUP_ORDER = ["heartbeat", "reporting_interval", "apn", "server_setup"] as const satisfies readonly CommandPurpose[];

const PURPOSE_LABELS: Record<CommandPurpose, string> = {
  server_setup: "server setup",
  reporting_interval: "reporting interval",
  heartbeat: "heartbeat",
  apn: "APN",
  settings_read: "settings read",
  restart: "restart",
  engine_cut: "cut engine",
  engine_restore: "restore engine",
  other: "other",
};

export function isCommandPurpose(value: unknown): value is CommandPurpose {
  return typeof value === "string" && (COMMAND_PURPOSES as readonly string[]).includes(value);
}

export function purposeLabel(purpose: CommandPurpose): string {
  return PURPOSE_LABELS[purpose];
}

/** The purpose a legacy command most likely has, from its GT06-style text. */
export function inferPurpose(command: string): CommandPurpose {
  const text = command.trim().toUpperCase().replace(/\s+/g, "");
  if (text.startsWith("SERVER")) return "server_setup";
  if (text.startsWith("TIMER")) return "reporting_interval";
  if (text.startsWith("HBT")) return "heartbeat";
  if (text.startsWith("APN")) return "apn";
  if (/^(PARAM|GPRSSET|STATUS)/.test(text)) return "settings_read";
  if (text.startsWith("RELAY,1")) return "engine_cut";
  if (text.startsWith("RELAY,0")) return "engine_restore";
  return "other";
}

export const LOCATION_COMMAND_MESSAGE = "Commands that report the tracker's location are not allowed";

/** True for a command that makes the tracker report where it is. These are never stored or sent. */
export function isLocationCommand(command: string): boolean {
  return /^(WHERE|URL|POSITION)/.test(command.trim().toUpperCase().replace(/\s+/g, ""));
}

export const LOCATION_REDACTED = "Location removed";

const POSITION_PATTERNS = [
  /[NS]\s*-?\d{1,2}\.\d+\s*,\s*[EW]\s*-?\d{1,3}\.\d+/i,
  /\b(lat|lati|latitude|lon|lng|long|longitude)\s*[:=]/i,
  /maps\.google\.|google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.app\.goo\.gl/i,
];

/** A tracker reply with any position in it is replaced whole, so no location leaves the backend. */
export function redactPosition(text: string): string {
  return POSITION_PATTERNS.some((p) => p.test(text)) ? LOCATION_REDACTED : text;
}

/** The stored purpose, or for a row saved before purposes existed, the inferred one. */
export function purposeOf(command: { command: string; purpose?: unknown }): CommandPurpose {
  return isCommandPurpose(command.purpose) ? command.purpose : inferPurpose(command.command);
}

export function missingRequiredPurposes(commands: { command: string; purpose?: unknown }[]): CommandPurpose[] {
  const have = new Set(commands.map(purposeOf));
  return REQUIRED_COMMAND_PURPOSES.filter((p) => !have.has(p));
}

export function missingPurposesMessage(missing: CommandPurpose[]): string {
  return `Add commands for: ${missing.map(purposeLabel).join(", ")}`;
}
