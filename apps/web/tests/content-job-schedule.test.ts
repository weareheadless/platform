import { describe, expect, it } from "vitest";

import {
  describeOccurrence,
  describeSchedule,
  isTimezone,
  nextOccurrence,
  nextOccurrences,
  parseCron,
  type ContentSchedule,
} from "@/lib/content-job-schedule";

/**
 * The schedule is calculated once and used by both the preview and the sweep, so these are the
 * exact instants both sides see. The daylight-saving cases are the reason it is not a simple
 * "add 24 hours".
 */

const daily = (timezone: string, cron = "30 2 * * *"): ContentSchedule => ({ kind: "recurring", timezone, cron, onceAt: null });

describe("content job schedules", () => {
  it("reads a five-field expression and refuses seconds, shell text and out-of-range values", () => {
    expect(() => parseCron("0 9 * * 1")).not.toThrow();
    expect(() => parseCron("0 9 * * * *")).toThrow(/five fields/);
    expect(() => parseCron("0 9 * * 1; rm -rf /")).toThrow();
    expect(() => parseCron("60 9 * * *")).toThrow(/minute/);
    expect(() => parseCron("0 9 0 * *")).toThrow(/day-of-month/);
    expect(() => parseCron("*/0 9 * * *")).toThrow(/zero step/);
    expect(() => parseCron("@daily")).toThrow();
  });

  it("treats two restricted day fields as an OR, Vixie-style", () => {
    // The 1st of the month OR every Monday. 2026-12-07 is a Monday.
    expect(nextOccurrence({ kind: "recurring", timezone: "UTC", cron: "0 9 1 * 1", onceAt: null }, "2026-12-06T00:00:00Z"))
      .toBe("2026-12-07T09:00:00Z");
    // The 1st alone, from 7 December.
    expect(nextOccurrence({ kind: "recurring", timezone: "UTC", cron: "0 9 1 * *", onceAt: null }, "2026-12-07T00:00:00Z"))
      .toBe("2027-01-01T09:00:00Z");
  });

  it("computes a weekly local time in the job's timezone, not the server's", () => {
    const paris = { kind: "recurring" as const, timezone: "Europe/Paris", cron: "0 9 * * 1", onceAt: null };
    // Paris is UTC+1 in December.
    expect(nextOccurrence(paris, "2026-12-06T12:00:00Z")).toBe("2026-12-07T08:00:00Z");
    const newYork = { ...paris, timezone: "America/New_York" };
    // New York is UTC-5 in December.
    expect(nextOccurrence(newYork, "2026-12-06T12:00:00Z")).toBe("2026-12-07T14:00:00Z");
  });

  it("skips a spring-forward wall time that never happens", () => {
    // 2026-03-08 02:00 America/New_York becomes 03:00. 02:30 does not exist that day.
    expect(nextOccurrence(daily("America/New_York"), "2026-03-07T12:00:00Z")).toBe("2026-03-09T06:30:00Z");
    expect(nextOccurrence(daily("America/New_York"), "2026-03-08T00:00:00Z")).toBe("2026-03-09T06:30:00Z");
  });

  it("runs a fall-back wall time once, on its first instant", () => {
    // 2026-11-01 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
    expect(nextOccurrence(daily("America/New_York", "30 1 * * *"), "2026-10-31T12:00:00Z")).toBe("2026-11-01T05:30:00Z");
    // From the first instant, the repeated one is the same local slot and must not run again.
    expect(nextOccurrence(daily("America/New_York", "30 1 * * *"), "2026-11-01T05:30:00Z")).toBe("2026-11-02T06:30:00Z");
  });

  it("previews three occurrences and shows a plain cadence", () => {
    const weekly = { kind: "recurring" as const, timezone: "Europe/Paris", cron: "0 9 * * 1", onceAt: null };
    expect(nextOccurrences(weekly, "2026-12-06T12:00:00Z", 3)).toEqual([
      "2026-12-07T08:00:00Z",
      "2026-12-14T08:00:00Z",
      "2026-12-21T08:00:00Z",
    ]);
    expect(describeSchedule(weekly)).toContain("Monday");
    expect(describeSchedule(weekly)).toContain("09:00");
    expect(describeSchedule({ kind: "manual", timezone: "UTC", cron: null, onceAt: null })).toBe("Only when you run it");
  });

  it("knows real timezone names from invented ones", () => {
    expect(isTimezone("Europe/Paris")).toBe(true);
    expect(isTimezone("Mars/Olympus_Mons")).toBe(false);
  });

  it("reads a previewed occurrence in the job's own clock", () => {
    // A Monday 09:00 slot written as the instant the sweep would store.
    expect(describeOccurrence("2026-12-07T08:00:00Z", "Europe/Paris")).toBe("Mon 7 Dec, 09:00 (Europe/Paris)");
  });
});
