import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpTraccarDeviceProvisioner } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/traccar/http-traccar-device.provisioner";

const imei = "359779090012345";
const provisioner = new HttpTraccarDeviceProvisioner({
  traccar: { baseUrl: "http://traccar.test", serviceEmail: "fleet@example.test", servicePassword: "test" },
} as never);

afterEach(() => vi.restoreAllMocks());

describe("Traccar device provisioning", () => {
  it("reuses the exact IMEI already in Traccar when a registration overlaps", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ status: 400 });
    const lookup = vi.spyOn(axios, "get").mockResolvedValue({
      status: 200, data: [{ id: 99, uniqueId: "other-imei" }, { id: 123, uniqueId: imei }],
    });

    await expect(provisioner.register({ imei, name: "Tracker" })).resolves.toEqual({ traccarDeviceId: "123" });
    expect(lookup).toHaveBeenCalledWith("http://traccar.test/api/devices", expect.objectContaining({ params: { uniqueId: imei } }));
  });

  it("does not link an unrelated Traccar device when the registration failed", async () => {
    vi.spyOn(axios, "post").mockResolvedValue({ status: 503 });
    vi.spyOn(axios, "get").mockResolvedValue({ status: 200, data: [{ id: 99, uniqueId: "other-imei" }] });

    await expect(provisioner.register({ imei, name: "Tracker" })).rejects.toThrow("registration failed (status 503)");
  });
});
