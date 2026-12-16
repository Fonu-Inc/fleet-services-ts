import { Inject, Injectable } from '@nestjs/common';
import { LOCATION_COMMAND_MESSAGE, isLocationCommand, redactPosition } from '@shared/devices';
import { FleetFactsService } from '../../../../fleet-facts.service';
import type { DeviceLink, DeviceLinkSend, DeviceLinkState } from '@auth/installation/domain/ports/device-link.port';
import type { DeviceTelemetry, TelemetryReport } from '@auth/installation/domain/device-telemetry';

const date = (value: unknown): Date | null => {
  const d = typeof value === 'string' ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const bool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

/** GT06 reports `charge` (external power on); others a supply voltage in `power`. */
function externalPower(attributes: Record<string, unknown>): boolean | null {
  const charge = bool(attributes.charge);
  if (charge !== null) return charge;
  const power = num(attributes.power);
  return power === null ? null : power > 0;
}

function cellsOf(network: unknown): { mcc: number; mnc: number }[] {
  const towers = (network as { cellTowers?: unknown } | null)?.cellTowers;
  if (!Array.isArray(towers)) return [];
  return towers.flatMap((t: Record<string, unknown>) => {
    const mcc = num(t?.mobileCountryCode);
    const mnc = num(t?.mobileNetworkCode);
    return mcc !== null && mnc !== null ? [{ mcc, mnc }] : [];
  });
}

export function toTelemetry(data: Record<string, unknown>): DeviceTelemetry {
  const rows = Array.isArray(data.positions) ? (data.positions as Array<Record<string, unknown>>) : [];
  const reports: TelemetryReport[] = rows.flatMap((p) => {
    const at = date(p.serverTime) ?? date(p.deviceTime) ?? date(p.fixTime);
    if (!at) return [];
    const attributes = (p.attributes && typeof p.attributes === 'object' ? p.attributes : {}) as Record<string, unknown>;
    return [{
      at,
      fixTime: date(p.fixTime),
      valid: p.valid === true,
      ignition: bool(attributes.ignition),
      externalPower: externalPower(attributes),
      signal: num(attributes.rssi),
      satellites: num(attributes.sat),
      iccid: typeof attributes.iccid === 'string' && attributes.iccid.trim() ? attributes.iccid.trim() : null,
      cells: cellsOf(p.network),
    }];
  });
  return {
    configured: data.configured === true,
    known: data.known === true,
    online: data.online === true,
    lastUpdate: date(data.lastUpdate),
    reports: reports.sort((a, b) => a.at.getTime() - b.at.getTime()),
  };
}

@Injectable()
export class FleetDeviceLink implements DeviceLink {
  constructor(@Inject(FleetFactsService) private readonly fleet: FleetFactsService) {}

  async state(imei: string, since: Date | null = null): Promise<DeviceLinkState | null> {
    const data = await this.fleet.traccarState(imei, since);
    if (!data) return null;
    const fix = data.gpsFix as { valid?: unknown; fixTime?: unknown } | null | undefined;
    const replies = Array.isArray(data.replies) ? (data.replies as Array<{ text?: unknown; at?: unknown }>) : [];
    return {
      configured: data.configured === true,
      online: data.online === true,
      gpsFix: fix ? { valid: fix.valid === true, fixTime: date(fix.fixTime) } : null,
      replies: replies.flatMap((r) => {
        const at = date(r.at);
        return typeof r.text === 'string' && at ? [{ text: redactPosition(r.text), at }] : [];
      }),
    };
  }

  async telemetry(imei: string, since: Date, limit: number): Promise<DeviceTelemetry | null> {
    const data = await this.fleet.traccarTelemetry(imei, since, limit);
    return data ? toTelemetry(data) : null;
  }

  async send(imei: string, command: string): Promise<DeviceLinkSend> {
    if (isLocationCommand(command)) return { sent: false, reason: LOCATION_COMMAND_MESSAGE };
    const data = await this.fleet.traccarCommand(imei, command);
    if (!data) return { sent: false, reason: 'The tracking server could not be reached' };
    return { sent: data.sent === true, queued: data.queued === true, reason: typeof data.reason === 'string' ? data.reason : null };
  }
}
