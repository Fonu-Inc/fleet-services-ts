import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { FleetSyncRetries } from "@auth/fleet-sync/infrastructure/fleet-sync-retries";

const config = { persistence: { backend: "in-memory" } } as never;

function retries(failWith?: Error) {
  const send = vi.fn(async () => { if (failWith) throw failWith; });
  const sync = new FleetSyncRetries(
    config,
    { releaseUnits: send } as never,
    { confirmPayment: send } as never,
    { advanceSetupRequest: send } as never,
  );
  return { sync, send };
}

describe("after-commit calls to fleet", () => {
  it("sends each kind of call to its port", async () => {
    const { sync, send } = retries();
    await sync.run({ kind: "release-units", deviceIds: ["d1"] });
    await sync.run({ kind: "confirm-payment", requestId: "r1", tenantId: "t1", note: "paid" });
    await sync.run({ kind: "setup-request-step", requestId: "r1", tenantId: "t1", step: "completed", note: "done" });
    expect(send.mock.calls).toEqual([
      [["d1"]],
      [{ id: "r1", tenantId: "t1" }, "paid"],
      ["t1", "r1", "completed", "done"],
    ]);
  });

  it("skips an empty release", async () => {
    const { sync, send } = retries();
    await sync.run({ kind: "release-units", deviceIds: [] });
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws, whether fleet refuses or is down", async () => {
    await expect(retries(new ConflictException("moved on")).sync.run({ kind: "confirm-payment", requestId: "r1", tenantId: "t1", note: "x" })).resolves.toBeUndefined();
    await expect(retries(new ServiceUnavailableException("down")).sync.run({ kind: "release-units", deviceIds: ["d1"] })).resolves.toBeUndefined();
  });
});
