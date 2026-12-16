import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { DEVICE_LIFECYCLE_LABELS, protocolNeedsPort, revealsEndpoint, type ServerEndpoint } from "@shared/devices";
import type { Device } from "../../domain/entities/device.entity";
import { DeviceNotFoundError } from "../../domain/errors/device-not-found.error";
import {
  DEVICE_CATALOG_PORT,
  type DeviceCatalogPort,
} from "../../domain/ports/device-catalog.port";
import { scopeKey, type InstallerScopeEntry } from "../../domain/ports/installer-device-scope.port";
import { GetDeviceDiagnosticsUseCase } from "./get-device-diagnostics.use-case";
import { summariseDevices } from "./get-installation-queue.use-case";
import { VERIFICATION_FAILURE_MESSAGES } from "./record-verification-failure.use-case";
import {
  GetVerificationMonitorUseCase,
  type VerificationMonitorRow,
} from "./get-verification-monitor.use-case";

type VerificationState = "not_started" | "waiting" | "failed" | "verified";

const VERIFICATION_LABELS: Record<VerificationState, string> = {
  not_started: "Not started",
  waiting: "Waiting",
  failed: "Failed",
  verified: "Verified",
};

const FAILURE_MESSAGES: Record<string, string> = VERIFICATION_FAILURE_MESSAGES;

type FailureLike = { reason: string; detail: string | null };

/** A failure as the installer sees it: a detail that would show the server address or port gives way to the named cause. */
function toError(failure: FailureLike, endpoint: ServerEndpoint) {
  const fallback = FAILURE_MESSAGES[failure.reason] ?? "Verification failed";
  const detail = failure.reason === "wrong_port" || revealsEndpoint(failure.detail, endpoint) ? null : failure.detail;
  return { code: failure.reason, message: detail ?? fallback };
}

function toItem(entry: InstallerScopeEntry, device: Device, row: VerificationMonitorRow, endpoint: ServerEndpoint) {
  const status: VerificationState = device.verificationStatus ?? "not_started";
  return {
    deviceId: device.id,
    jobNumber: entry.jobNumber,
    name: device.name,
    manufacturer: device.manufacturer,
    model: device.model,
    imei: device.imei,
    status,
    statusLabel: VERIFICATION_LABELS[status],
    configuredAt: row.configuredAt,
    secondsSinceConfigured: row.secondsSinceConfigured,
    lastSeenAt: row.lastSeen,
    verificationDeadline: row.verificationDeadline,
    verificationError: revealsEndpoint(device.verificationError, endpoint) ? "verification failed" : device.verificationError,
    errors: row.errors.map((e) => toError(e, endpoint)),
  };
}

/**
 * The installer's Verification and Troubleshooting tabs, over the devices auth
 * says are theirs. Each device is read in the tenant its job belongs to, and a
 * device outside the scope answers as a missing one.
 */
@Injectable()
export class InstallerDevicesUseCases {
  constructor(
    @Inject(GetVerificationMonitorUseCase) private readonly monitor: GetVerificationMonitorUseCase,
    @Inject(GetDeviceDiagnosticsUseCase) private readonly diagnostics: GetDeviceDiagnosticsUseCase,
    @Inject(DEVICE_CATALOG_PORT) private readonly catalog: DeviceCatalogPort,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async verification(scope: InstallerScopeEntry[], now = new Date()) {
    const found = await this.monitor.forDevices(scope, now);
    const proxyPorts = (await this.catalog.maskPorts?.()) ?? [];
    const byKey = new Map(found.map((hit) => [scopeKey(hit.device.tenantId, hit.device.id), hit]));
    const items = scope.flatMap((entry) => {
      const hit = byKey.get(scopeKey(entry.tenantId, entry.deviceId));
      return hit ? [toItem(entry, hit.device, hit.row, this.endpoint(hit.device.port, proxyPorts))] : [];
    });
    const summary = summariseDevices(found.map(({ device }) => device), now);

    return {
      summary: {
        awaitingSignal: summary.awaitingSignal,
        failed: summary.failedVerification,
        verifiedToday: summary.verifiedToday,
      },
      items,
    };
  }

  async diagnose(scope: InstallerScopeEntry[], deviceId: string) {
    const entry = scope.find((candidate) => candidate.deviceId === deviceId);
    if (!entry) throw new DeviceNotFoundError(deviceId);

    const result = await this.diagnostics.execute(deviceId, entry.tenantId);
    const { device } = result;
    const setup = await this.expectedSetup(device.manufacturer, device.model);
    const proxyPorts = (await this.catalog.maskPorts?.()) ?? [];
    return {
      device: {
        id: device.id,
        name: device.name,
        manufacturer: device.manufacturer,
        model: device.model,
        jobNumber: entry.jobNumber,
      },
      imei: device.imei,
      status: device.lifecycleStatus,
      statusLabel: DEVICE_LIFECYCLE_LABELS[device.lifecycleStatus],
      lastSeenAt: device.lastSeen,
      configuredAt: device.configuredAt,
      errors: result.failures.map((e) => toError(e, this.endpoint(setup.port, proxyPorts))),
      expectedSetup: { protocol: setup.protocol, serverAddressSet: setup.serverAddressSet, portSet: setup.port !== null },
    };
  }

  private endpoint(port: number | null, proxyPorts: number[]): ServerEndpoint {
    return { host: this.config.fleet.telemetryIngestHost || null, port, ports: proxyPorts };
  }

  /** What the device should report with: whether this deployment has a host, and the protocol and port its model uses. */
  private async expectedSetup(manufacturer: string, model: string) {
    const entry = await this.catalog.findModel(manufacturer, model);
    return {
      serverAddressSet: Boolean(this.config.fleet.telemetryIngestHost),
      protocol: entry?.protocol ?? null,
      port: entry && protocolNeedsPort(entry.protocol) ? entry.defaultPort : null,
    };
  }
}
