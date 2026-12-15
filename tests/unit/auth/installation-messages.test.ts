import { describe, expect, it } from "vitest";
import { formatAddress } from "@auth/installation/domain/installation-address";
import { jobAssignedSms } from "@auth/installation/domain/installer-notification";
import { enRouteMessages } from "@auth/installation/application/use-cases/installer-job-actions.use-cases";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("formatAddress", () => {
  it("names each part once, even when the street line already holds the area", () => {
    expect(formatAddress("Obafemi Awolowo Way, Ikeja", "Ikeja", "Lagos")).toBe("Obafemi Awolowo Way, Ikeja, Lagos");
    expect(formatAddress("14 Kudirat Abiola Way", "ikeja", null, " ")).toBe("14 Kudirat Abiola Way, ikeja");
  });
});

describe("installer and customer SMS", () => {
  it("gives the new job's day, slot and place", () => {
    expect(jobAssignedSms({ jobNumber: "FL-1012", scheduledDate: day("2026-12-16"), timeSlot: "morning", address: "Obafemi Awolowo Way, Ikeja, Lagos" }))
      .toBe("FleetPro: New job FL-1012, Wed 16 Dec, morning (8am–12pm), Obafemi Awolowo Way, Ikeja, Lagos. Open the installer app for details.");
  });

  it("keeps a long address inside one SMS", () => {
    const sms = jobAssignedSms({ jobNumber: "FL-1012", scheduledDate: day("2026-12-16"), timeSlot: "afternoon", address: "x".repeat(300) });
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(sms).toContain("afternoon (12pm–5pm)");
  });

  it("tells the customer who is on the way, where, and how to reach them", () => {
    const order = { orderNumber: "FL-1012", addressLine: "Obafemi Awolowo Way, Ikeja", city: "Ikeja", state: "Lagos", siteContactPhone: "+2347000000000" };
    const installer = { fullName: "Victor Akaaha", phoneNumber: "+2347041386799" };
    const sms = enRouteMessages(order as never, installer as never, null).find((m) => m.channel === "sms");
    expect(sms?.content).toBe("FleetPro: Your installer Victor Akaaha is on the way to Obafemi Awolowo Way, Ikeja, Lagos for job FL-1012. Installer phone: +2347041386799.");
  });
});
