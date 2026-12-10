import { describe, expect, it } from "vitest";

import { jobElapsedMs, jobPhases, jobToolCount, type JobTimings } from "@/lib/workspace-timings";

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
