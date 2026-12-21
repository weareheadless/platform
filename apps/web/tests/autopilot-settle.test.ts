/**
 * The second look is the only thing that turns a webmaster's "done" into a fact. When it cannot
 * be made, the run must say so: a run left at `implemented` with no step reads on the dashboard
 * as if the check passed.
 *
 * The bug this pins: weareheadless.com's first autopilot change (8 Dec) was left at `implemented`,
 * with no `checked` step at all, because the site's read tools threw and the error was swallowed.
 * The change had landed in the wrong place, and nothing said so.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyChange: vi.fn(),
  webmasterTurn: vi.fn(),
  askOwner: vi.fn(),
  recordStep: vi.fn(),
  setStatus: vi.fn(),
  reportSettledWork: vi.fn(),
}));

vi.mock("@/lib/idea-implement", () => ({ verifyChange: mocks.verifyChange }));
vi.mock("@/lib/webmaster", () => ({ webmasterTurn: mocks.webmasterTurn, askOwner: mocks.askOwner }));
vi.mock("@/lib/autopilot-log", () => ({ recordStep: mocks.recordStep, setStatus: mocks.setStatus }));
vi.mock("@/lib/autopilot-report", () => ({ reportSettledWork: mocks.reportSettledWork }));

import { settleChange } from "../src/lib/autopilot-settle";

const input = {
  database: {} as never,
  site: { id: "site-1", customer_id: "c", url: "https://example.test" } as never,
  customerId: "c",
  runId: "run-1",
  title: "Say what a rebuild is worth",
  instruction: "Add a passage under the plans.",
  businessName: "Example",
  context: null,
};

describe("settling a change that went live", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recordStep.mockResolvedValue(undefined);
    mocks.setStatus.mockResolvedValue(undefined);
    mocks.askOwner.mockResolvedValue(undefined);
    mocks.webmasterTurn.mockResolvedValue(undefined);
    mocks.reportSettledWork.mockResolvedValue({ reported: true, result: { status: "delivered" } });
  });

  it("records the failure when the second look cannot be made, instead of reporting success", async () => {
    mocks.verifyChange.mockRejectedValue(new Error("site read timed out"));
    const settled = await settleChange(input);

    expect(settled.state).toBe("implemented");
    expect(settled.reason).toContain("site read timed out");
    expect(mocks.setStatus).toHaveBeenCalledWith(expect.anything(), "run-1", "implemented", null, 0);
    const step = mocks.recordStep.mock.calls.at(-1)?.[1];
    expect(step).toMatchObject({ kind: "checked", verdict: "unchecked" });
    expect(step.detail).toContain("not confirmed");
    // Nothing was corrected or asked on the strength of a check that never happened.
    expect(mocks.webmasterTurn).not.toHaveBeenCalled();
    expect(mocks.askOwner).not.toHaveBeenCalled();
    expect(mocks.reportSettledWork).toHaveBeenCalledWith(expect.objectContaining({
      runId: "run-1",
      state: "implemented",
      pageUrl: null,
    }));
  });

  it("retries the look once, so a transient read failure does not cost the verdict", async () => {
    mocks.verifyChange
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce({ verdict: "done", reason: "The passage is there.", correction: null, sources: [], model: "m", read: [] });
    const settled = await settleChange(input);

    expect(mocks.verifyChange).toHaveBeenCalledTimes(2);
    expect(settled.state).toBe("verified");
    expect(mocks.setStatus).toHaveBeenCalledWith(expect.anything(), "run-1", "verified", "The passage is there.", 0);
    expect(mocks.recordStep.mock.calls.some((call) => call[1]?.verdict === "unchecked")).toBe(false);
    expect(mocks.reportSettledWork).toHaveBeenCalledWith(expect.objectContaining({
      runId: "run-1",
      state: "verified",
      reason: "The passage is there.",
    }));
  });

  it("reports nothing when the change is unresolved", async () => {
    mocks.verifyChange.mockResolvedValue({
      verdict: "wrong",
      reason: "The page says something else.",
      correction: null,
      sources: [],
      model: "m",
      read: [],
    });
    const settled = await settleChange(input);
    expect(settled.state).toBe("unresolved");
    expect(mocks.reportSettledWork).not.toHaveBeenCalled();
  });
});
