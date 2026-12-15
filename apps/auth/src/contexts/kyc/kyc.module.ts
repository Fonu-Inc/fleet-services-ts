import { Module } from '@nestjs/common';
import { AppConfigService, ConfigModule } from '@shared/config';
import { ObjectStorageModule } from '@shared/object-storage';
import { EncryptedDocumentStore } from '../../encrypted-document-store';
import { KycCircuitBreaker, systemClock, KYC_CIRCUIT_BREAKER, KYC_CLOCK } from './application/circuit-breaker';
import { createKycRegistry } from './application/create-kyc-registry';
import { KycResultListeners } from './application/kyc-result-listeners';
import { KycVerifications } from './application/kyc-verifications';
import { LivenessSessions } from './application/liveness-sessions';
import { LIVENESS_SESSION_REPOSITORY, type LivenessSessionRepository } from './domain/liveness';
import { buildLivenessProviders } from './infrastructure/liveness/liveness-catalogue';
import { InMemoryLivenessSessionRepository } from './infrastructure/persistence/in-memory-liveness-session.repository';
import { MikroLivenessSessionRepository } from './infrastructure/persistence/mikro-liveness-session.repository';
import { DOCUMENT_EXTRACTOR } from './domain/document-extraction';
import { KYC_AUDIT_REPOSITORY, type KycAuditRepository } from './domain/kyc-audit';
import { KYB_VERIFICATION } from './domain/kyc';
import {
  KYC_VERIFICATION_REPOSITORY,
  type KycVerificationRepository,
} from './domain/verification-repository';
import { HttpDocumentExtractor } from './infrastructure/extraction/http-document.extractor';
import { InMemoryKycAuditRepository } from './infrastructure/persistence/in-memory-kyc-audit.repository';
import { InMemoryKycVerificationRepository } from './infrastructure/persistence/in-memory-kyc-verification.repository';
import { MikroKycAuditRepository } from './infrastructure/persistence/mikro-kyc-audit.repository';
import { MikroKycVerificationRepository } from './infrastructure/persistence/mikro-kyc-verification.repository';
import { KycVerificationSweep } from './infrastructure/sweep/kyc-verification.sweep';

/** Provides the registry and extraction ports; onboarding supplies nothing. */
@Module({
  // ConfigModule is not global: without this import the providers cannot resolve.
  imports: [ConfigModule, ObjectStorageModule],
  providers: [
    EncryptedDocumentStore,
    HttpDocumentExtractor,
    { provide: DOCUMENT_EXTRACTOR, useExisting: HttpDocumentExtractor },

    InMemoryKycAuditRepository,
    MikroKycAuditRepository,
    InMemoryKycVerificationRepository,
    MikroKycVerificationRepository,
    {
      provide: KYC_VERIFICATION_REPOSITORY,
      inject: [
        InMemoryKycVerificationRepository,
        MikroKycVerificationRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryKycVerificationRepository,
        mikro: MikroKycVerificationRepository,
        config: AppConfigService,
      ): KycVerificationRepository =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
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

    { provide: KYC_CIRCUIT_BREAKER, useFactory: () => new KycCircuitBreaker(systemClock) },
    {
      provide: KYB_VERIFICATION,
      inject: [AppConfigService, KYC_AUDIT_REPOSITORY, KYC_CIRCUIT_BREAKER],
      useFactory: (config: AppConfigService, audit: KycAuditRepository, breaker: KycCircuitBreaker) =>
        createKycRegistry(config, audit, { breaker }),
    },

    InMemoryLivenessSessionRepository,
    MikroLivenessSessionRepository,
    {
      provide: LIVENESS_SESSION_REPOSITORY,
      inject: [InMemoryLivenessSessionRepository, MikroLivenessSessionRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryLivenessSessionRepository,
        mikro: MikroLivenessSessionRepository,
        config: AppConfigService,
      ): LivenessSessionRepository => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    {
      provide: LivenessSessions,
      inject: [AppConfigService, LIVENESS_SESSION_REPOSITORY, KYC_CIRCUIT_BREAKER],
      useFactory: (config: AppConfigService, sessions: LivenessSessionRepository, breaker: KycCircuitBreaker) =>
        new LivenessSessions(buildLivenessProviders(config), sessions, breaker),
    },

    { provide: KYC_CLOCK, useValue: systemClock },
    KycResultListeners,
    KycVerifications,
    KycVerificationSweep,
  ],
  exports: [
    KYB_VERIFICATION,
    DOCUMENT_EXTRACTOR,
    KYC_VERIFICATION_REPOSITORY,
    KycResultListeners,
    KycVerifications,
    LivenessSessions,
  ],
})
export class KycModule {}
