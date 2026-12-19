import { describe, expect, it, vi } from "vitest";
import { InternalNotificationRecipientsController } from "../../../apps/auth/src/internal-notification-recipients.controller";

const user = (id: string, role: string, extra: Record<string, unknown> = {}) =>
  ({ id, email: `${id}@a.com`, passwordHash: "", role, tenantId: "tenant-a", ...extra }) as never;

const DEFAULTS = {
  smsAlerts: false,
  pushAlerts: true,
  incidentAlerts: true,
  jobAssignment: true,
  jobCompletion: true,
  maintenanceReminders: true,
  fuelAlerts: true,
  geofenceAlerts: true,
  emailDigest: false,
  deviceInsights: true,
  deviceOffline: true,
  vehicleMovement: true,
  deviceBattery: true,
};

function harness(users: unknown[], tenant: string | null = "tenant-a", organizationType: string | null = "owner_operator") {
  const tenantFor = vi.fn().mockResolvedValue(tenant);
  const findAllByTenant = vi.fn().mockResolvedValue(users);
  const findByTenantId = vi.fn().mockResolvedValue(organizationType ? { organizationType } : null);
  const resolve = vi.fn().mockImplementation(async (_repo: unknown, id: string) => ({ active: true, permissions: [`perm-${id}`] }));
  const controller = new InternalNotificationRecipientsController(
    { tenantFor } as never,
    { findAllByTenant } as never,
    { findByTenantId } as never,
    { resolve } as never,
  );
  return { controller, tenantFor, findAllByTenant, findByTenantId, resolve };
}

describe("notification recipients route", () => {
  it("answers the notification and fleet services only", async () => {
    const { controller, tenantFor, findAllByTenant } = harness([], null);

    await expect(controller.recipients({})).rejects.toThrow("Invalid service token");
    expect(tenantFor).toHaveBeenCalledWith({}, ["notification", "fleet"]);
    expect(findAllByTenant).not.toHaveBeenCalled();
  });

  it("reads only the tenant the caller acts for", async () => {
    const { controller, findAllByTenant, findByTenantId } = harness([user("u1", "DISPATCHER")]);

    const response = await controller.recipients({});

    expect(findAllByTenant).toHaveBeenCalledWith("tenant-a");
    expect(findByTenantId).toHaveBeenCalledWith("tenant-a");
    expect(response).toEqual({
      status: true,
      message: "success",
      data: [{ id: "u1", email: "u1@a.com", phoneNumber: null, role: "DISPATCHER", organizationType: "owner_operator", preferences: DEFAULTS, drivingInsightsFrequency: "weekly", permissions: ["perm-u1"] }],
    });
  });

  it("leaves out disabled accounts", async () => {
    const { controller } = harness([user("on", "DISPATCHER"), user("off", "DISPATCHER", { accountStatus: "disabled" })]);

    expect((await controller.recipients({})).data.map((r) => r.id)).toEqual(["on"]);
  });

  it("leaves out everyone with no access: owner operators outside their own organisation, anyone in another type", async () => {
    const people = [user("d1", "DISPATCHER"), user("o1", "OWNER_OPERATOR")];
    expect((await harness(people, "tenant-a", "enterprise").controller.recipients({})).data.map((r) => r.id)).toEqual(["d1"]);
    expect((await harness(people, "tenant-a", null).controller.recipients({})).data.map((r) => r.id)).toEqual(["d1"]);
    expect((await harness(people, "tenant-a", "fleet_provider").controller.recipients({})).data).toEqual([]);
  });

  it("narrows by role and by user id, together or alone", async () => {
    const { controller } = harness([user("d1", "DISPATCHER"), user("f1", "OWNER_OPERATOR"), user("o1", "OWNER_OPERATOR")]);

    expect((await controller.recipients({}, undefined, "DISPATCHER, OWNER_OPERATOR")).data.map((r) => r.id)).toEqual(["d1", "f1", "o1"]);
    expect((await controller.recipients({}, "f1,o1")).data.map((r) => r.id)).toEqual(["f1", "o1"]);
    expect((await controller.recipients({}, "f1,o1", "OWNER_OPERATOR")).data.map((r) => r.id)).toEqual(["f1", "o1"]);
    expect((await controller.recipients({}, "", "")).data).toHaveLength(3);
  });

  it("fills missing toggles with the defaults and reads the legacy keys", async () => {
    const { controller } = harness([
      user("u1", "DISPATCHER", { notificationPreferences: { pushAlerts: false, jobUpdates: false, emailAlerts: true } }),
    ]);

    const [recipient] = (await controller.recipients({})).data;

    expect(recipient.preferences).toEqual({
      ...DEFAULTS,
      pushAlerts: false,
      jobAssignment: false,
      jobCompletion: false,
      emailDigest: true,
    });
  });

  it("keeps the preferences map to switches and sends the driving insights frequency beside it", async () => {
    const { controller } = harness([
      user("m", "OWNER_OPERATOR", { notificationPreferences: { drivingInsightsFrequency: "monthly" } }),
      user("x", "OWNER_OPERATOR", { notificationPreferences: { drivingInsightsFrequency: "hourly" } }),
    ]);

    const [monthly, unknown] = (await controller.recipients({})).data;

    expect(monthly.preferences).toEqual(DEFAULTS);
    expect(monthly.drivingInsightsFrequency).toBe("monthly");
    expect(unknown.drivingInsightsFrequency).toBe("weekly");
  });

  it("sends what auth resolved and leaves out anyone resolved with no access", async () => {
    const { controller, resolve } = harness([user("kept", "DISPATCHER"), user("closed", "DISPATCHER")]);
    resolve.mockImplementation(async (_repo: unknown, id: string) =>
      id === "closed" ? { active: false, permissions: [] } : { active: true, permissions: ["tenant.dispatch.read"] });

    const { data } = await controller.recipients({});

    expect(data.map((r) => r.id)).toEqual(["kept"]);
    expect(data[0].permissions).toEqual(["tenant.dispatch.read"]);
  });

  it("reports an unknown organisation as null", async () => {
    const { controller, findByTenantId } = harness([user("u1", "DISPATCHER")]);
    findByTenantId.mockResolvedValue(null);

    expect((await controller.recipients({})).data[0].organizationType).toBeNull();
  });
});
