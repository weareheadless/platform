/**
 * A content job's schedule, calculated once here and used by both the preview and the sweep.
 *
 * The database stores instants in UTC; the job owns an IANA timezone and a five-field cron
 * expression. Calculation is local-wall-clock first: for each local date that matches the
 * expression, a matching hour and minute is turned into a real instant in the job's timezone.
 *
 * Two daylight-saving facts are part of the contract rather than left to chance:
 * - a wall time that does not exist (spring forward) is skipped, because it never happens;
 * - a wall time that happens twice (fall back) runs once, on its first instant. The second
 *   instant of the same local slot is deliberately ignored, so one local slot is one occurrence.
 *
 * The dialect is five fields (minute hour day-of-month month day-of-week), numeric only, with
 * `*`, lists, ranges and steps. Seconds, `@daily`, shell text and timezone suffixes are refused.
 * When both day fields are restricted, a day matches if either matches (Vixie cron's rule).
 */

export const SCHEDULE_KINDS = ["manual", "once", "recurring"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export type ContentSchedule = {
  kind: ScheduleKind;
  /** IANA name, e.g. Europe/Paris. Required for every schedule, shown by the interface. */
  timezone: string;
  /** Five-field expression, only for `recurring`. */
  cron: string | null;
  /** UTC instant, only for `once`. */
  onceAt: string | null;
};

export class ScheduleError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
  }
}

const MINUTE_MS = 60_000;
/** A recurrence with no occurrence in this window is treated as impossible, not as "never". */
const HORIZON_DAYS = 400;
/** A due slot older than this is missed: it is shown and not replayed as a burst. */
export const DUE_LATENESS_MS = 15 * MINUTE_MS;

type Field = { values: Set<number>; restricted: boolean };

export type CronFields = {
  minutes: Field;
  hours: Field;
  daysOfMonth: Field;
  months: Field;
  daysOfWeek: Field;
};

function field(raw: string, min: number, max: number, label: string): Field {
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    if (!part) throw new ScheduleError("cron_invalid", `${label} has an empty entry`);
    const pieces = part.split("/");
    if (pieces.length > 2) throw new ScheduleError("cron_invalid", `${label} has more than one step`);
    const range = pieces[0]!;
    const stepText = pieces[1];
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText)) throw new ScheduleError("cron_invalid", `${label} has a non-numeric step`);
      step = Number(stepText);
      if (step < 1) throw new ScheduleError("cron_invalid", `${label} has a zero step`);
    }
    let start: number;
    let end: number;
    if (range === "*") {
      start = min;
      end = max;
    } else if (/^\d+$/.test(range)) {
      start = Number(range);
      end = start;
    } else {
      const match = /^(\d+)-(\d+)$/.exec(range);
      if (!match) throw new ScheduleError("cron_invalid", `${label} has an unrecognised value`);
      start = Number(match[1]);
      end = Number(match[2]);
    }
    if (start < min || start > max || end < min || end > max || end < start) {
      throw new ScheduleError("cron_invalid", `${label} is outside ${min}-${max}`);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return { values, restricted: raw !== "*" };
}

/** Parse and validate a five-field expression. Throws ScheduleError('cron_invalid'). */
export function parseCron(expression: string): CronFields {
  const text = expression.trim();
  if (!text) throw new ScheduleError("cron_invalid", "the expression is empty");
  const parts = text.split(/\s+/);
  if (parts.length !== 5) {
    throw new ScheduleError("cron_invalid", "use five fields: minute hour day-of-month month day-of-week");
  }
  const daysOfWeek = field(parts[4]!, 0, 7, "day-of-week");
  // Both 0 and 7 mean Sunday; normalise 7 so the set is one value per weekday.
  if (daysOfWeek.values.has(7)) {
    daysOfWeek.values.delete(7);
    daysOfWeek.values.add(0);
  }
  return {
    minutes: field(parts[0]!, 0, 59, "minute"),
    hours: field(parts[1]!, 0, 23, "hour"),
    daysOfMonth: field(parts[2]!, 1, 31, "day-of-month"),
    months: field(parts[3]!, 1, 12, "month"),
    daysOfWeek,
  };
}

/** True when the timezone name is one the runtime's IANA database knows. */
export function isTimezone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name }).format();
    return true;
  } catch {
    return false;
  }
}

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  formatters.set(timeZone, created);
  return created;
}

function zonedParts(instant: number, timeZone: string): ZonedParts {
  const parts = formatter(timeZone).formatToParts(new Date(instant));
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/** The zone's offset from UTC at an instant, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const whole = Math.floor(instant / 1000) * 1000;
  const local = zonedParts(whole, timeZone);
  return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - whole;
}

/**
 * Every real instant that renders as this local wall time, earliest first.
 * None means the wall time does not exist; two means it happens twice.
 */
export function wallToInstants(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number[] {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsets = new Set([
    offsetAt(wall - 86_400_000, timeZone),
    offsetAt(wall, timeZone),
    offsetAt(wall + 86_400_000, timeZone),
  ]);
  const instants: number[] = [];
  for (const offset of offsets) {
    const instant = wall - offset;
    const local = zonedParts(instant, timeZone);
    if (local.year === year && local.month === month && local.day === day && local.hour === hour && local.minute === minute) {
      instants.push(instant);
    }
  }
  return [...new Set(instants)].sort((a, b) => a - b);
}

function dayMatches(fields: CronFields, year: number, month: number, day: number): boolean {
  if (!fields.months.values.has(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const dom = fields.daysOfMonth.values.has(day);
  const dow = fields.daysOfWeek.values.has(weekday);
  // Vixie cron: two restricted day fields are an OR; an unrestricted one defers to the other.
  return fields.daysOfMonth.restricted && fields.daysOfWeek.restricted ? dom || dow : dom && dow;
}

export function isoInstant(instant: number): string {
  return new Date(instant).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * The first occurrence strictly after `afterMs` (or at it, for a once schedule).
 * Null means there is no next occurrence: a manual job, a spent once job, or an exhausted horizon.
 */
export function nextOccurrenceAt(schedule: ContentSchedule, afterMs: number): number | null {
  if (schedule.kind === "manual") return null;
  if (schedule.kind === "once") {
    const at = Date.parse(schedule.onceAt ?? "");
    if (Number.isNaN(at)) return null;
    return at > afterMs ? at : null;
  }
  if (!schedule.cron) throw new ScheduleError("cron_invalid", "a recurring schedule needs an expression");
  if (!isTimezone(schedule.timezone)) throw new ScheduleError("timezone_invalid", schedule.timezone);
  const fields = parseCron(schedule.cron);
  const start = zonedParts(afterMs, schedule.timezone);
  const hours = [...fields.hours.values].sort((a, b) => a - b);
  const minutes = [...fields.minutes.values].sort((a, b) => a - b);
  for (let delta = 0; delta <= HORIZON_DAYS; delta += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + delta));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (!dayMatches(fields, year, month, day)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const instants = wallToInstants(year, month, day, hour, minute, schedule.timezone);
        // A skipped wall time has no instant; a repeated one is one local slot, on its first instant.
        const slot = instants[0];
        if (slot !== undefined && slot > afterMs) return slot;
      }
    }
  }
  return null;
}

export function nextOccurrence(schedule: ContentSchedule, afterIso: string): string | null {
  const after = Date.parse(afterIso);
  if (Number.isNaN(after)) throw new ScheduleError("schedule_invalid", `not an instant: ${afterIso}`);
  const next = nextOccurrenceAt(schedule, after);
  return next === null ? null : isoInstant(next);
}

/** The next `count` occurrences, for "the next three dates" before a schedule is confirmed. */
export function nextOccurrences(schedule: ContentSchedule, afterIso: string, count: number): string[] {
  const found: string[] = [];
  let after = Date.parse(afterIso);
  if (Number.isNaN(after)) throw new ScheduleError("schedule_invalid", `not an instant: ${afterIso}`);
  for (let index = 0; index < count; index += 1) {
    const next = nextOccurrenceAt(schedule, after);
    if (next === null) break;
    found.push(isoInstant(next));
    after = next;
  }
  return found;
}

/**
 * One occurrence as the job's own wall clock, e.g. "Mon 15 Dec, 09:00 (Europe/Madrid)".
 *
 * The preview reads the instant in the timezone the owner chose, because that is the one they
 * set the cadence in; an instant in UTC would make them convert it back by hand.
 */
export function describeOccurrence(iso: string, timezone: string): string {
  const instant = Date.parse(iso);
  if (Number.isNaN(instant)) return iso;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(instant));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
    return `${part("weekday")} ${part("day")} ${part("month")}, ${part("hour")}:${part("minute")} (${timezone})`;
  } catch {
    // An unknown timezone leaves the stored instant readable rather than throwing on a page.
    return `${iso} (${timezone})`;
  }
}

/** What the list and detail show. Unknown schedule shapes say so rather than guessing. */
export function describeSchedule(schedule: ContentSchedule): string {
  if (schedule.kind === "manual") return "Only when you run it";
  if (schedule.kind === "once") return `Once on ${schedule.onceAt ?? "a date not set"}`;
  if (!schedule.cron) return "Recurring, but the expression is missing";
  const fields = parseCron(schedule.cron);
  const firstHour = [...fields.hours.values].sort((a, b) => a - b)[0] ?? 0;
  const firstMinute = [...fields.minutes.values].sort((a, b) => a - b)[0] ?? 0;
  const at = `${String(firstHour).padStart(2, "0")}:${String(firstMinute).padStart(2, "0")}`;
  const everyDay = !fields.daysOfMonth.restricted && !fields.daysOfWeek.restricted;
  if (everyDay) return `Every day at ${at} (${schedule.timezone})`;
  if (!fields.daysOfWeek.restricted && fields.daysOfMonth.restricted) {
    return `Monthly on day ${[...fields.daysOfMonth.values].sort((a, b) => a - b).join(", ")} at ${at} (${schedule.timezone})`;
  }
  if (fields.daysOfWeek.restricted && !fields.daysOfMonth.restricted) {
    const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const days = [...fields.daysOfWeek.values].sort((a, b) => a - b).map((day) => names[day] ?? String(day));
    return `${days.join(", ")} at ${at} (${schedule.timezone})`;
  }
  return `${schedule.cron} (${schedule.timezone})`;
}
