import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ObjectUpload, ObjectUploadSink } from '@shared/object-storage';
import { PLATFORM_USAGE_REPOSITORY, type PlatformUsageRepository } from '../../../platform-usage-events';

/** One storage row per upload. */
@Injectable()
export class ObjectUploadUsageSink implements ObjectUploadSink {
  constructor(@Inject(PLATFORM_USAGE_REPOSITORY) private readonly usage: PlatformUsageRepository) {}

  async uploaded(upload: ObjectUpload): Promise<void> {
    await this.usage.append({
      occurredAt: upload.uploadedAt,
      kind: 'storage',
      purpose: 'upload',
      tenantId: upload.tenantId,
      subjectType: 'object',
      subjectId: upload.key,
      provider: upload.provider,
      providerReference: null,
      units: upload.bytes,
      unitName: 'bytes',
      outcome: null,
      isRetry: false,
      // Every put is stored again, even under the same key.
      sourceId: `storage:upload:${randomUUID()}`,
      actorType: upload.actorId ? 'user' : 'system',
      actorId: upload.actorId,
      details: { objectKind: upload.objectKind, contentType: upload.contentType, visibility: upload.visibility },
    });
  }
}
