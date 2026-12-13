import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { sweepSafely } from '@shared/observability';
import { EncryptedDocumentStore } from './encrypted-document-store';

export const ENCRYPTED_DOCUMENT_PREFIXES = ['auth/onboarding-applications/', 'auth/kyc/', 'system/kyc/'] as const;
const FIRST_RUN_DELAY_MS = 5 * 60 * 1000;

/**
 * Seals identity files stored before encryption, and files under a retired
 * key, once per boot. Counts only in the logs: keys name applications.
 */
@Injectable()
export class DocumentEncryptionBackfillService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DocumentEncryptionBackfillService.name);
  private firstRun: NodeJS.Timeout | null = null;

  constructor(
    @Inject(EncryptedDocumentStore) private readonly store: EncryptedDocumentStore,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm' || !this.config.documentEncryptionKeys) return;
    // shortcut: every replica reads every file once per boot; fine at thousands of files, move to a job past that.
    this.firstRun = setTimeout(() => sweepSafely(this.logger, 'document_encryption_backfill', () => this.run()), FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  async run(): Promise<{ sealed: number; current: number; failed: number }> {
    const counts = { sealed: 0, current: 0, failed: 0 };
    for (const prefix of ENCRYPTED_DOCUMENT_PREFIXES) {
      for (const key of await this.store.listKeys(prefix)) {
        try {
          if (await this.store.reseal(key)) counts.sealed += 1;
          else counts.current += 1;
        } catch (error) {
          counts.failed += 1;
          this.logger.warn(`document_encryption_backfill_failed:${error instanceof Error ? error.name : 'unknown'}`);
        }
      }
    }
    this.logger.log(`document_encryption_backfill sealed=${counts.sealed} current=${counts.current} failed=${counts.failed}`);
    return counts;
  }
}
