import { describe, expect, it } from "vitest";
import { renderTemplate } from "@shared/mailer";
import type { InsightDay } from "../../../apps/fleet/src/contexts/fleet/reports/application/insights-history.use-case";
import {
  countNote,
  drivingInsight,
  habitScores,
  periodWindow,
  weekRange,
  weeklyDrivingView,
  weeklyFigures,
  weekWindow,
  WEEKLY_DRIVING_REPORT_TEMPLATE,
  type WeeklyDrivingFigures,
} from "../../../apps/fleet/src/weekly-driving-report.domain";

const day = (date: string, over: Partial<InsightDay> = {}): InsightDay => ({
  date, distanceKm: 0, drivingMinutes: 0, idleMinutes: 0, trips: 0, nightTrips: 0,
  harshBraking: 0, harshAcceleration: 0, harshCornering: 0, overspeeding: 0, ...over,
});

const window = weekWindow(new Date("2026-12-17T10:00:00Z"), "Africa/Lagos");

const figures = (over: Partial<WeeklyDrivingFigures> = {}): WeeklyDrivingFigures => ({
  ...window, drivingKnown: true, distanceKm: 300, trips: 10, previousDrove: true, score: 90, previousScore: 90, scoreChange: 0,
  habits: { braking: 90, acceleration: 90, cornering: 90, speeding: 90, overall: 90 },
  harshBraking: 2, previousHarshBraking: 2, overspeeding: 1, previousOverspeeding: 1, ...over,
});

describe("weekly driving report window", () => {
  it("runs Monday to today on Lagos days, against the same days last week", () => {
    expect(window).toEqual({ from: "2026-12-14", to: "2026-12-18", previousFrom: "2026-12-07", previousTo: "2026-12-11" });
  });

  it("uses the Lagos day, not the UTC one, just before midnight UTC", () => {
    expect(weekWindow(new Date("2026-12-20T23:30:00Z"), "Africa/Lagos").from).toBe("2026-12-21");
  });

  it("covers a full week on Sunday", () => {
    expect(weekWindow(new Date("2026-12-20T12:00:00Z"), "Africa/Lagos")).toMatchObject({ to: "2026-12-21", previousTo: "2026-12-14" });
    expect(weekRange("2026-12-14", "2026-12-21")).toBe("14 Dec – 20 Dec 2026");
  });
});

describe("weekly driving figures", () => {
  it("sums every vehicle inside the window and scores like the insights page", () => {
    const f = weeklyFigures([
      [day("2026-12-08", { distanceKm: 100, trips: 4, harshBraking: 7 }), day("2026-12-14", { distanceKm: 200, trips: 5, harshBraking: 1 })],
      [day("2026-12-16", { distanceKm: 142, trips: 3, harshBraking: 2, overspeeding: 2 }), day("2026-12-12", { distanceKm: 999, harshBraking: 9 })],
    ], window, true);
    expect(f).toMatchObject({ distanceKm: 342, trips: 8, previousDrove: true, harshBraking: 3, previousHarshBraking: 7, overspeeding: 2, previousOverspeeding: 0 });
    expect(f.score).toBe(habitScores({ distanceKm: 342, trips: 8, harshBraking: 3, harshAcceleration: 0, harshCornering: 0, overspeeding: 2 })!.overall);
    expect(f.scoreChange).toBe(f.score! - f.previousScore!);
  });

  it("has no score without distance", () => {
    expect(weeklyFigures([[day("2026-12-15", { harshBraking: 1 })]], window, true)).toMatchObject({ score: null, scoreChange: null, distanceKm: 0 });
  });

  it("leaves distance and score unknown when the tracking read failed", () => {
    const f = weeklyFigures([[day("2026-12-15", { distanceKm: 50, trips: 2 })]], window, false);
    expect(f).toMatchObject({ distanceKm: null, trips: null, score: null });
    expect(weeklyDrivingView(f)).toMatchObject({ distance: "-", distanceNote: "-", score: "-", scoreNote: "-" });
  });
});

describe("weekly driving view", () => {
  it("shows the score change and the event counts against last week", () => {
    const v = weeklyDrivingView(figures({ score: 86, previousScore: 78, scoreChange: 8, distanceKm: 342, harshBraking: 3, previousHarshBraking: 7 }));
    expect(v).toMatchObject({ score: "86/100", scoreNote: "&#8593; 8 points from last week", distance: "342 km", harshBrakingNote: "Down from 7 last week" });
  });

  it("says when there was no score last week", () => {
    expect(weeklyDrivingView(figures({ previousScore: null, scoreChange: null })).scoreNote).toBe("No score last week");
  });

  it("words the event comparisons", () => {
    expect(countNote(0, 0)).toBe("None this week or last");
    expect(countNote(4, 1)).toBe("Up from 1 last week");
    expect(countNote(2, 2)).toBe("Same as last week");
    expect(countNote(3, 0, false)).toBe("No driving last week");
  });

  it("does not compare with a week that had no driving", () => {
    const v = weeklyDrivingView(figures({ previousDrove: false, previousScore: null, scoreChange: null, overspeeding: 11, previousOverspeeding: 0 }));
    expect(v).toMatchObject({ scoreNote: "No driving last week", overspeedingNote: "No driving last week" });
  });
});

describe("weekly driving insight", () => {
  it("notes a week with no driving", () => {
    expect(drivingInsight(figures({ trips: 0, distanceKm: 0, score: null }))).toMatch(/^No driving was recorded this week/);
  });

  it("says figures are missing when driving could not be read", () => {
    expect(drivingInsight(figures({ drivingKnown: false }))).toMatch(/some figures are missing/);
  });

  it("puts more overspeeding first, with a speed tip", () => {
    expect(drivingInsight(figures({ overspeeding: 4, previousOverspeeding: 1, harshBraking: 0, previousHarshBraking: 5 })))
      .toBe("Overspeeding went up from 1 to 4 this week. Keep to the posted limit, especially on highways and through towns where most speeding is recorded.");
  });

  it("speaks of this week alone when last week had no driving", () => {
    expect(drivingInsight(figures({ previousDrove: false, overspeeding: 11, previousOverspeeding: 0 })))
      .toMatch(/^You had 11 overspeeding events this week\. Keep to the posted limit/);
    expect(drivingInsight(figures({ previousDrove: false, overspeeding: 0, previousOverspeeding: 0, harshBraking: 1, previousHarshBraking: 0 })))
      .toMatch(/^You had 1 harsh braking event this week\. Leave a wider gap/);
  });

  it("warns about more harsh braking", () => {
    expect(drivingInsight(figures({ harshBraking: 5, previousHarshBraking: 2 }))).toMatch(/^Harsh braking went up from 2 to 5 this week\. Leave a wider gap/);
  });

  it("praises less harsh braking with a following-distance tip", () => {
    expect(drivingInsight(figures({ harshBraking: 3, previousHarshBraking: 7 }))).toMatch(/^Great progress this week!.*safe following distance/);
  });

  it("praises less overspeeding", () => {
    expect(drivingInsight(figures({ overspeeding: 0, previousOverspeeding: 3 }))).toMatch(/^Well done: overspeeding fell from 3 to 0/);
  });

  it("gives the weakest habit's tip when the score drops", () => {
    const f = figures({ scoreChange: -6, habits: { braking: 95, acceleration: 70, cornering: 90, speeding: 92, overall: 87 } });
    expect(drivingInsight(f)).toBe("Your score dropped 6 points this week. Build speed gradually from a standstill; smooth starts are safer and use less fuel.");
  });

  it("calls out a clean week", () => {
    const clean = figures({ harshBraking: 0, previousHarshBraking: 0, overspeeding: 0, previousOverspeeding: 0, score: 100,
      habits: { braking: 100, acceleration: 100, cornering: 100, speeding: 100, overall: 100 } });
    expect(drivingInsight(clean)).toMatch(/^A clean week/);
  });
});

describe("weekly driving report email", () => {
  it("fills every placeholder", () => {
    const html = renderTemplate(WEEKLY_DRIVING_REPORT_TEMPLATE, { ...weeklyDrivingView(figures()), link: "https://example.test/fleet/insights" });
    expect(html).not.toMatch(/\{\{\w+\}\}/);
    expect(html).toContain("Your weekly driving report");
    expect(html).toContain("Your personalised driving insight");
    expect(html).not.toContain("TruckMoov");
  });
});

describe("daily and monthly driving reports", () => {
  it("compares today with yesterday", () => {
    expect(periodWindow("day", new Date("2026-12-17T19:00:00Z"), "Africa/Lagos"))
      .toEqual({ from: "2026-12-17", to: "2026-12-18", previousFrom: "2026-12-16", previousTo: "2026-12-17" });
  });

  it("compares the month so far with the same days last month, never running into this month", () => {
    expect(periodWindow("month", new Date("2026-12-17T19:00:00Z"), "Africa/Lagos"))
      .toEqual({ from: "2026-12-01", to: "2026-12-18", previousFrom: "2026-11-01", previousTo: "2026-11-18" });
    expect(periodWindow("month", new Date("2027-03-31T19:00:00Z"), "Africa/Lagos"))
      .toEqual({ from: "2027-03-01", to: "2027-04-01", previousFrom: "2027-02-01", previousTo: "2027-03-01" });
  });

  it("words a monthly report for the month", () => {
    const f = figures({ period: "month", harshBraking: 5, previousHarshBraking: 2 });
    const v = weeklyDrivingView(f);
    expect(v).toMatchObject({ adjective: "monthly", distanceNote: "This month", harshBrakingNote: "Up from 2 last month" });
    expect(drivingInsight(f)).toMatch(/^Harsh braking went up from 2 to 5 this month\./);
    const html = renderTemplate(WEEKLY_DRIVING_REPORT_TEMPLATE, { ...v, link: "https://example.test" });
    expect(html).toContain("Your monthly driving report");
    expect(html).not.toMatch(/\{\{\w+\}\}/);
  });

  it("words a daily report for today", () => {
    expect(countNote(0, 0, true, "day")).toBe("None today or yesterday");
    expect(weeklyDrivingView(figures({ period: "day", previousScore: null, scoreChange: null })).scoreNote).toBe("No score yesterday");
  });
});
