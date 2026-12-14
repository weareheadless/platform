import { describe, expect, it } from "vitest";

import { actionState, STATE_CHIP, STATE_TEXT } from "../src/lib/autopilot-log";

describe("how an autopilot action reads on the dashboard", () => {
  it("is done only when the site was checked and the change held up", () => {
    expect(actionState({ verdict: "accepted", status: "verified" })).toBe("done");
    expect(actionState({ verdict: "adapted", status: "corrected" })).toBe("done");
  });

  it("is working while the change is sent but not checked", () => {
    expect(actionState({ verdict: "accepted", status: "implemented" })).toBe("working");
  });

  it("waits for the owner when the change is prepared and awaiting approval", () => {
    expect(actionState({ verdict: "accepted", status: "awaiting-approval" })).toBe("waiting");
  });

  it("is a failure when the check found a problem it could not fix", () => {
    expect(actionState({ verdict: "adapted", status: "unresolved" })).toBe("failed");
  });

  it("reads the decision when there was no turn", () => {
    expect(actionState({ verdict: "refused", status: null })).toBe("refused");
    expect(actionState({ verdict: "held", status: null })).toBe("waiting");
    expect(actionState({ verdict: "failed", status: null })).toBe("failed");
    // A decision with no status and no turn never reached the site: it is not "done".
    expect(actionState({ verdict: "accepted", status: null })).toBe("failed");
  });

  it("has a word and a chip colour for every state", () => {
    for (const state of ["done", "refused", "waiting", "failed", "working"] as const) {
      expect(STATE_TEXT[state]).toBeTruthy();
      expect(STATE_CHIP[state]).toBeTruthy();
    }
  });
});
