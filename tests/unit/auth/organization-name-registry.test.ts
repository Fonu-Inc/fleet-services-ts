import { beforeEach, describe, expect, it, vi } from "vitest";
import { Role } from "@shared/rbac";
import { enforceIdentityClaims } from "@auth/onboarding/application/use-cases/support/enforce-identity-claims";
import {
  ApproveOnboardingApplicationUseCase,
  RejectOnboardingApplicationUseCase,
} from "@auth/onboarding/application/use-cases/decide-onboarding-application.use-cases";
import {
  OrganizationNameTakenError,
  type OrganizationNameRegistry,
} from "@auth/onboarding/domain/organization-name-registry";
import type { StoredOnboardingApplication } from "@auth/onboarding/domain/onboarding-application.repository";
import { InMemoryIdentityClaimRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-identity-claim.repository";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { InMemoryOrganizationNameRegistry } from "@auth/onboarding/infrastructure/persistence/in-memory-organization-name-registry";
import {
  SqlOrganizationNameRegistry,
  type SqlExecutor,
} from "@auth/onboarding/infrastructure/persistence/mikro-organization-name-registry";
import { UpdateOrganizationSettingsUseCase } from "../../../apps/auth/src/contexts/auth/session/application/use-cases/update-organization-settings.use-case";
import { buildDefaultOrganizationSettings } from "../../../apps/auth/src/contexts/auth/session/domain/ports/organization-settings.repository.port";
import { CreateSystemTenantUseCase } from "../../../apps/auth/src/create-system-tenant.use-case";
import { UpdateSystemTenantUseCase } from "../../../apps/auth/src/update-system-tenant.use-case";

const NOW = new Date("2026-12-01T12:00:00Z");

function application(id: string, overrides: Partial<StoredOnboardingApplication> = {}): StoredOnboardingApplication {
  return {
    id,
    reference: `APP-2026-${id.toUpperCase()}`,
    tokenHash: `hash-${id}`,
    applicantType: "owner_operator",
    organizationName: "John Okafor Haulage",
    businessEmail: `${id}@example.ng`,
    organizationPhone: "+2348000000000",
    contactFullName: "John Okafor",
    contactRole: null,
    streetAddress: "Mazi Fedelis Street",
    city: "Abuja",
    state: "FCT",
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: null,
    identificationNumber: null,
    m2mPlanCode: "m2m_standard",
    billingCycle: "annual",
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: NOW,
    phoneVerifiedAt: NOW,
    status: "draft",
    stage: "application",
    submittedAt: null,
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    tenantId: null,
    setupLinkStatus: null,
    setupLinkSentAt: null,
    setupLinkError: null,
    setupLinkAttempts: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const systemAdmin = { id: "admin-1", email: "admin@truckmoov.com", tenantId: "system", role: Role.SUPER_ADMIN };
const tokens = { resolveAccessToken: () => ({ id: "admin-1" }) };

describe("Organisation name registry", () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let claims: InMemoryIdentityClaimRepository;
  let names: InMemoryOrganizationNameRegistry;

  beforeEach(() => {
    applications = new InMemoryOnboardingApplicationRepository();
    claims = new InMemoryIdentityClaimRepository();
    names = new InMemoryOrganizationNameRegistry();
  });

  const enforce = (app: StoredOnboardingApplication) => enforceIdentityClaims(claims, applications, app, names);

  it("refuses a second owner operator with the same organisation name", async () => {
    await enforce(application("first"));

    await expect(enforce(application("second"))).rejects.toBeInstanceOf(OrganizationNameTakenError);
    await expect(enforce(application("third", { applicantType: "enterprise" }))).rejects.toMatchObject({
      message: "An organisation with this name already exists.",
      claimTypes: ["organization_name"],
    });
  });

  it("reserves nothing for an owner operator without an organisation name", async () => {
    await enforce(application("first", { organizationName: "" }));

    await expect(enforce(application("second", { organizationName: "" }))).resolves.toBeUndefined();
  });

  it.each(["acme haulage", "ACME HAULAGE", "  Acme   Haulage ", "Acme Haulage Ltd", "Acme Haulage Limited", "Acme-Haulage PLC", "Ácme Haulage, Inc."])(
    "refuses %s once Acme Haulage is taken",
    async (variant) => {
      await enforce(application("first", { applicantType: "enterprise", organizationName: "Acme Haulage" }));

      await expect(enforce(application("second", { applicantType: "enterprise", organizationName: variant }))).rejects.toBeInstanceOf(
        OrganizationNameTakenError,
      );
    },
  );

  it("frees the name an applicant edited away", async () => {
    await enforce(application("first", { organizationName: "Old Name" }));
    await enforce(application("first", { organizationName: "New Name" }));

    await expect(enforce(application("second", { organizationName: "Old Name" }))).resolves.toBeUndefined();
  });

  it("lets exactly one of two concurrent claims win", async () => {
    const results = await Promise.allSettled([
      names.claim({ kind: "application", id: "a" }, "Delta Freight"),
      names.claim({ kind: "application", id: "b" }, "delta freight ltd"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(OrganizationNameTakenError);
  });

  describe("decisions", () => {
    let ids: number;

    beforeEach(() => {
      ids = 0;
    });

    const approve = () =>
      new ApproveOnboardingApplicationUseCase(
        applications,
        {} as never,
        { findByEmail: async () => null } as never,
        {} as never,
        { save: async () => undefined } as never,
        { save: async () => undefined } as never,
        {} as never,
        { generate: () => `id-${++ids}` },
        { availability: async () => ({ tracked: false, availableQuantity: 0 }) } as never,
        { findByTier: async () => null } as never,
        { startIfAbsent: async () => undefined } as never,
        { resolve: async () => null } as never,
        { paymentOpened: async () => undefined } as never,
        {} as never,
        { allocate: async () => undefined } as never,
        undefined,
        names,
      );

    const reject = () =>
      new RejectOnboardingApplicationUseCase(
        applications,
        {} as never,
        {} as never,
        { sendRejected: async () => undefined } as never,
        names,
      );

    it("moves an approved application's name to its tenant", async () => {
      const app = application("first", { status: "submitted", submittedAt: NOW });
      await applications.save(app);
      await enforce(app);

      const { data } = await approve().executeAsSystem("first");

      await expect(names.claim({ kind: "tenant", id: data.tenantId }, app.organizationName)).resolves.toBeUndefined();
      await expect(enforce(application("second"))).rejects.toBeInstanceOf(OrganizationNameTakenError);
    });

    it("refuses to approve an application whose name another holder took", async () => {
      await names.claim({ kind: "tenant", id: "tenant-9" }, "John Okafor Haulage Ltd");
      await applications.save(application("first", { status: "submitted", submittedAt: NOW }));

      await expect(approve().executeAsSystem("first")).rejects.toBeInstanceOf(OrganizationNameTakenError);
      expect((await applications.findById("first"))!.status).toBe("submitted");
    });

    it("frees a rejected application's name", async () => {
      const app = application("first", { status: "submitted", submittedAt: NOW });
      await applications.save(app);
      await enforce(app);

      await reject().executeAsSystem("first", "registry mismatch");

      await expect(enforce(application("second"))).resolves.toBeUndefined();
    });
  });

  describe("system admin", () => {
    const createUseCase = (saves: { onboarding: ReturnType<typeof vi.fn>; settings: ReturnType<typeof vi.fn> }) =>
      new CreateSystemTenantUseCase(
        tokens as never,
        { findById: async () => systemAdmin, findByEmail: async () => null } as never,
        { findByEmail: async () => null, save: async () => undefined } as never,
        { save: saves.settings } as never,
        { sendTenantInviteEmail: async () => undefined } as never,
        { generate: () => `id-${Math.random()}` },
        {} as never,
        { save: saves.onboarding } as never,
        { findByCode: async () => ({ code: "pro" }) } as never,
        { resolve: async () => null } as never,
        undefined,
        names,
      );

    const createCommand = (companyName: string, email: string) => ({
      accessToken: "t",
      company: { companyName, contactName: "Ada Obi", email, organizationType: "enterprise" as const },
      subscription: { planCode: "pro", billingCycle: "monthly" as const },
    });

    it("refuses to create a tenant under a name already held", async () => {
      const saves = { onboarding: vi.fn(async () => undefined), settings: vi.fn(async () => undefined) };
      await createUseCase(saves).execute(createCommand("Swift Logistics Ltd", "a@swift.ng"));
      saves.onboarding.mockClear();

      await expect(createUseCase(saves).execute(createCommand("swift logistics", "b@swift.ng"))).rejects.toBeInstanceOf(
        OrganizationNameTakenError,
      );
      expect(saves.onboarding).not.toHaveBeenCalled();
    });

    function updateUseCase(registry: OrganizationNameRegistry, save: ReturnType<typeof vi.fn>) {
      const company = {
        companyName: "Old Name",
        contactName: "Ada Obi",
        email: "ada@old.ng",
        phoneNumber: null,
        billingEmail: null,
        businessAddress: "12 Marina Road, Lagos",
        organizationType: "enterprise",
      };
      const settings = buildDefaultOrganizationSettings("tenant-1");
      settings.branding.organizationName = "Old Name";
      return new UpdateSystemTenantUseCase(
        tokens as never,
        { findById: async () => systemAdmin, findAllByTenant: async () => [{ id: "u1" }] } as never,
        {} as never,
        { findByTenantId: async () => settings, save: async () => undefined } as never,
        {} as never,
        { generate: () => "id" },
        {} as never,
        { findByTenantId: async () => ({ id: "onb-1", tenantId: "tenant-1", status: "managed", company, subscription: { planCode: "pro", billingCycle: "monthly" }, features: {}, createdByUserId: "admin-1", createdAt: NOW }), save } as never,
        {
          execute: async () => ({
            data: { tenant: { name: "Old Name", email: "ada@old.ng", organizationType: "enterprise", plan: "professional", planCode: "pro", address: company.businessAddress, phone: null, billingEmail: null, features: {} } },
          }),
        } as never,
        { findByTier: async () => null } as never,
        registry,
      );
    }

    it("refuses to rename a tenant to a name another holder has", async () => {
      await names.claim({ kind: "tenant", id: "tenant-1" }, "Old Name");
      await names.claim({ kind: "tenant", id: "tenant-2" }, "Taken Name Ltd");
      const save = vi.fn(async () => undefined);

      await expect(
        updateUseCase(names, save).execute({ accessToken: "t", tenantId: "tenant-1", company: { companyName: "TAKEN name" } }),
      ).rejects.toBeInstanceOf(OrganizationNameTakenError);
      expect(save).not.toHaveBeenCalled();
    });

    it("does not re-check a tenant whose name is unchanged", async () => {
      await names.claim({ kind: "tenant", id: "tenant-2" }, "Old Name");
      const save = vi.fn(async () => undefined);

      await expect(
        updateUseCase(names, save).execute({ accessToken: "t", tenantId: "tenant-1", company: { phoneNumber: "+2348011111111" } }),
      ).resolves.toBeDefined();
      expect(save).toHaveBeenCalled();
    });
  });

  describe("tenant settings", () => {
    it("refuses a rename to a name another holder has, and keeps the old one", async () => {
      await names.claim({ kind: "tenant", id: "t1" }, "Old Name");
      await names.claim({ kind: "application", id: "app-9" }, "Taken Name");
      const current = buildDefaultOrganizationSettings("t1");
      current.branding.organizationName = "Old Name";
      const repo = { findByTenantId: vi.fn(async () => current), save: vi.fn(async () => undefined) };
      const users = { findById: vi.fn(async () => ({ id: "u1", email: "a@b.ng", tenantId: "t1", role: Role.ENTERPRISE_ADMIN })) };
      const useCase = new UpdateOrganizationSettingsUseCase(tokens as never, users as never, repo as never, { idleTimeoutMinutes: async () => null } as never, names);

      await expect(useCase.execute({ accessToken: "t", branding: { organizationName: "Taken Name Limited" } })).rejects.toBeInstanceOf(
        OrganizationNameTakenError,
      );
      expect(repo.save).not.toHaveBeenCalled();
      await expect(names.claim({ kind: "application", id: "app-10" }, "Old Name")).rejects.toBeInstanceOf(OrganizationNameTakenError);
    });
  });
});

describe("SQL organisation name registry", () => {
  function fakeDatabase() {
    const rows = new Map<string, { holder_kind: string; holder_id: string }>();
    const execute: SqlExecutor = async (sql, params) => {
      if (!sql.startsWith("insert")) return [];
      await Promise.resolve();
      const [key, kind, id] = params as string[];
      const held = rows.get(key);
      if (!held) {
        rows.set(key, { holder_kind: kind, holder_id: id });
        return [{ name_key: key }];
      }
      return held.holder_kind === kind && held.holder_id === id ? [{ name_key: key }] : [];
    };
    return { rows, execute };
  }

  it("lets one of two concurrent creates win and refuses the other", async () => {
    const registry = new SqlOrganizationNameRegistry(fakeDatabase().execute);

    const results = await Promise.allSettled([
      registry.claim({ kind: "tenant", id: "t1" }, "Delta Freight"),
      registry.claim({ kind: "tenant", id: "t2" }, "DELTA FREIGHT LTD"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(OrganizationNameTakenError);
  });

  it("maps a unique violation to the same 409 error", async () => {
    const registry = new SqlOrganizationNameRegistry(async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "organization_names_pkey"'), { code: "23505" });
    });

    await expect(registry.claim({ kind: "tenant", id: "t1" }, "Delta Freight")).rejects.toBeInstanceOf(OrganizationNameTakenError);
  });

  it("passes other database errors through", async () => {
    const registry = new SqlOrganizationNameRegistry(async () => {
      throw new Error("connection reset");
    });

    await expect(registry.claim({ kind: "tenant", id: "t1" }, "Delta Freight")).rejects.toThrow("connection reset");
  });

  it("stores the normalised key and claims nothing for a blank name", async () => {
    const db = fakeDatabase();
    const registry = new SqlOrganizationNameRegistry(db.execute);

    await registry.claim({ kind: "application", id: "a1" }, "  Ácme & Sons, Limited ");
    await registry.claim({ kind: "application", id: "a2" }, "   ");

    expect([...db.rows.keys()]).toEqual(["acme and sons"]);
  });
});
