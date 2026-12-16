import { describe, expect, it, vi } from "vitest";
import { SqlJobDeviceGuides, splitGuide } from "../../../apps/auth/src/contexts/installation/infrastructure/device-guides/sql-job-device-guides";

const execute = vi.fn(async (_sql: string, _params: unknown[]) => [] as unknown[]);

vi.mock("../../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm", () => ({
  getAuthOrm: async () => ({ em: { getConnection: () => ({ execute }) } }),
}));

const storage = { createPresignedDownloadUrl: vi.fn(async ({ key }: { key: string }) => `https://signed/${key}`) };
const SETUP = {
  apn: "web.gprs.mtnnigeria.net",
  ranges: {
    interval_moving: { recommended: 30, min: 10, max: 60, unit: "seconds" },
    interval_parked: { recommended: 300, min: 60, max: 3600, unit: "seconds" },
    heartbeat_minutes: { recommended: 3, min: 1, max: 10, unit: "minutes" },
  },
};
const guides = (backend = "mikro-orm") => new SqlJobDeviceGuides({ db: {}, persistence: { backend }, trackerSetup: SETUP } as never, storage as never, { decrypt: (v: string) => `plain:${v}` } as never);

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
      commands: [{ name: "Heartbeat", command: "HBT#", purpose: "heartbeat", description: null }], setupSequence: ["Send command: Heartbeat", "Wait 20 seconds"],
      serverPort: null, smsPasswordSet: false,
      setupValues: { intervalMovingSeconds: 30, intervalParkedSeconds: 300, heartbeatMinutes: 3, apn: "web.gprs.mtnnigeria.net" },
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

  it("takes the port from the catalogue model the partner's model points at", async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce([{ ...partnerRow, catalog_default_port: 5023, sms_password_enc: "enc" }]).mockResolvedValueOnce([]);
    const [guide] = await guides().forModels("partner-1", [{ manufacturer: "CNCOTE", model: "TK003" }]);

    expect(guide).toMatchObject({ serverPort: 5023, smsPasswordSet: true });
  });

  it("decrypts the partner's SMS password", async () => {
    execute.mockClear();
    execute.mockResolvedValueOnce([{ sms_password_enc: "enc" }]);
    expect(await guides().smsPassword("partner-1", { manufacturer: "CNCOTE", model: "TK003" })).toBe("plain:enc");
    expect(await guides().smsPassword(null, { manufacturer: "CNCOTE", model: "TK003" })).toBeNull();
  });

  it("asks nothing in memory", async () => {
    execute.mockClear();
    expect(await guides("in-memory").forModels("p", [{ manufacturer: "A", model: "B" }])).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
});
