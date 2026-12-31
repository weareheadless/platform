import type { AnalyticsDay, SearchAnalytics } from "./crawlseo";

/**
 * Which days a measurement source has recorded inside a reporting window, and whether two
 * windows can be compared.
 *
 * Facts only: a day is recorded when it lies inside the coverage the source reports for the read
 * that returned it. An unrecorded day is `null`, never zero, so a chart draws a gap and a total
 * says how many days it sums. A change is a claim, so it is made only when both windows are fully
 * recorded, the totals are the source's own window totals, and the base is above zero; otherwise
 * the reason is returned in place of a number.
 */

export type DayWindow = { start: string; end: string };
export type Coverage = { startDate: string; endDate: string } | null | undefined;

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Shifts an ISO day by whole days (UTC). */
export function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return isoDay(date);
}

/** The `days`-long window ending on `end`, and the equally long window just before it. */
export function windowsEnding(end: string, days: number): { current: DayWindow; previous: DayWindow } {
  const start = addDays(end, -(days - 1));
  const previousEnd = addDays(start, -1);
  return { current: { start, end }, previous: { start: addDays(previousEnd, -(days - 1)), end: previousEnd } };
}

/** The window that ends yesterday (UTC), as the reporting range picker means it. */
export function windowsForRange(days: number, today: Date = new Date()): { current: DayWindow; previous: DayWindow } {
  return windowsEnding(addDays(isoDay(today), -1), days);
}

/** Every ISO day from `start` to `end`, inclusive. Bounded to a year and a bit. */
export function daysOf(window: DayWindow): string[] {
  const out: string[] = [];
  const cursor = new Date(`${window.start}T00:00:00Z`);
  const last = new Date(`${window.end}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(last.getTime())) return out;
  for (let guard = 0; cursor <= last && guard < 400; guard += 1) {
    out.push(isoDay(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function within(day: string, coverage: Coverage): boolean {
  return Boolean(coverage && coverage.startDate.slice(0, 10) <= day && day <= coverage.endDate.slice(0, 10));
}

/** A day is recorded when any of the reads that could hold it reported coverage for it. */
export function recordedDays(window: DayWindow, coverages: Coverage[]): { days: number; recorded: number; first: string | null; last: string | null } {
  let recorded = 0;
  let first: string | null = null;
  let last: string | null = null;
  const all = daysOf(window);
  for (const day of all) {
    if (!coverages.some((coverage) => within(day, coverage))) continue;
    recorded += 1;
    first ??= day;
    last = day;
  }
  return { days: all.length, recorded, first, last };
}

/** GA4's history can end before yesterday. Label its two displayed windows separately. */
export function gaWindows(read: SearchAnalytics | undefined, end: string, days: number) {
  const through = read?.ga4.status === "available" ? read.ga4.history?.coverage.endDate.slice(0, 10) : null;
  return windowsEnding(through && through < end && /^\d{4}-\d{2}-\d{2}$/.test(through) &&
    Number.isFinite(Date.parse(through)) && isoDay(new Date(through)) === through ? through : end, days);
}

/** A single covered daily row is required; duplicates are ambiguous even if their values agree. */
function gaRows(history: SearchAnalytics["ga4"]["history"], dates: string[]) {
  const byDate = new Map<string, AnalyticsDay | null>();
  for (const row of history?.daily ?? []) {
    const day = row.date.slice(0, 10);
    if (!within(day, history?.coverage)) continue;
    byDate.set(day, byDate.has(day) ? null : row);
  }
  return dates.map(day => byDate.get(day) ?? null);
}

export function gaSeries(history: SearchAnalytics["ga4"]["history"], dates: string[], pick: (row: AnalyticsDay) => number) {
  return gaRows(history, dates).map(row => {
    const value = row ? pick(row) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : null;
  });
}

/** Keep source coverage separate from evidence that actually exists for the requested dates. */
export function trafficEvidence(read: SearchAnalytics, window: DayWindow, gaWindow = window) {
  const { gsc, ga4 } = read;
  const search = recordedDays(window, [gsc.coverage]);
  const totals = gsc.totals;
  const measured = totals && search.days > 0 && search.recorded === search.days &&
    Number.isFinite(totals.clicks) && totals.clicks >= 0 && Number.isFinite(totals.impressions) && totals.impressions >= 0 &&
    (gsc.status === "available" || (gsc.connection?.status === "connected" && totals.clicks === 0 && totals.impressions === 0));
  const history = ga4.status === "available" ? ga4.history : null;
  const dates = daysOf(gaWindow);
  const daily = gaRows(history, dates).filter((row): row is AnalyticsDay =>
    row !== null && Number.isFinite(row.sessions) && row.sessions >= 0);
  return {
    search, totals: measured ? totals : null, daily,
    coverage: { days: dates.length, recorded: daily.length, first: daily[0]?.date ?? null, last: daily.at(-1)?.date ?? null },
  };
}

/**
 * One value per day of the window: the source's figure on a recorded day (zero when the source
 * recorded the day and had nothing), `null` on a day the source has not recorded.
 */
export function dailySeries<Row extends { date: string }>(
  window: DayWindow,
  rows: Row[],
  value: (row: Row) => number,
  coverages: Coverage[],
): (number | null)[] {
  const byDate = new Map<string, number>();
  for (const row of rows) {
    const day = row.date.slice(0, 10);
    const amount = value(row);
    if (!Number.isFinite(amount)) continue;
    byDate.set(day, (byDate.get(day) ?? 0) + amount);
  }
  return daysOf(window).map((day) => (coverages.some((coverage) => within(day, coverage)) ? byDate.get(day) ?? 0 : null));
}

/** The sum of the recorded days, or `null` when none is recorded. */
export function sumRecorded(values: (number | null)[]): number | null {
  let total = 0;
  let any = false;
  for (const value of values) {
    if (value === null) continue;
    total += value;
    any = true;
  }
  return any ? total : null;
}

export type Measured = {
  /** The window's total, or `null` when the source recorded nothing for it. */
  total: number | null;
  /** Days inside the window the source recorded. */
  recorded: number;
  days: number;
  /**
   * The total is the source's own figure for the whole window (or the sum of recorded days), not
   * the sum of a ranked, bounded list.
   */
  exact: boolean;
};

export type Change = { value: number | null; reason: string | null };

/**
 * Relative change from `previous` to `current`, as a fraction. `null` with the reason whenever the
 * claim would not be a fact.
 */
export function compare(current: Measured, previous: Measured | null, unavailable?: string): Change {
  if (current.recorded < current.days) return { value: null, reason: `Only ${current.recorded} of ${current.days} days recorded. No comparison made.` };
  if (!previous) return { value: null, reason: unavailable ?? "The comparison period could not be read. No comparison made." };
  if (previous.recorded < previous.days) {
    return { value: null, reason: `Comparison period has ${previous.recorded} of ${previous.days} days recorded. No comparison made.` };
  }
  if (!current.exact || !previous.exact) return { value: null, reason: "Only ranked rows were read, not the window's total. No comparison made." };
  if (current.total === null || previous.total === null || !(previous.total > 0)) {
    return { value: null, reason: "The comparison period has no activity to compare with." };
  }
  return { value: (current.total - previous.total) / previous.total, reason: null };
}
