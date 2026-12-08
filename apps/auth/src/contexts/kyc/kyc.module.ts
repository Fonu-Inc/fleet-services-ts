import { Module } from '@nestjs/common';
import { AppConfigService, ConfigModule } from '@shared/config';
import { createKycRegistry } from './application/create-kyc-registry';
import { DOCUMENT_EXTRACTOR } from './domain/document-extraction';
import { KYC_AUDIT_REPOSITORY, type KycAuditRepository } from './domain/kyc-audit';
import { KYB_VERIFICATION } from './domain/kyc';
import { HttpDocumentExtractor } from './infrastructure/extraction/http-document.extractor';
import { InMemoryKycAuditRepository } from './infrastructure/persistence/in-memory-kyc-audit.repository';
import { MikroKycAuditRepository } from './infrastructure/persistence/mikro-kyc-audit.repository';

/** Provides the registry and extraction ports; onboarding supplies nothing. */
@Module({
  // ConfigModule is not global: without this import the providers cannot resolve.
  imports: [ConfigModule],
  providers: [
    HttpDocumentExtractor,
    { provide: DOCUMENT_EXTRACTOR, useExisting: HttpDocumentExtractor },

    InMemoryKycAuditRepository,
    MikroKycAuditRepository,
    {
      provide: KYC_AUDIT_REPOSITORY,
      inject: [
        InMemoryKycAuditRepository,
        MikroKycAuditRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryKycAuditRepository,
        mikro: MikroKycAuditRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },

    {
      provide: KYB_VERIFICATION,
      inject: [AppConfigService, KYC_AUDIT_REPOSITORY],
      useFactory: (config: AppConfigService, audit: KycAuditRepository) =>
        createKycRegistry(config, audit),
    },
  ],
  exports: [KYB_VERIFICATION, DOCUMENT_EXTRACTOR],
})
export class KycModule {}
