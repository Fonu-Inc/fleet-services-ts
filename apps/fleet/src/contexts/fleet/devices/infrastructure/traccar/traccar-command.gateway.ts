import { Inject, Injectable } from "@nestjs/common";
import axios from "axios";
import { AppConfigService } from "@shared/config";

const REQUEST_TIMEOUT_MS = 6000;

export type TraccarCommandReply = { text: string; at: string };

export type TraccarDeviceState = {
  configured: boolean;
  known: boolean;
  online: boolean;
  lastUpdate: string | null;
  gpsFix: { valid: boolean; fixTime: string | null } | null;
  replies: TraccarCommandReply[];
};

/** One report as auth's setup checks read it: times, fix, the attributes they judge, and the serving cell. */
export type TraccarPositionFact = {
  fixTime: string | null;
  deviceTime: string | null;
  serverTime: string | null;
  valid: boolean;
  attributes: Record<string, unknown>;
  network: Record<string, unknown> | null;
};

/** A parked vehicle reporting without a fix is not a fault: only a running or moving one reads false. */
export function gpsFixOf(valid: unknown, attributes: Record<string, unknown>): boolean | null {
  if (valid === true) return true;
  return valid === false && (attributes.ignition === true || attributes.motion === true) ? false : null;
}

export type TraccarTelemetry = {
  configured: boolean;
  known: boolean;
  online: boolean;
  lastUpdate: string | null;
  positions: TraccarPositionFact[];
};

const FACT_ATTRIBUTES = ["ignition", "power", "charge", "rssi", "sat", "iccid", "result", "motion", "batteryLevel"];

export type TraccarCommandOutcome = { configured: boolean; sent: boolean; queued?: boolean; reason: string | null };

/** Traccar answers a refused command with plain text (or a stack trace), whose first line says why; it is kept in the reason. */
export function refusalReason(status: number, body: unknown): string {
  const text = typeof body === "string" ? body : body == null ? "" : JSON.stringify(body);
  const detail = text.split("\n")[0]!.trim().slice(0, 300);
  const said = detail ? `: ${detail}` : "";
  if (/failed to send command/i.test(detail)) return `The device isn't connected to the tracking server right now (${status}${said})`;
  if (/operation restricted/i.test(detail)) return `The tracking server doesn't allow this account to send commands (${status}${said})`;
  return `The tracking server refused the command (${status}${said})`;
}

const OFFLINE: Omit<TraccarDeviceState, "configured" | "known"> = { online: false, lastUpdate: null, gpsFix: null, replies: [] };

/**
 * Commands to a tracker over its live GPRS session, and the replies Traccar stored for them.
 * Replies come from Traccar's commandResult events, so no forwarding config is needed.
 */
@Injectable()
export class TraccarCommandGateway {
  private readonly baseUrl: string;
  private readonly authHeader: string;

  constructor(@Inject(AppConfigService) config: AppConfigService) {
    this.baseUrl = config.traccar.baseUrl.replace(/\/+$/, "");
    const token = Buffer.from(`${config.traccar.serviceEmail}:${config.traccar.servicePassword}`).toString("base64");
    this.authHeader = `Basic ${token}`;
  }

  get configured(): boolean {
    return Boolean(this.baseUrl);
  }

  async state(imei: string, since: Date | null): Promise<TraccarDeviceState> {
    if (!this.configured) return { configured: false, known: false, ...OFFLINE };
    const device = await this.device(imei);
    if (!device) return { configured: true, known: false, ...OFFLINE };
    const [latest, events] = await Promise.all([this.latestPosition(device.id), since ? this.replies(device.id, since) : []]);
    const gpsFix = latest ? { valid: latest.valid === true, fixTime: latest.fixTime ?? null } : null;
    const result = latest?.attributes?.result;
    const resultAt = latest?.serverTime ?? latest?.deviceTime;
    const fromPosition = since && !events.length && typeof result === "string" && resultAt && Date.parse(resultAt) >= since.getTime()
      ? [{ text: result, at: resultAt }]
      : [];
    const replies = events.length ? events : fromPosition;
    return {
      configured: true,
      known: true,
      online: device.status === "online",
      lastUpdate: typeof device.lastUpdate === "string" ? device.lastUpdate : null,
      gpsFix,
      replies,
    };
  }

  /** The device's reports since `since`, oldest first, at most `limit` of the latest. */
  async telemetry(imei: string, since: Date, limit: number): Promise<TraccarTelemetry> {
    const none = { online: false, lastUpdate: null, positions: [] };
    if (!this.configured) return { configured: false, known: false, ...none };
    const device = await this.device(imei);
    if (!device) return { configured: true, known: false, ...none };
    type Position = { fixTime?: string; deviceTime?: string; serverTime?: string; valid?: boolean; attributes?: Record<string, unknown>; network?: unknown };
    const rows = await this.get<Position[]>("/api/positions", {
      deviceId: device.id, from: since.toISOString(), to: new Date(Date.now() + 60_000).toISOString(),
    });
    const at = (p: Position) => Date.parse(p.serverTime ?? p.deviceTime ?? p.fixTime ?? "") || 0;
    const positions = (Array.isArray(rows) ? rows : []).sort((a, b) => at(a) - at(b)).slice(-limit).map((p) => ({
      fixTime: p.fixTime ?? null,
      deviceTime: p.deviceTime ?? null,
      serverTime: p.serverTime ?? null,
      valid: p.valid === true,
      attributes: Object.fromEntries(FACT_ATTRIBUTES.filter((k) => p.attributes?.[k] !== undefined).map((k) => [k, p.attributes![k]])),
      network: p.network && typeof p.network === "object" ? (p.network as Record<string, unknown>) : null,
    }));
    return {
      configured: true,
      known: true,
      online: device.status === "online",
      lastUpdate: typeof device.lastUpdate === "string" ? device.lastUpdate : null,
      positions,
    };
  }

  /** Whether the latest report says the unit is on vehicle power: `charge` first, then `power` volts; null when it says neither. */
  async externalPower(imei: string): Promise<boolean | null> {
    return (await this.powerAndFix(imei)).externalPower;
  }

  /**
   * Vehicle power as externalPower reads it, and whether the latest report had a satellite fix (see gpsFixOf); nulls when unknown.
   */
  async powerAndFix(imei: string): Promise<{ externalPower: boolean | null; gpsFix: boolean | null }> {
    const unknown = { externalPower: null, gpsFix: null };
    if (!this.configured) return unknown;
    const device = await this.device(imei);
    if (!device) return unknown;
    const position = await this.latestPosition(device.id);
    if (!position) return unknown;
    const attributes = position.attributes ?? {};
    const externalPower = typeof attributes.charge === "boolean"
      ? attributes.charge
      : typeof attributes.power === "number" ? attributes.power > 0 : null;
    return { externalPower, gpsFix: gpsFixOf(position.valid, attributes) };
  }

  async send(imei: string, data: string): Promise<TraccarCommandOutcome> {
    if (!this.configured) return { configured: false, sent: false, reason: "Traccar is not configured" };
    const device = await this.device(imei);
    if (!device) return { configured: true, sent: false, reason: "The device is not registered on the tracking server" };
    const res = await axios.post(
      `${this.baseUrl}/api/commands/send`,
      { deviceId: device.id, type: "custom", attributes: { data }, textChannel: false },
      { headers: this.headers(), validateStatus: () => true, timeout: REQUEST_TIMEOUT_MS },
    );
    if (res.status === 200) return { configured: true, sent: true, reason: null };
    // No live session: Traccar queues it and writes it on the device's next report.
    if (res.status === 202) return { configured: true, sent: true, queued: true, reason: null };
    return { configured: true, sent: false, reason: refusalReason(res.status, res.data) };
  }

  private headers() {
    return { "Content-Type": "application/json", Accept: "application/json", Authorization: this.authHeader };
  }

  private async get<T>(path: string, params: Record<string, string | number>): Promise<T | null> {
    const res = await axios.get(`${this.baseUrl}${path}`, { params, headers: this.headers(), validateStatus: () => true, timeout: REQUEST_TIMEOUT_MS });
    return res.status >= 200 && res.status < 300 ? (res.data as T) : null;
  }

  private async device(imei: string): Promise<{ id: number; status?: string; lastUpdate?: unknown } | null> {
    const rows = await this.get<Array<{ id?: number; uniqueId?: string; status?: string; lastUpdate?: unknown }>>("/api/devices", { uniqueId: imei });
    const found = Array.isArray(rows) ? rows.find((r) => r?.uniqueId === imei && typeof r.id === "number") : undefined;
    return found ? { id: found.id!, status: found.status, lastUpdate: found.lastUpdate } : null;
  }

  private async latestPosition(deviceId: number) {
    type Position = { valid?: boolean; fixTime?: string; serverTime?: string; deviceTime?: string; attributes?: Record<string, unknown> };
    const rows = await this.get<Position[]>("/api/positions", { deviceId });
    return Array.isArray(rows) ? rows[0] ?? null : null;
  }

  private async replies(deviceId: number, since: Date): Promise<TraccarCommandReply[]> {
    const events = await this.get<Array<{ eventTime?: string; positionId?: number; attributes?: Record<string, unknown> }>>(
      "/api/reports/events",
      { deviceId, type: "commandResult", from: since.toISOString(), to: new Date(Date.now() + 60_000).toISOString() },
    );
    if (!Array.isArray(events)) return [];
    const out: TraccarCommandReply[] = [];
    for (const event of events) {
      let text = typeof event.attributes?.result === "string" ? event.attributes.result : null;
      if (!text && event.positionId) {
        const positions = await this.get<Array<{ attributes?: Record<string, unknown> }>>("/api/positions", { id: event.positionId });
        const result = Array.isArray(positions) ? positions[0]?.attributes?.result : null;
        text = typeof result === "string" ? result : null;
      }
      if (text && event.eventTime) out.push({ text, at: event.eventTime });
    }
    return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }
}
