import { describe, expect, it, vi } from "vitest";
import { InstallationVerificationSweep } from "../../../apps/auth/src/contexts/installation/infrastructure/scheduling/installation-verification.sweep";

describe("automatic installation recovery", () => {
  it("works without any installer request and keeps device lookups tenant-scoped", async () => {
    const beginVerification = vi.fn(async () => []);
    const sweep = new InstallationVerificationSweep({} as never, { beginVerification, handOver: vi.fn(), advanceSetupRequest: vi.fn() });
    const readPage = vi.fn(async () => [
      { tenant_id: "a", device_id: "device-a", assignment_id: "1" },
      { tenant_id: "a", device_id: "device-a", assignment_id: "2" },
      { tenant_id: "b", device_id: "device-b", assignment_id: "3" },
    ]);

    await sweep.reconcile(readPage);

    expect(beginVerification.mock.calls).toEqual([
      ["a", ["device-a"], true],
      ["b", ["device-b"], true],
    ]);
  });
});
