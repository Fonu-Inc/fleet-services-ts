import { Test } from "@nestjs/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfigModule } from "@shared/config";
import type { KycProviderRegistry } from "@auth/kyc/application/kyc-provider-registry";
import { DOCUMENT_EXTRACTOR } from "@auth/kyc/domain/document-extraction";
import { KYC_AUDIT_REPOSITORY, type KycAuditRepository } from "@auth/kyc/domain/kyc-audit";
import { KYB_VERIFICATION } from "@auth/kyc/domain/kyc";
import { HttpDocumentExtractor } from "@auth/kyc/infrastructure/extraction/http-document.extractor";
import { InMemoryKycAuditRepository } from "@auth/kyc/infrastructure/persistence/in-memory-kyc-audit.repository";
import { KycModule } from "@auth/kyc/kyc.module";

/**
 * The tokens are what onboarding injects. If the module cannot resolve them the
 * application does not boot at all — this is the check that catches a missing
 * module import before a deploy does.
 */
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

      // With no keys configured the walk is empty, but it still answers rather
      // than throwing — and it writes through the repository DI selected.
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
