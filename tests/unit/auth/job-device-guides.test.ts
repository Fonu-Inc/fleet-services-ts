import { describe, expect, it, vi } from "vitest";
import { SqlJobDeviceGuides, splitGuide } from "../../../apps/auth/src/contexts/installation/infrastructure/device-guides/sql-job-device-guides";

const execute = vi.fn(async (_sql: string, _params: unknown[]) => [] as unknown[]);

vi.mock("../../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm", () => ({
  getAuthOrm: async () => ({ em: { getConnection: () => ({ execute }) } }),
}));

const storage = { createPresignedDownloadUrl: vi.fn(async ({ key }: { key: string }) => `https://signed/${key}`) };
const guides = (backend = "mikro-orm") => new SqlJobDeviceGuides({ db: {}, persistence: { backend } } as never, storage as never);

const partnerRow = {
  manufacturer: "CNCOTE", model: "TK003", brand: "Cncote", device_type: "obd", features: ["sos", "immobiliser"],
  photo_keys: ["p/1.png"], wiring_notes: "Red to 12V\n\n--- Installation guide ---\nMount under the dash",
  commands: [{ name: "Heartbeat", command: "HBT#" }], setup_sequence: ["Send command: Heartbeat", "Wait 20 seconds"],
};

describe("job device guides", () => {
  it("splits the install guide out of wiring notes", () => {
    expect(splitGuide("Red to 12V\n\n--- Installation guide ---\nMount it")).toEqual({ wiringNotes: "Red to 12V", installGuide: "Mount it" });
    expect(splitGuide(null)).toEqual({ wiringNotes: null, installGuide: null });
  });

  it("uses the routed partner's approved model, photos signed", async () => {
    execute.mockResolvedValueOnce([partnerRow]).mockResolvedValueOnce([]);
    const [guide] = await guides().forModels("partner-1", [{ manufacturer: "cncote", model: "tk003" }]);

    expect(execute.mock.calls[0][1]).toEqual(["partner-1", "cncote|tk003", "cncote|tk003"]);
    expect(guide).toEqual({
      manufacturer: "cncote", model: "tk003", source: "partner", brand: "Cncote", deviceType: "obd", features: ["sos", "immobiliser"],
      photoUrls: ["https://signed/p/1.png"], wiringNotes: "Red to 12V", installGuide: "Mount under the dash",
      commands: [{ name: "Heartbeat", command: "HBT#", description: null }], setupSequence: ["Send command: Heartbeat", "Wait 20 seconds"],
    });
  });

  it("falls back to the platform catalogue", async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce([{ manufacturer: "Teltonika", model: "FMC130", device_type: "obd", supported_features: ["gps"],
      diagram_urls: [], wiring_notes: "Brown to ground", configuration_instructions: "Set APN", sms_commands: ["getinfo"] }]);
    const [guide] = await guides().forModels(null, [{ manufacturer: "Teltonika", model: "FMC130" }]);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(guide).toMatchObject({ source: "catalog", installGuide: "Set APN", commands: [{ name: "getinfo", command: "getinfo", description: null }] });
  });

  it("asks nothing in memory", async () => {
    execute.mockClear();
    expect(await guides("in-memory").forModels("p", [{ manufacturer: "A", model: "B" }])).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});
