import { Test } from "@nestjs/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfigModule } from "@shared/config";
import type { KycProviderRegistry } from "@auth/kyc/application/kyc-provider-registry";
import { KycResultListeners } from "@auth/kyc/application/kyc-result-listeners";
import { KycVerifications } from "@auth/kyc/application/kyc-verifications";
import { DOCUMENT_EXTRACTOR } from "@auth/kyc/domain/document-extraction";
import { KYC_AUDIT_REPOSITORY, type KycAuditRepository } from "@auth/kyc/domain/kyc-audit";
import { KYB_VERIFICATION } from "@auth/kyc/domain/kyc";
import { HttpDocumentExtractor } from "@auth/kyc/infrastructure/extraction/http-document.extractor";
import { InMemoryKycAuditRepository } from "@auth/kyc/infrastructure/persistence/in-memory-kyc-audit.repository";
import { KycModule } from "@auth/kyc/kyc.module";

/** Catches a missing module import before a deploy: without these tokens the app does not boot. */
describe("KycModule wiring", () => {
  beforeAll(() => {
    process.env.NODE_ENV = "test";
    process.env.PERSISTENCE_BACKEND = "in-memory";
    process.env.JWT_SECRET ||= "test-only-secret-0123456789abcdef";
    process.env.QOREID_CLIENT_ID = "";
    process.env.QOREID_SECRET = "";
    process.env.DOJAH_APP_ID = "";
    process.env.DOJAH_SECRET_KEY = "";
  });

  it("resolves every token onboarding consumes, from the module alone", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule, KycModule],
    }).compile();

    try {
      const registry = moduleRef.get<KycProviderRegistry>(KYB_VERIFICATION);
      const extractor = moduleRef.get(DOCUMENT_EXTRACTOR);
      const audit = moduleRef.get<KycAuditRepository>(KYC_AUDIT_REPOSITORY, {
        strict: false,
      });

      expect(registry).toBeInstanceOf(Object);
      expect(extractor).toBeInstanceOf(HttpDocumentExtractor);
      expect(audit).toBeInstanceOf(InMemoryKycAuditRepository);
      // The engine and the place listeners register come from the same module.
      expect(moduleRef.get(KycVerifications)).toBeInstanceOf(KycVerifications);
      expect(moduleRef.get(KycResultListeners)).toBeInstanceOf(
        KycResultListeners,
      );

      // Empty walk still answers through the DI-selected repository rather than throwing.
      const answer = await registry.verifyCacRegistration({
        rcNumber: "RC1234567",
        organizationName: "Arne Logistics Ltd",
      });

      expect(answer.verdict).toBe("unavailable");
      expect(answer.provider).toBe("none");
      expect((audit as InMemoryKycAuditRepository).entries).toHaveLength(1);
    } finally {
      await moduleRef.close();
    }
  });
});
