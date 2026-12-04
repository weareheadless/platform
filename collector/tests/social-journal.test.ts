import { describe, expect, it } from "vitest";

import { parseCycle } from "../src/sources/social-journal";

function entry(message: string, micros: number, invocation = "inv1") {
  return { MESSAGE: message, __REALTIME_TIMESTAMP: String(micros), _SYSTEMD_INVOCATION_ID: invocation };
}

describe("social cycle journal parsing", () => {
  it("reads the 2026-12-04 run: two refusals and one not-due", () => {
    const entries = [
      entry('{\n  "stage": "post",\n  "post": {\n    "outcome": "refused",\n    "code": "CICERO_REFUSED",\n    "detail": "[{\\"type\\":\\"too_short\\"}]"\n  }\n}', 1000),
      entry("cmulsoosk000uoyqfntc58hx5: exit 1", 2000),
      entry("progress line", 2500),
      entry('{"post":{"outcome":"refused","code":"CICERO_REFUSED","detail":"[]"}}', 3000),
      entry("cmuriqdgv00m8oyqfit3vbvbw: exit 1", 3500),
      entry("susimacdonald: 4/3 this week, not due", 4000),
    ];
    const { results, unreadable } = parseCycle(entries);
    expect(unreadable).toBeNull();
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ tenant: "cmulsoosk000uoyqfntc58hx5", status: "failed", errorCode: "CICERO_REFUSED" });
    expect(results[1]).toMatchObject({ tenant: "cmuriqdgv00m8oyqfit3vbvbw", status: "failed", errorCode: "CICERO_REFUSED" });
    expect(results[2]).toMatchObject({ tenant: "susimacdonald", status: "skipped", summary: "4/3 this week, not due" });
  });

  it("treats exit 0 as success and keeps the failure JSON with its own tenant", () => {
    const entries = [
      entry('{"post":{"code":"CICERO_REFUSED"}}', 1000),
      entry("atelier: exit 1", 1100),
      entry("someone-else: exit 0", 1200),
    ];
    const { results } = parseCycle(entries);
    expect(results[0]).toMatchObject({ tenant: "atelier", status: "failed", errorCode: "CICERO_REFUSED" });
    expect(results[1]).toMatchObject({ tenant: "someone-else", status: "succeeded", errorCode: null });
  });

  it("picks the refusal that belongs to the exit line, not an earlier object in the same cycle", () => {
    const entries = [
      entry('{\n  "stage": "edit",\n  "post": {\n    "outcome": "made"\n  }\n}', 500),
      entry('{\n  "stage": "post",\n  "post": {\n    "code": "CICERO_REFUSED",\n    "detail": "assets empty"\n  }\n}', 1000),
      entry("atelier: exit 1", 1100),
    ];
    const { results } = parseCycle(entries);
    expect(results[0]).toMatchObject({ tenant: "atelier", status: "failed", errorCode: "CICERO_REFUSED" });
    expect(results[0]?.errorDetail).toBe("assets empty");
  });

  it("reports a cycle it cannot read as unreadable instead of silent", () => {
    const entries = [entry("Starting social cycle", 1000), entry("no known result format here", 2000)];
    const { results, unreadable } = parseCycle(entries);
    expect(results).toHaveLength(0);
    expect(unreadable).toContain("Starting social cycle");
  });
});
