import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import axios from "axios";
import { describe, expect, it, vi } from "vitest";
import { HttpDeviceStockAdapter } from "../../../apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/http-device-stock.adapter";

vi.mock("axios");
vi.mock("@shared/identity", async (original) => ({
  ...(await original<typeof import("@shared/identity")>()),
  createServiceCaller: () => ({ headers: (_to: string, opts: { tenantId: string }) => ({ "x-service-token": "t", "x-tenant": opts.tenantId }) }),
}));

const adapter = () => new HttpDeviceStockAdapter({ auth: { serviceUrl: "http://auth" }, fleet: { defaultTenant: "default" } } as never);

describe("fleet asks auth's device-stock context", () => {
  it("records the stock review through auth's internal endpoint", async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 201, data: { data: { requestId: "r1" } } } as never);
    await adapter().recordReview({ requestId: "r1", tenantId: "t1", modelId: "m1", mix: [{ modelId: "m1", quantity: 2 }], waitForRemainder: false });
    expect(axios.post).toHaveBeenCalledWith(
      "http://auth/auth/internal/device-stock/reviews",
      { requestId: "r1", modelId: "m1", mix: [{ modelId: "m1", quantity: 2 }], waitForRemainder: false },
      expect.objectContaining({ headers: { "x-service-token": "t", "x-tenant": "t1" } }),
    );
  });

  it("reads whether stock offers manage the request, and fails closed when auth is down", async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: { data: { managed: true } } } as never);
    expect(await adapter().isStockManaged("r1", "t1")).toBe(true);
    expect(vi.mocked(axios.get).mock.calls[0]![0]).toBe("http://auth/auth/internal/device-stock/requests/r1/managed");

    vi.mocked(axios.get).mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(adapter().isStockManaged("r1", "t1")).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("asks auth to review stock, passing auth's own refusal through as a bad request", async () => {
    const input = { modelId: "m1", quantity: 2, useCase: "haulage", selections: [] };
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 201, data: { data: { lines: [], mix: [], fingerprint: "f", deviceCount: 0 } } } as never);
    expect((await adapter().reviewStock(input)).fingerprint).toBe("f");
    expect(vi.mocked(axios.post).mock.calls.at(-1)![0]).toBe("http://auth/auth/internal/device-stock/reviews/preview");

    vi.mocked(axios.post).mockResolvedValueOnce({ status: 400, data: { message: "Choose a supported device model." } } as never);
    await expect(adapter().reviewStock(input)).rejects.toBeInstanceOf(BadRequestException);
  });
});
