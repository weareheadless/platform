import { describe, expect, it } from "vitest";

import { afterSilentRound } from "@/lib/webmaster";

/**
 * A round that ends with nothing to send.
 *
 * The owner's real case: "space out the Riviera Maya Real Estate letters", and the answer was
 * "I ran out of steps before finishing". The model had spent the whole 16,000-token ceiling
 * thinking and stopped mid-thought, which the loop read as "no tool call and no text" — a dead
 * turn. A cut-off answer is asked again, once, for a short one.
 */

describe("a round with no tool call", () => {
  it("is taken as the answer when the model finished", () => {
    expect(afterSilentRound("stop", "The header now reads as one line.", 2, 10)).toEqual({
      retry: false,
      text: "The header now reads as one line.",
    });
    // An empty answer that was not cut off is still the answer; the turn's own words cover it.
    expect(afterSilentRound("stop", "", 2, 10)).toEqual({ retry: false, text: "" });
  });

  it("is asked again, smaller, when it was cut off at the ceiling", () => {
    const outcome = afterSilentRound("length", null, 2, 10);
    expect(outcome.retry).toBe(true);
    expect(outcome.text).toContain("cut off at the length limit");
    expect(outcome.text).toContain("smallest change");
  });

  it("gives up on the last round rather than asking for one more that cannot come", () => {
    expect(afterSilentRound("length", null, 9, 10)).toEqual({ retry: false, text: "" });
  });
});
