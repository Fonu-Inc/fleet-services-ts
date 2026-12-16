import { Inject, Injectable } from '@nestjs/common';
import { FleetFactsService } from '../../../../fleet-facts.service';
import type { DeviceLink, DeviceLinkSend, DeviceLinkState } from '@auth/installation/domain/ports/device-link.port';

const date = (value: unknown): Date | null => {
  const d = typeof value === 'string' ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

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
        return typeof r.text === 'string' && at ? [{ text: r.text, at }] : [];
      }),
    };
  }

  async send(imei: string, command: string): Promise<DeviceLinkSend> {
    const data = await this.fleet.traccarCommand(imei, command);
    if (!data) return { sent: false, reason: 'The tracking server could not be reached' };
    return { sent: data.sent === true, queued: data.queued === true, reason: typeof data.reason === 'string' ? data.reason : null };
  }
}
