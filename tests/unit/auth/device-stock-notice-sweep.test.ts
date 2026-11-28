import { describe, expect, it, vi } from "vitest";
import { DeviceAllocationSweepService } from "@auth/onboarding/infrastructure/sweeps/device-allocation-sweep.service";

function fixture(stock: number) {
  const rows = [
    { applicationId: "old", tenantId: "tenant-old", owed: 2, notifiedQuantity: 0 },
    { applicationId: "new", tenantId: "tenant-new", owed: 3, notifiedQuantity: 0 },
  ];
  const send = vi.fn(async (_message: { to: string; variables: Record<string, string> }) => undefined);
  const mark = vi.fn(async (id: string, quantity: number) => {
    rows.find((row) => row.applicationId === id)!.notifiedQuantity = quantity;
  });
  const ledger = { listOwed: async () => rows, markStockNotified: mark };
  const sweep = new DeviceAllocationSweepService(
    { persistence: { backend: "in-memory" } } as never,
    {
      findById: async (id: string) => ({
        id, tenantId: `tenant-${id}`, status: "approved", reference: `APP-${id}`,
        billingEmail: `billing-${id}@example.test`, billingEmailVerifiedAt: null,
        businessEmail: `${id}@example.test`,
      }),
    } as never,
    ledger as never,
    { availability: async () => ({ tracked: true, availableQuantity: stock }) } as never,
    { send } as never,
  );
  return { sweep, send, mark };
}

describe("restock notices", () => {
  it("emails the oldest eligible applicants once and does not allocate or bill", async () => {
    const { sweep, send, mark } = fixture(3);
    expect(await sweep.run()).toEqual({ attempted: 2, notified: 2 });
    expect(send.mock.calls.map(([message]) => [message.to, message.variables.quantity])).toEqual([
      ["old@example.test", "2"], ["new@example.test", "1"],
    ]);
    expect(mark.mock.calls).toEqual([["old", 2], ["new", 1]]);
    expect(await sweep.run()).toEqual({ attempted: 0, notified: 0 });
  });

  it("does not send at zero stock", async () => {
    const { sweep, send } = fixture(0);
    expect(await sweep.run()).toEqual({ attempted: 0, notified: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("retries a rejected email without marking the queue entry as notified", async () => {
    const { sweep, send, mark } = fixture(1);
    send.mockRejectedValueOnce(new Error("temporary SMTP failure"));
    expect(await sweep.run()).toEqual({ attempted: 1, notified: 0 });
    expect(mark).not.toHaveBeenCalled();
    expect(await sweep.run()).toEqual({ attempted: 1, notified: 1 });
  });
});
