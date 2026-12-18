import { describe, expect, it, vi } from "vitest";
import {
  DrivingReportScheduleService,
  dueDays,
  frequencyOf,
  periodsDueOn,
  reportId,
} from "../../../apps/fleet/src/driving-report-schedule.service";
import type { WeeklyDrivingFigures } from "../../../apps/fleet/src/weekly-driving-report.domain";

describe("driving report schedule", () => {
  it("sends weekly on Sundays only and monthly on the month's last day", () => {
    expect(periodsDueOn("2026-12-17")).toEqual(["day"]);
    expect(periodsDueOn("2026-12-20")).toEqual(["day", "week"]);
    expect(periodsDueOn("2026-12-31")).toEqual(["day", "month"]);
    expect(periodsDueOn("2027-02-28")).toEqual(["day", "week", "month"]);
  });

  it("is due from 20:00 Lagos, and yesterday's evening stays due in case it was missed", () => {
    expect(dueDays(new Date("2026-12-17T18:59:00Z"), "Africa/Lagos")).toEqual(["2026-12-16"]);
    expect(dueDays(new Date("2026-12-17T19:00:00Z"), "Africa/Lagos")).toEqual(["2026-12-16", "2026-12-17"]);
  });

  it("defaults to weekly", () => {
    expect(frequencyOf({})).toBe("weekly");
    expect(frequencyOf({ drivingInsightsFrequency: "nonsense" })).toBe("weekly");
    expect(frequencyOf({ drivingInsightsFrequency: "off" })).toBe("off");
    expect(frequencyOf({ drivingInsightsFrequency: "monthly" })).toBe("monthly");
  });
});

describe("driving report delivery", () => {
  const figures: WeeklyDrivingFigures = {
    from: "2026-12-14", to: "2026-12-21", previousFrom: "2026-12-07", previousTo: "2026-12-14", period: "week",
    drivingKnown: true, distanceKm: 300, trips: 10, previousDrove: true, score: 90, previousScore: 88, scoreChange: 2,
    habits: { braking: 90, acceleration: 90, cornering: 90, speeding: 90, overall: 90 },
    harshBraking: 1, previousHarshBraking: 1, overspeeding: 0, previousOverspeeding: 0,
  };

  function harness(recipients: unknown[], f: WeeklyDrivingFigures = figures) {
    const execute = vi.fn().mockResolvedValue([]);
    const publish = vi.fn().mockResolvedValue(undefined);
    const report = { figures: vi.fn().mockResolvedValue(f), send: vi.fn().mockResolvedValue(undefined) };
    const service = new DrivingReportScheduleService(
      { persistence: { backend: "in-memory" } } as never,
      { publish } as never,
      { recipients: vi.fn().mockResolvedValue(recipients) },
      report as never,
    );
    (service as unknown as { connection: () => Promise<unknown> }).connection = async () => ({ execute });
    return { service, execute, publish, report };
  }

  it("emails, stores and pushes only to people who chose that frequency", async () => {
    const { service, publish, report, execute } = harness([
      { id: "w", email: "w@a.test", role: "OWNER_OPERATOR", drivingInsightsFrequency: "weekly" },
      { id: "d", email: "d@a.test", role: "OWNER_OPERATOR", drivingInsightsFrequency: "daily" },
      { id: "o", email: "o@a.test", role: "OWNER_OPERATOR", drivingInsightsFrequency: "off" },
      { id: "legacy", email: "l@a.test", role: "ENTERPRISE_ADMIN" },
    ]);

    expect(await service.deliver("t1", "week", new Date("2026-12-20T19:00:00Z"))).toBe(2);

    expect(report.send.mock.calls.map((c) => c[0])).toEqual(["w@a.test", "l@a.test"]);
    expect(report.send.mock.calls[0][2]).toBe(`driving-report:${reportId("w", "week", "2026-12-14")}`);
    expect(execute.mock.calls.filter((c) => String(c[0]).includes("insert into fleet_driving_reports"))).toHaveLength(2);
    expect(publish).toHaveBeenCalledWith("tm.t1.driving.insights.ready", expect.objectContaining({
      id: reportId("w", "week", "2026-12-14"),
      type: "driving.insights.ready",
      data: expect.objectContaining({ user_id: "w", period: "week", title: "Weekly driving report, 14 Dec – 20 Dec 2026" }),
    }), { requireAck: true });
  });

  it("skips a period with no driving in it or the one before", async () => {
    const { service, report } = harness([{ id: "w", email: "w@a.test" }], { ...figures, trips: 0, previousDrove: false });
    expect(await service.deliver("t1", "week", new Date("2026-12-20T19:00:00Z"))).toBe(0);
    expect(report.send).not.toHaveBeenCalled();
  });

  it("retries rather than sending when driving could not be read", async () => {
    const { service } = harness([{ id: "w", email: "w@a.test" }], { ...figures, drivingKnown: false });
    await expect(service.deliver("t1", "week", new Date("2026-12-20T19:00:00Z"))).rejects.toThrow("driving could not be read");
  });
});
