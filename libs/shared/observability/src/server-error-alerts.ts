import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { EventBus } from "@shared/eventbus";
import { SYSTEM_TENANT_ID } from "@shared/identity";

export type ServerErrorBurstOptions = {
  threshold: number;
  windowMs: number;
  /** Quiet period after an alert, so an outage raises one alert, not one per request. */
  cooldownMs: number;
};

export const DEFAULT_SERVER_ERROR_BURST: ServerErrorBurstOptions = {
  threshold: 20,
  windowMs: 5 * 60_000,
  cooldownMs: 30 * 60_000,
};

/** Counts 5xx answers in a sliding window and says when the count crosses the threshold. */
export class ServerErrorBurst {
  private readonly times: number[] = [];
  private quietUntil = 0;

  constructor(private readonly options: ServerErrorBurstOptions = DEFAULT_SERVER_ERROR_BURST) {}

  /** Records one error; returns the count in the window when an alert is due, else null. */
  record(now: number = Date.now()): number | null {
    const from = now - this.options.windowMs;
    while (this.times.length > 0 && this.times[0]! < from) this.times.shift();
    this.times.push(now);
    if (now < this.quietUntil || this.times.length < this.options.threshold) return null;
    this.quietUntil = now + this.options.cooldownMs;
    return this.times.length;
  }
}

/**
 * The global filter's 5xx hook: raises the platform `system_errors` alert on a
 * burst. Publishes the same alert.raised event auth's PlatformAlertPublisher
 * does, so the notification service routes it by the admin's alert settings.
 */
export function systemErrorAlerts(bus: EventBus, serviceName: string, burst = new ServerErrorBurst()) {
  const logger = new Logger("SystemErrorAlerts");
  return (exception: unknown) => {
    const count = burst.record();
    if (count === null) return;
    const minutes = Math.round(DEFAULT_SERVER_ERROR_BURST.windowMs / 60_000);
    const last = exception instanceof Error ? exception.message.slice(0, 300) : "unknown error";
    void bus
      .publish(`tm.${SYSTEM_TENANT_ID}.alert.raised`, {
        id: randomUUID(),
        type: "alert.raised",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: SYSTEM_TENANT_ID,
        data: {
          alert_type: "system_errors",
          severity: "critical",
          subject: `${serviceName} service: ${count} server errors in ${minutes} minutes`,
          body: `The ${serviceName} service answered ${count} requests with a server error in the last ${minutes} minutes. Latest: ${last}`,
          context: { service: serviceName, count },
        },
      })
      .catch((error: unknown) =>
        logger.warn(`system_error_alert_failed:${error instanceof Error ? error.message : "unknown"}`),
      );
  };
}
