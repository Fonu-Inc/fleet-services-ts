import { describe, expect, it } from "vitest";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { PREDEFINED_ROLES, REQUIREMENT_KEY, neededPermissions, requirementMet, type Requirement } from "@shared/access";
import { Role, ROLES_KEY } from "@shared/rbac";
import { FleetPermissions } from "../../../apps/fleet/src/access-refusals";
import { AnalyticsController } from "../../../apps/fleet/src/analytics.controller";
import { DispatchController } from "../../../apps/fleet/src/dispatch.controller";
import { DriverGroupsController } from "../../../apps/fleet/src/driver-groups.controller";
import { DriverLicenceRemindersController } from "../../../apps/fleet/src/driver-licence-reminders.controller";
import { DriversController } from "../../../apps/fleet/src/drivers.controller";
import { DriverMessagingController } from "../../../apps/fleet/src/driver-messaging.controller";
import { DriverBehaviorController } from "../../../apps/fleet/src/driver-behavior.controller";
import { DriverProfileController } from "../../../apps/fleet/src/driver-profile.controller";
import { WaybillsController } from "../../../apps/fleet/src/waybills.controller";
import { ViolationRulesController, ViolationsController } from "../../../apps/fleet/src/violations.controller";
import { InMemoryAuditLogRepository } from "../../../apps/fleet/src/in-memory-audit-log.repository";
import { InMemoryViolationsRepository } from "../../../apps/fleet/src/violations.repository";
import type { Violation } from "../../../apps/fleet/src/violations.domain";
import { DeviceInventorySummaryUseCase } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/device-inventory-summary.use-case";

const request = (user: Record<string, unknown>) => ({ headers: {}, method: "GET", user }) as never;

describe("owner operators outside their own organisation", () => {
  const permissions = new FleetPermissions();

  it("are refused everything, an unknown organisation included, but never a service", async () => {
    for (const organizationType of ["enterprise", "fleet_provider", "aggregator", null, undefined]) {
      expect(await permissions.refusedOutright(request({ role: "OWNER_OPERATOR", organizationType }))).toBe(true);
      expect(await permissions.permissionsOf(request({ role: "OWNER_OPERATOR", organizationType }))).toEqual([]);
    }
    expect(await permissions.refusedOutright(request({ role: "OWNER_OPERATOR", organizationType: "owner_operator" }))).toBe(false);
    expect(await permissions.refusedOutright(request({ role: "OWNER_OPERATOR", organizationType: "enterprise", service: "auth" }))).toBe(false);
  });

  it("leave everyone in an organisation of another type with nothing too", async () => {
    expect(await permissions.refusedOutright(request({ role: "ENTERPRISE_ADMIN", organizationType: "fleet_provider" }))).toBe(true);
    expect(await permissions.refusedOutright(request({ role: "DISPATCHER", organizationType: "aggregator" }))).toBe(true);
    expect(await permissions.refusedOutright(request({ role: "ENTERPRISE_ADMIN", organizationType: "enterprise" }))).toBe(false);
  });
});

describe("owner operators have no drivers and no jobs", () => {
  const routes = (controller: { prototype: object }) =>
    Object.getOwnPropertyNames(controller.prototype)
      .map((name) => (controller.prototype as Record<string, unknown>)[name])
      .filter((handler) => typeof handler === "function" && Reflect.getMetadata(METHOD_METADATA, handler) !== undefined) as object[];
  const owner = PREDEFINED_ROLES[Role.OWNER_OPERATOR].permissions;

  it.each([
    DriversController,
    DriverMessagingController,
    DriverBehaviorController,
    DriverProfileController,
    DriverGroupsController,
    DriverLicenceRemindersController,
    DispatchController,
    WaybillsController,
  ])(
    "%o is refused to an owner operator by role and by permission",
    (controller) => {
      for (const handler of routes(controller)) {
        expect(Reflect.getMetadata(ROLES_KEY, handler) ?? []).not.toContain(Role.OWNER_OPERATOR);
        const requirement = (Reflect.getMetadata(REQUIREMENT_KEY, handler) ?? Reflect.getMetadata(REQUIREMENT_KEY, controller)) as Requirement;
        const verb = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        expect(neededPermissions(requirement, verb).every((p) => owner.includes(p))).toBe(false);
      }
    },
  );

  it("keeps the job pipeline and driver scores out of an owner operator's analytics", () => {
    for (const name of ["getJobPipeline", "getDriverScores"]) {
      const handler = (AnalyticsController.prototype as unknown as Record<string, object>)[name]!;
      const requirement = Reflect.getMetadata(REQUIREMENT_KEY, handler) as Requirement;
      expect(neededPermissions(requirement, "GET").every((p) => owner.includes(p))).toBe(false);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).not.toContain(Role.OWNER_OPERATOR);
    }
  });
});

describe("owner operators keep their vehicle violations", () => {
  const owner = PREDEFINED_ROLES[Role.OWNER_OPERATOR].permissions;

  it.each([ViolationsController, ViolationRulesController])("%o is open to an owner operator by role and by permission", (controller) => {
    const requirement = Reflect.getMetadata(REQUIREMENT_KEY, controller) as Requirement;
    expect(requirementMet(requirement, "GET", owner)).toBe(true);
    expect(requirementMet(requirement, "PATCH", owner)).toBe(true);
    expect(requirementMet(requirement, "GET", ["tenant.billing.read"] as never)).toBe(false);
    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      const handler = (controller.prototype as unknown as Record<string, object>)[name]!;
      if (typeof handler !== "function" || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toContain(Role.OWNER_OPERATOR);
    }
  });
});

describe("owner-operator scoping kept as defence in depth", () => {
  it("see a count of their own devices, not the tenant's plan", async () => {
    const quota = { findDeviceLimit: async () => 50 };
    const devices = {
      findAll: async (f: { vehicleIdIn?: readonly string[] }) =>
        [{ vehicleId: "mine" }, { vehicleId: "theirs" }]
          .filter((d) => !f.vehicleIdIn || f.vehicleIdIn.includes(d.vehicleId))
          .map((d) => ({ ...d, lifecycleStatus: "active", provisionStatus: "provisioned", lastSeen: null })),
    };
    const config = { fleet: { deviceOnlineThresholdSeconds: 300 } };
    const summary = new DeviceInventorySummaryUseCase(devices as never, quota as never, config as never);

    expect((await summary.execute("t1", ["mine"])).allowance).toMatchObject({ limit: null, used: 1, unlimited: true });
    expect((await summary.execute("t1")).allowance).toMatchObject({ limit: 50, used: 2 });
  });

  it("read only their own audit entries", async () => {
    const repo = new InMemoryAuditLogRepository();
    const entry = (id: string, actorId: string) => ({
      id, tenantId: "t1", entityType: "vehicle" as const, entityId: "v1", action: "vehicle.updated", actorId, metadata: {}, occurredAt: new Date().toISOString(),
    });
    await repo.append(entry("e1", "me"));
    await repo.append(entry("e2", "someone-else"));

    expect((await repo.query("t1", { actorId: "me" })).map((e) => e.id)).toEqual(["e1"]);
    expect(await repo.query("t1", {})).toHaveLength(2);
  });

  it("count only violations on their own vehicles or drivers", async () => {
    const repo = new InMemoryViolationsRepository();
    const violation = (id: string, vehicleId: string | null, driverId: string | null) =>
      ({ id, tenantId: "t1", ruleId: "r1", vehicleId, driverId, occurredAt: new Date(), dedupeKey: id }) as unknown as Violation & { dedupeKey: string };
    repo.violations.push(violation("1", "v-mine", null), violation("2", null, "d-mine"), violation("3", "v-other", "d-other"));

    expect((await repo.countViolationsByRule("t1", new Date(0), { vehicleIds: ["v-mine"], driverIds: ["d-mine"] })).get("r1")).toBe(2);
    expect((await repo.countViolationsByRule("t1", new Date(0))).get("r1")).toBe(3);
  });
});
