import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { RecordDeviceTelemetryUseCase } from "./contexts/fleet/devices/application/use-cases/record-device-telemetry.use-case";
import { busVerifier } from "./verified-bus-handler";

/**
 * Closes a verification window when the device finally speaks.
 *
 * Subscribed separately from the vehicle location listener because the two want
 * different things from the same event. That one needs a vehicle; a device
 * being installed has none yet, which is exactly the case this must catch.
 *
 * The device id is used first and the IMEI second: tracking resolves the id
 * from the IMEI, and on a cold cache it forwards the IMEI as the id.
 */
@Injectable()
export class DeviceTelemetryListener implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeviceTelemetryListener.name);

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(RecordDeviceTelemetryUseCase)
    private readonly recordTelemetry: RecordDeviceTelemetryUseCase,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const subscribe = (topic: "vehicle.location.updated" | "device.heartbeat.received", durable: string) => this.bus.subscribe(
      `tm.*.${topic}`,
      busVerifier(this.config, this.logger)(async (envelope) => {
        if (envelope.type !== topic) return;
        const deviceId = typeof envelope.data["device_id"] === "string" ? envelope.data["device_id"] : null;
        const imei = typeof envelope.data["imei"] === "string" ? envelope.data["imei"] : null;
        const heartbeat = topic === "device.heartbeat.received";
        if (heartbeat ? !deviceId || !imei : !deviceId && !imei) return;
        const protocol = envelope.data["protocol"];

        await this.recordTelemetry.execute({
          tenantId: envelope.tenant_id,
          deviceId,
          imei,
          reportedAt: envelope.occurred_at,
          reportedProtocol: typeof protocol === "string" && protocol ? protocol : undefined,
          heartbeat,
          verificationWindowMs: this.config.fleet?.deviceVerificationWindowMinutes * 60_000,
          signalStrength: percent(envelope.data["signal_strength"]),
          batteryLevel: percent(envelope.data["battery_level"]),
        });
      }),
      durable,
    );
    await subscribe("vehicle.location.updated", "device-verification");
    await subscribe("device.heartbeat.received", "device-heartbeat-verification");
  }
}

function percent(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(100, Math.max(0, value))) : undefined;
}
