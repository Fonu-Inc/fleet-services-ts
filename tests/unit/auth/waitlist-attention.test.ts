import { describe, expect, it } from "vitest";
import { waitlistAttention, type Booking } from "@auth/installation/domain/assign-installer";
import type { StoredInstaller } from "@auth/installation/domain/installer.repository";

const NOW = new Date("2026-12-10T09:00:00Z");
const booking: Booking = { state: "Lagos", scheduledDate: new Date("2026-12-16T00:00:00Z"), timeSlot: "morning" };

function installer(id: string, state: string, overrides: Partial<StoredInstaller> = {}): StoredInstaller {
  return {
    id,
    userId: `user-${id}`,
    partnerId: null,
    code: "INS-0001",
    firstName: id,
    lastName: "Installer",
    fullName: `${id} Installer`,
    email: `${id}@fleetpro.ng`,
    phoneNumber: "+2348024117765",
    team: "",
    state,
    city: null,
    serviceAreas: [state],
    capabilities: ["device_installation"],
    photoKey: null,
    notificationPreferences: null,
    displayPreferences: null,
    availability: "available", availabilityChangedAt: null,
    status: "active",
    maxActiveJobs: 3,
    lastActivityAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("waitlist attention", () => {
  it("flags an order whose routed partner has no installer who can sign in", () => {
    expect(waitlistAttention([], booking, new Map())).toBe("no_ready_installer");
    expect(waitlistAttention([installer("a", "Lagos", { userId: null })], booking, new Map())).toBe("no_ready_installer");
  });

  it("flags an order nobody in the pool covers", () => {
    expect(waitlistAttention([installer("a", "Kano")], booking, new Map())).toBe("no_installer_in_area");
  });

  it("flags an order whose area installers are full or declined it", () => {
    const a = installer("a", "Lagos");
    const b = installer("b", "Lagos");
    expect(waitlistAttention([a, b], booking, new Map([["a", 3]]), new Set(["b"]), 3)).toBe("no_free_installer");
  });

  it("leaves an order someone can take", () => {
    expect(waitlistAttention([installer("a", "Lagos")], booking, new Map([["a", 2]]), new Set(), 3)).toBeNull();
  });
});
