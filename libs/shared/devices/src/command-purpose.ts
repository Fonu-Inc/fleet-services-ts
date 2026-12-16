/** What a device partner's saved command does, so the platform knows which one to send for each setup step. */
export const COMMAND_PURPOSES = [
  "server_setup",
  "reporting_interval",
  "heartbeat",
  "apn",
  "settings_read",
  "location",
  "restart",
  "engine_cut",
  "engine_restore",
  "other",
] as const;
export type CommandPurpose = (typeof COMMAND_PURPOSES)[number];

/** A model cannot be approved without these. */
export const REQUIRED_COMMAND_PURPOSES = ["server_setup", "reporting_interval", "heartbeat"] as const satisfies readonly CommandPurpose[];

/** The order an installer sends the setup commands in: server setup last, because after it the tracker reports to us. */
export const INSTALLER_SETUP_ORDER = ["heartbeat", "reporting_interval", "apn", "server_setup"] as const satisfies readonly CommandPurpose[];

const PURPOSE_LABELS: Record<CommandPurpose, string> = {
  server_setup: "server setup",
  reporting_interval: "reporting interval",
  heartbeat: "heartbeat",
  apn: "APN",
  settings_read: "settings read",
  location: "location",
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
  if (text.startsWith("WHERE")) return "location";
  if (text.startsWith("RELAY,1")) return "engine_cut";
  if (text.startsWith("RELAY,0")) return "engine_restore";
  return "other";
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
