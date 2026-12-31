import { describe, expect, it } from "vitest";

import { compare, dailySeries, daysOf, recordedDays, sumRecorded, windowsEnding, windowsForRange } from "@/lib/analytics-windows";

const full = (total: number | null, days = 7) => ({ total, recorded: days, days, exact: true });

describe("analytics windows", () => {
  it("ends the selected window yesterday and places an equally long window just before it", () => {
    const { current, previous } = windowsForRange(7, new Date("2026-12-09T12:00:00Z"));
    expect(current).toEqual({ start: "2026-12-02", end: "2026-12-08" });
    expect(previous).toEqual({ start: "2026-11-25", end: "2026-12-01" });
    expect(daysOf(current)).toHaveLength(7);
    expect(windowsEnding("2026-03-01", 2).current).toEqual({ start: "2026-02-28", end: "2026-03-01" });
  });

  it("counts only days inside a reported coverage, intersected with the window", () => {
    const cover = recordedDays({ start: "2026-12-05", end: "2026-12-11" }, [{ startDate: "2026-11-10", endDate: "2026-12-08" }]);
    expect(cover).toEqual({ days: 7, recorded: 4, first: "2026-12-05", last: "2026-12-08" });
    expect(recordedDays({ start: "2026-12-05", end: "2026-12-11" }, [null, undefined]).recorded).toBe(0);
  });

  it("leaves an unrecorded day null and a recorded empty day zero", () => {
    const values = dailySeries(
      { start: "2026-12-07", end: "2026-12-10" },
      [{ date: "2026-12-07", n: 3 }, { date: "2026-12-07T00:00:00Z", n: 1 }],
      (row) => row.n,
      [{ startDate: "2026-12-01", endDate: "2026-12-08" }],
    );
    expect(values).toEqual([4, 0, null, null]);
    expect(sumRecorded(values)).toBe(4);
    expect(sumRecorded([null, null])).toBeNull();
  });

  it("compares only fully recorded, exact windows with activity in the base", () => {
    expect(compare(full(10), full(2)).value).toBeCloseTo(4);
    expect(compare({ ...full(10), recorded: 5 }, full(2))).toEqual({ value: null, reason: "Only 5 of 7 days recorded. No comparison made." });
    expect(compare(full(10), { ...full(2), recorded: 1 }).reason).toBe("Comparison period has 1 of 7 days recorded. No comparison made.");
    expect(compare(full(10), null).reason).toContain("could not be read");
    expect(compare(full(10), { ...full(2), exact: false }).reason).toContain("Only ranked rows were read");
    expect(compare(full(10), full(0)).reason).toContain("no activity to compare with");
    expect(compare(full(10), full(null)).value).toBeNull();
  });
});
