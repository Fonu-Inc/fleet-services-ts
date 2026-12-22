import { randomUUID } from "node:crypto";
import { Global, Inject, Injectable, Logger, Module } from "@nestjs/common";
import axios from "axios";
import { AppConfigService, ConfigModule } from "@shared/config";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { OBJECT_UPLOAD_SINK, type ObjectUpload, type ObjectUploadSink } from "@shared/object-storage";

/** Posts each upload to auth's platform cost log. */
@Injectable()
export class FleetObjectUploadUsageSink implements ObjectUploadSink {
  private readonly logger = new Logger(FleetObjectUploadUsageSink.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, "fleet");
  }

  async uploaded(upload: ObjectUpload): Promise<void> {
    const headers = this.caller.headers("auth", upload.tenantId ? { tenantId: upload.tenantId } : {});
    if (!headers) return;
    const response = await axios.post(
      `${this.config.auth.serviceUrl}/auth/internal/usage/events`,
      {
        kind: "storage",
        provider: upload.provider,
        occurredAt: upload.uploadedAt.toISOString(),
        actorType: upload.actorId ? "user" : "system",
        actorId: upload.actorId ?? undefined,
        reasonCode: "upload",
        linkedType: "object",
        linkedId: upload.key,
        units: upload.bytes,
        unitName: "bytes",
        sourceId: `storage:upload:${randomUUID()}`,
        details: {
          objectKind: upload.objectKind,
          contentType: upload.contentType,
          visibility: upload.visibility,
        },
      },
      { headers, timeout: 3000, validateStatus: () => true },
    );
    if (response.status !== 200 && response.status !== 201) {
      this.logger.warn(`storage_usage_event_failed:${upload.key}:status=${response.status}`);
    }
  }
}

/** Global so the object storage service finds the sink wherever it is imported. */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [FleetObjectUploadUsageSink, { provide: OBJECT_UPLOAD_SINK, useExisting: FleetObjectUploadUsageSink }],
  exports: [OBJECT_UPLOAD_SINK],
})
export class FleetObjectUploadUsageModule {}
