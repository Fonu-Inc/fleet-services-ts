import { emailButton, emailLayout, emailNotice } from "@shared/mailer";
import type { InsightDay } from "./contexts/fleet/reports/application/insights-history.use-case";
import { localClock, shiftDay } from "./device-insights.domain";

export type Habit = "braking" | "acceleration" | "cornering" | "speeding";
export type HabitScores = Record<Habit, number> & { overall: number };

type Totals = {
  distanceKm: number;
  trips: number;
  harshBraking: number;
  harshAcceleration: number;
  harshCornering: number;
  overspeeding: number;
};

export type WeekWindow = { from: string; to: string; previousFrom: string; previousTo: string };

export type ReportPeriod = "day" | "week" | "month";

type PeriodWords = { current: string; previous: string; previousShort: string; noun: string; adjective: string; coverage: string };

const WORDS: Record<ReportPeriod, PeriodWords> = {
  day: { current: "today", previous: "yesterday", previousShort: "yesterday", noun: "day", adjective: "daily", coverage: "Figures cover today Lagos time, against yesterday." },
  week: { current: "this week", previous: "last week", previousShort: "last", noun: "week", adjective: "weekly", coverage: "Figures cover Monday to today Lagos time, against the same days last week." },
  month: { current: "this month", previous: "last month", previousShort: "last", noun: "month", adjective: "monthly", coverage: "Figures cover the 1st to today Lagos time, against the same days last month." },
};

export type WeeklyDrivingFigures = WeekWindow & {
  /** The span the figures cover; week when absent. */
  period?: ReportPeriod;
  /** False when the tracking read failed, so distance and score are unknown. */
  drivingKnown: boolean;
  distanceKm: number | null;
  trips: number | null;
  /** Whether any trip was recorded in last week's days, so a 0 there means careful driving, not no driving. */
  previousDrove: boolean;
  score: number | null;
  previousScore: number | null;
  scoreChange: number | null;
  habits: HabitScores | null;
  harshBraking: number;
  previousHarshBraking: number;
  overspeeding: number;
  previousOverspeeding: number;
};

const HABIT_EVENT: Record<Habit, keyof Totals> = {
  braking: "harshBraking",
  acceleration: "harshAcceleration",
  cornering: "harshCornering",
  speeding: "overspeeding",
};
const HABIT_WEIGHT: Record<Habit, number> = { braking: 8, acceleration: 6, cornering: 6, speeding: 10 };

const HABIT_TIP: Record<Habit, string> = {
  braking: "Leave a wider gap to the vehicle ahead and ease off the accelerator early so braking stays gentle.",
  acceleration: "Build speed gradually from a standstill; smooth starts are safer and use less fuel.",
  cornering: "Slow down before a bend rather than in it, and take roundabouts at a steady, lower speed.",
  speeding: "Keep to the posted limit, especially on highways and through towns where most speeding is recorded.",
};

/** This week from Monday up to and including today, against the same days of last week (the Vehicle Insights week). */
export function weekWindow(now: Date, timeZone: string): WeekWindow {
  const today = localClock(now, timeZone).day;
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const from = shiftDay(today, -((weekday + 6) % 7));
  const to = shiftDay(today, 1);
  const previousFrom = shiftDay(from, -7);
  return { from, to, previousFrom, previousTo: shiftDay(previousFrom, (Date.parse(to) - Date.parse(from)) / 864e5) };
}

/** The period up to and including today against the same days of the one before: today, Monday on, or the 1st on. */
export function periodWindow(period: ReportPeriod, now: Date, timeZone: string): WeekWindow {
  if (period === "week") return weekWindow(now, timeZone);
  const today = localClock(now, timeZone).day;
  const to = shiftDay(today, 1);
  if (period === "day") return { from: today, to, previousFrom: shiftDay(today, -1), previousTo: today };
  const from = `${today.slice(0, 8)}01`;
  const previousFrom = `${shiftDay(from, -1).slice(0, 8)}01`;
  const span = (Date.parse(to) - Date.parse(from)) / 864e5;
  const previousTo = shiftDay(previousFrom, span) < from ? shiftDay(previousFrom, span) : from;
  return { from, to, previousFrom, previousTo };
}

/** Sums every vehicle's history over the local days in [from, to). */
export function tally(histories: InsightDay[][], from: string, to: string): Totals {
  const t: Totals = { distanceKm: 0, trips: 0, harshBraking: 0, harshAcceleration: 0, harshCornering: 0, overspeeding: 0 };
  for (const history of histories) {
    for (const day of history) {
      if (day.date < from || day.date >= to) continue;
      t.distanceKm += day.distanceKm;
      t.trips += day.trips;
      t.harshBraking += day.harshBraking;
      t.harshAcceleration += day.harshAcceleration;
      t.harshCornering += day.harshCornering;
      t.overspeeding += day.overspeeding;
    }
  }
  return t;
}

/** The web Performance score: each habit loses weighted points per event per 100 km. Null without distance. */
export function habitScores(t: Totals): HabitScores | null {
  if (t.distanceKm <= 0) return null;
  const per100 = 100 / t.distanceKm;
  const score = (h: Habit) => Math.max(0, Math.min(100, Math.round(100 - t[HABIT_EVENT[h]] * per100 * HABIT_WEIGHT[h])));
  const braking = score("braking");
  const acceleration = score("acceleration");
  const cornering = score("cornering");
  const speeding = score("speeding");
  return { braking, acceleration, cornering, speeding, overall: Math.round(braking * 0.3 + acceleration * 0.2 + cornering * 0.2 + speeding * 0.3) };
}

export function weeklyFigures(histories: InsightDay[][], window: WeekWindow, drivingKnown: boolean, period: ReportPeriod = "week"): WeeklyDrivingFigures {
  const current = tally(histories, window.from, window.to);
  const previous = tally(histories, window.previousFrom, window.previousTo);
  const habits = drivingKnown ? habitScores(current) : null;
  const previousHabits = drivingKnown ? habitScores(previous) : null;
  const score = habits?.overall ?? null;
  const previousScore = previousHabits?.overall ?? null;
  return {
    ...window,
    period,
    drivingKnown,
    distanceKm: drivingKnown ? Math.round(current.distanceKm) : null,
    trips: drivingKnown ? current.trips : null,
    previousDrove: previous.trips > 0,
    score,
    previousScore,
    scoreChange: score !== null && previousScore !== null ? score - previousScore : null,
    habits,
    harshBraking: current.harshBraking,
    previousHarshBraking: previous.harshBraking,
    overspeeding: current.overspeeding,
    previousOverspeeding: previous.overspeeding,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The personalised note: the first rule that applies, most urgent first. */
export function drivingInsight(f: WeeklyDrivingFigures): string {
  const w = WORDS[f.period ?? "week"];
  if (!f.drivingKnown) {
    return `We couldn't load all of ${w.current}'s driving, so some figures are missing. Your next report will have the full picture.`;
  }
  if (!f.trips) {
    return `No driving was recorded ${w.current}. Your report will fill in once your vehicle is back on the road.`;
  }
  if (!f.previousDrove) {
    if (f.overspeeding > 0) return `You had ${plural(f.overspeeding, "overspeeding event")} ${w.current}. ${HABIT_TIP.speeding}`;
    if (f.harshBraking > 0) return `You had ${plural(f.harshBraking, "harsh braking event")} ${w.current}. ${HABIT_TIP.braking}`;
  }
  if (f.overspeeding > f.previousOverspeeding) {
    return `Overspeeding went up from ${f.previousOverspeeding} to ${f.overspeeding} ${w.current}. ${HABIT_TIP.speeding}`;
  }
  if (f.harshBraking > f.previousHarshBraking) {
    return `Harsh braking went up from ${f.previousHarshBraking} to ${f.harshBraking} ${w.current}. ${HABIT_TIP.braking}`;
  }
  if (f.harshBraking < f.previousHarshBraking) {
    return `Great progress ${w.current}! Your harsh braking events have reduced significantly. Maintain a safe following distance and avoid sudden acceleration to further improve your driving score.`;
  }
  if (f.overspeeding < f.previousOverspeeding) {
    return `Well done: overspeeding fell from ${f.previousOverspeeding} to ${f.overspeeding} ${w.current}. Keep to the posted limits to hold on to it.`;
  }
  if (f.scoreChange !== null && f.scoreChange <= -3) {
    return `Your score dropped ${plural(-f.scoreChange, "point")} ${w.current}. ${HABIT_TIP[weakestHabit(f.habits)]}`;
  }
  if (f.harshBraking === 0 && f.overspeeding === 0 && f.score === 100) {
    return `A clean ${w.noun} with no harsh driving or overspeeding recorded. Keep driving the way you did.`;
  }
  if (f.scoreChange !== null && f.scoreChange >= 3) {
    return `Your score rose ${plural(f.scoreChange, "point")} ${w.current}. Keep it up: ${HABIT_TIP[weakestHabit(f.habits)].charAt(0).toLowerCase()}${HABIT_TIP[weakestHabit(f.habits)].slice(1)}`;
  }
  return HABIT_TIP[weakestHabit(f.habits)];
}

function weakestHabit(habits: HabitScores | null): Habit {
  if (!habits) return "speeding";
  return (["speeding", "braking", "acceleration", "cornering"] as Habit[]).reduce((worst, h) => (habits[h] < habits[worst] ? h : worst));
}

export type WeeklyDrivingView = {
  /** daily, weekly or monthly */
  adjective: string;
  /** today, this week or this month */
  current: string;
  coverage: string;
  range: string;
  score: string;
  scoreColor: string;
  scoreNote: string;
  distance: string;
  distanceNote: string;
  harshBraking: string;
  harshBrakingNote: string;
  overspeeding: string;
  overspeedingNote: string;
  insight: string;
};

const GOOD = "#1E8E3E";
const FAIR = "#B58900";
const POOR = "#C62828";
const DASH = "-";

function scoreNote(f: WeeklyDrivingFigures): string {
  const w = WORDS[f.period ?? "week"];
  if (f.score === null) return f.drivingKnown ? "Not enough driving to score" : DASH;
  if (f.scoreChange === null) return f.previousDrove ? `No score ${w.previous}` : `No driving ${w.previous}`;
  if (f.scoreChange > 0) return `&#8593; ${plural(f.scoreChange, "point")} from ${w.previous}`;
  if (f.scoreChange < 0) return `&#8595; ${plural(-f.scoreChange, "point")} from ${w.previous}`;
  return `Same as ${w.previous}`;
}

export function countNote(current: number, previous: number, previousDrove = true, period: ReportPeriod = "week"): string {
  const w = WORDS[period];
  if (!previousDrove) return `No driving ${w.previous}`;
  if (current === 0 && previous === 0) return `None ${w.current} or ${w.previousShort}`;
  if (current < previous) return `Down from ${previous} ${w.previous}`;
  if (current > previous) return `Up from ${previous} ${w.previous}`;
  return `Same as ${w.previous}`;
}

function shortDate(day: string, withYear: boolean): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}

export function weekRange(from: string, toExclusive: string): string {
  const last = shiftDay(toExclusive, -1);
  return last === from ? shortDate(from, true) : `${shortDate(from, false)} – ${shortDate(last, true)}`;
}

export function weeklyDrivingView(f: WeeklyDrivingFigures): WeeklyDrivingView {
  const period = f.period ?? "week";
  const w = WORDS[period];
  return {
    adjective: w.adjective,
    current: w.current,
    coverage: w.coverage,
    range: weekRange(f.from, f.to),
    score: f.score === null ? DASH : `${f.score}/100`,
    scoreColor: f.score === null ? "#111111" : f.score >= 80 ? GOOD : f.score >= 60 ? FAIR : POOR,
    scoreNote: scoreNote(f),
    distance: f.distanceKm === null ? DASH : `${f.distanceKm.toLocaleString("en-NG")} km`,
    distanceNote: f.distanceKm === null ? DASH : w.current.charAt(0).toUpperCase() + w.current.slice(1),
    harshBraking: String(f.harshBraking),
    harshBrakingNote: countNote(f.harshBraking, f.previousHarshBraking, f.previousDrove, period),
    overspeeding: String(f.overspeeding),
    overspeedingNote: countNote(f.overspeeding, f.previousOverspeeding, f.previousDrove, period),
    insight: drivingInsight(f),
  };
}

const FONT = "Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif";

function stat(label: string, value: string, note: string, color = "#000000"): string {
  return `<td width="50%" valign="top" style="padding:6px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding:16px;background:#F7F7F7;border-radius:12px;font-family:${FONT};">
<p style="margin:0 0 6px;font-size:12px;line-height:18px;color:#6B6B6B;">${label}</p>
<p style="margin:0 0 4px;font-size:28px;line-height:34px;font-weight:700;color:${color};">${value}</p>
<p style="margin:0;font-size:12px;line-height:18px;color:#6B6B6B;">${note}</p>
</td></tr></table>
</td>`;
}

export const WEEKLY_DRIVING_REPORT_TEMPLATE = emailLayout({
  title: "Your {{adjective}} driving report",
  subtitle: "{{range}}",
  preheader: "Driving score {{score}}, {{distance}} {{current}}",
  body: [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px;">`,
    `<tr>${stat("Driving score", "{{score}}", "{{scoreNote}}", "{{scoreColor}}")}${stat("Distance travelled", "{{distance}}", "{{distanceNote}}")}</tr>`,
    `<tr>${stat("Harsh braking events", "{{harshBraking}}", "{{harshBrakingNote}}")}${stat("Overspeeding events", "{{overspeeding}}", "{{overspeedingNote}}")}</tr>`,
    `</table>`,
    emailNotice("Your personalised driving insight", "{{insight}}"),
    emailButton("View your insights", "{{link}}"),
  ].join("\n"),
  support: false,
  note: "{{coverage}} Change how often you get this under Settings → Notifications → Driving insights.",
});
