import { describe, expect, it } from "vitest";

import { formatLedger, LEDGER_TOOL, ledgerQuery, type LedgerItem, type LedgerRun } from "../src/lib/ledger";

/**
 * The ledger is the assistant's deeper read of the record. A tool call must not be able to widen
 * the window or invent a filter, and the block it reads must never present a partial list as a
 * total.
 */
describe("what the assistant may ask the ledger", () => {
  it("defaults to two weeks and twenty runs", () => {
    expect(ledgerQuery({})).toEqual({ sinceDays: 14, status: null, lane: null, limit: 20 });
  });

  it("keeps a window inside the bounds, however it is asked", () => {
    expect(ledgerQuery({ sinceDays: 0 }).sinceDays).toBe(1);
    expect(ledgerQuery({ sinceDays: 400 }).sinceDays).toBe(90);
    expect(ledgerQuery({ limit: 0 }).limit).toBe(1);
    expect(ledgerQuery({ limit: 999 }).limit).toBe(40);
    expect(ledgerQuery({ sinceDays: 7.9 }).sinceDays).toBe(7);
  });

  it("refuses a status it does not know and a lane that is not a name", () => {
    expect(ledgerQuery({ status: "exploded" }).status).toBeNull();
    expect(ledgerQuery({ status: "failed" }).status).toBe("failed");
    expect(ledgerQuery({ lane: "article; DROP TABLE runs" }).lane).toBeNull();
    expect(ledgerQuery({ lane: "article" }).lane).toBe("article");
  });
});

const run = (over: Partial<LedgerRun> = {}): LedgerRun => ({
  lane: "article",
  status: "succeeded",
  stage: "publish",
  summary: "Two posts published",
  errorCode: null,
  errorDetail: null,
  at: "2026-12-08T10:00:00Z",
  ...over,
});

describe("what the assistant reads back", () => {
  it("says the window is empty instead of showing nothing", () => {
    expect(formatLedger({ sinceDays: 14, status: null, lane: null, limit: 20 }, [], [])).toContain("No runs are recorded in that window.");
  });

  it("gives each run its date, lane, state and what it returned", () => {
    const text = formatLedger({ sinceDays: 14, status: null, lane: null, limit: 20 }, [run()], []);
    expect(text).toContain("2026-12-08 10:00");
    expect(text).toContain("article / publish — succeeded");
    expect(text).toContain('"Two posts published"');
  });

  it("carries the error a failed run recorded", () => {
    const text = formatLedger({ sinceDays: 14, status: "failed", lane: null, limit: 20 }, [run({ status: "failed", summary: null, errorDetail: "Rate limited by X" })], []);
    expect(text).toContain("status failed");
    expect(text).toContain("error: Rate limited by X");
  });

  it("names the posts in the window beside the runs", () => {
    const items: LedgerItem[] = [{ lane: "article", state: "published", title: "Winter light", at: "2026-12-07T09:00:00Z" }];
    const text = formatLedger({ sinceDays: 14, status: null, lane: null, limit: 20 }, [run()], items);
    expect(text).toContain("2026-12-07 — article published — \"Winter light\"");
  });

  it("says the rows are the window, not a total", () => {
    expect(formatLedger({ sinceDays: 14, status: null, lane: null, limit: 20 }, [run()], [])).toContain("not a count of something else");
  });

  it("is offered to the model as one read-only tool", () => {
    expect(LEDGER_TOOL.function.name).toBe("ledger_read");
    expect(Object.keys(LEDGER_TOOL.function.parameters.properties)).toEqual(["sinceDays", "status", "lane", "limit"]);
  });
});
