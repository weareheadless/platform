import { describe, expect, it } from "vitest";

import { answerSpanMs, formatDuration, jobElapsedMs, jobPhases, jobToolCount, turnTiming, type JobTimings } from "@/lib/workspace-timings";

/** A job as the workspace stores it: accepted, queued, then the turn's own relative marks. */
const timed: JobTimings = {
  accepted_at: 1_000_000,
  queue_start_at: 1_000_400,
  "turn.opencode_start": 3,
  "turn.first_event": 803,
  "turn.opencode_exit": 41_203,
  "turn.final_answer": 41_250,
  "turn.tool_count": 7,
  "turn.tool_ms": 12_000,
  "turn.session": "ses_abc",
  "turn.resumed": true,
  "turn.tools": [
    { tool: "read", start: 900, end: 1_100 },
    { tool: "bash", start: 2_000, end: 12_900 },
  ],
  preview_prepare_at: 1_041_650,
  preview_ready_at: 1_041_950,
};

describe("a job's delay, from its own stored marks", () => {
  it("names every phase it measured, in order", () => {
    expect(jobPhases(timed)).toEqual([
      { label: "waiting to start", ms: 400 },
      { label: "preparing the preview", ms: 300 },
      { label: "starting OpenCode", ms: 800 },
      { label: "the turn's own work", ms: 40_400 },
      { label: "reading the answer", ms: 47 },
      { label: "inside tool calls", ms: 12_000 },
    ]);
  });

  it("never invents a phase for a mark that was not recorded", () => {
    const bare: JobTimings = { accepted_at: 5_000, "turn.opencode_start": 3 };
    expect(jobPhases(bare)).toEqual([]);
    expect(jobPhases(null)).toEqual([]);
    expect(jobPhases(undefined)).toEqual([]);
  });

  it("says nothing rather than naming a gap it cannot evidence", () => {
    const gap = jobPhases({ accepted_at: 1, "turn.first_event": 9_000 });
    expect(gap.map((phase) => phase.label)).toEqual([]);
    expect(JSON.stringify(gap)).not.toContain("reasoning");
  });

  it("measures the whole span from the request to the last mark", () => {
    expect(jobElapsedMs(timed)).toBe(1_041_950 - 1_000_000);
    expect(jobElapsedMs({ accepted_at: 1_000_000, queue_start_at: 1_000_500 })).toBe(500);
    expect(jobElapsedMs({})).toBeNull();
  });

  it("counts tool calls from the spans, not from the prose", () => {
    expect(jobToolCount(timed)).toBe(7);
    expect(jobToolCount({ "turn.tools": [{ tool: "read", start: 1, end: 2 }] })).toBe(1);
    expect(jobToolCount({})).toBeNull();
  });
});

describe("what an answer carries about its turn", () => {
  it("measures the turn to its answer, not to a preview still being prepared", () => {
    // The preview kept working for ten minutes after this answer; the answer took 8 min 39 s.
    const late: JobTimings = { ...timed, "turn.final_answer": 519_132, preview_prepare_at: 1_600_000, preview_ready_at: 1_600_500 };
    expect(answerSpanMs(late)).toBe(1_000_400 + 519_132 - 1_000_000);
    expect(answerSpanMs({ accepted_at: 1_000_000 })).toBeNull();
    expect(answerSpanMs({ "turn.final_answer": 4_000 })).toBeNull();
  });

  it("hands the chat a span, a count and the phases, or nothing at all", () => {
    const timing = turnTiming(timed);
    expect(timing?.ms).toBe(1_000_400 + 41_250 - 1_000_000);
    expect(timing?.tools).toBe(7);
    expect(timing?.phases).toEqual(jobPhases(timed));
    expect(turnTiming(null)).toBeNull();
    expect(turnTiming({})).toBeNull();
  });

  it("says a duration in words anyone can read", () => {
    expect(formatDuration(0)).toBe("0 ms");
    expect(formatDuration(940)).toBe("940 ms");
    expect(formatDuration(17_400)).toBe("17 s");
    expect(formatDuration(63_000)).toBe("1 min 3 s");
    expect(formatDuration(240_000)).toBe("4 min");
    expect(formatDuration(543_000)).toBe("9 min 3 s");
  });
});
