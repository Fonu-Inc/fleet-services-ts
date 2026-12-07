import { Module } from '@nestjs/common';
import { AppConfigService, ConfigModule } from '@shared/config';
import { createKycRegistry } from './application/create-kyc-registry';
import { DOCUMENT_EXTRACTOR } from './domain/document-extraction';
import { KYC_AUDIT_REPOSITORY, type KycAuditRepository } from './domain/kyc-audit';
import { KYB_VERIFICATION } from './domain/kyc';
import { HttpDocumentExtractor } from './infrastructure/extraction/http-document.extractor';
import { InMemoryKycAuditRepository } from './infrastructure/persistence/in-memory-kyc-audit.repository';
import { MikroKycAuditRepository } from './infrastructure/persistence/mikro-kyc-audit.repository';

/**
 * Registry checks and document extraction.
 *
 * Onboarding consumes the two tokens this module exports and supplies nothing
 * to it: the providers are chosen from configuration here, so which vendor
 * answers a check is never part of a decision's code.
 */
@Module({
  // AppConfigService is exported by ConfigModule, not registered globally: a
  // feature module has to import it to resolve its own providers.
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
