import { describe, expect, it } from "vitest";
import { gpsFixOf, refusalReason } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/traccar/traccar-command.gateway";

describe("refusalReason", () => {
  it("says when the Traccar account may not send commands", () => {
    expect(refusalReason(400, "Operation restricted")).toBe(
      "The tracking server doesn't allow this account to send commands (400: Operation restricted)",
    );
  });

  it("says when the device has no live connection", () => {
    expect(refusalReason(400, "java.lang.RuntimeException: Failed to send command\n\tat org.traccar")).toBe(
      "The device isn't connected to the tracking server right now (400: java.lang.RuntimeException: Failed to send command)",
    );
  });

  it("keeps the first line of any other refusal", () => {
    expect(refusalReason(400, "Unsupported command\nstack")).toBe("The tracking server refused the command (400: Unsupported command)");
    expect(refusalReason(500, undefined)).toBe("The tracking server refused the command (500)");
    expect(refusalReason(400, { message: "bad" })).toBe('The tracking server refused the command (400: {"message":"bad"})');
  });
});

describe("gpsFixOf", () => {
  it("does not call a parked tracker without a fix a GPS fault", () => {
    expect(gpsFixOf(true, {})).toBe(true);
    expect(gpsFixOf(false, { ignition: false, motion: false })).toBeNull();
    expect(gpsFixOf(false, { ignition: true })).toBe(false);
    expect(gpsFixOf(false, { motion: true })).toBe(false);
  });
});
