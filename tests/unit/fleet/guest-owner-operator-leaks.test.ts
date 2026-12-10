import { describe, expect, it } from "vitest";
import { NotFoundException } from "@nestjs/common";
import {
  NotForGuestOwnerOperatorsGuard,
  isGuestOwnerOperatorUser,
} from "../../../apps/fleet/src/not-for-guest-owner-operators.guard";
import { InMemoryAuditLogRepository } from "../../../apps/fleet/src/in-memory-audit-log.repository";
import { InMemoryViolationsRepository } from "../../../apps/fleet/src/violations.repository";
import type { Violation } from "../../../apps/fleet/src/violations.domain";

const context = (user: Record<string, unknown>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user, method: "GET", originalUrl: "/device-installation" }) }) }) as never;

describe("guest owner operators", () => {
  it("are owner operators outside their own organisation, never a service", () => {
    expect(isGuestOwnerOperatorUser({ role: "OWNER_OPERATOR", organizationType: "enterprise" })).toBe(true);
    expect(isGuestOwnerOperatorUser({ role: "OWNER_OPERATOR", organizationType: null })).toBe(true);
    expect(isGuestOwnerOperatorUser({ role: "OWNER_OPERATOR", organizationType: "owner_operator" })).toBe(false);
    expect(isGuestOwnerOperatorUser({ role: "OWNER_OPERATOR", organizationType: "enterprise", service: "auth" })).toBe(false);
    expect(isGuestOwnerOperatorUser({ role: "ENTERPRISE_ADMIN", organizationType: "enterprise" })).toBe(false);
  });

  it("cannot reach installer-only routes", () => {
    const guard = new NotForGuestOwnerOperatorsGuard();
    expect(() => guard.canActivate(context({ role: "OWNER_OPERATOR", organizationType: "enterprise" }))).toThrow(NotFoundException);
    expect(guard.canActivate(context({ role: "ENTERPRISE_ADMIN", organizationType: "enterprise" }))).toBe(true);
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
