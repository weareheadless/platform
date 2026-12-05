import { describe, expect, it } from "vitest";

import { friendlySchedule, plainReason } from "../src/lib/plain";

describe("plain words", () => {
  it("turns gate codes into sentences and keeps the original", () => {
    const reason = "The editorial gate held it: FACT_UNSUPPORTED: a cover line states 89%; FACT_UNSOURCED: no claim; FACT_UNSUPPORTED: again";
    const plain = plainReason(reason, "needs_you", "social_post");
    expect(plain.lines).toEqual([
      "A number or fact isn't backed by the page it comes from.",
      "A fact doesn't say where it comes from.",
    ]);
    expect(plain.detail).toContain("89%");
  });

  it("an unknown held reason still says something and keeps the detail", () => {
    const plain = plainReason("The editorial gate held it: en still has 8 unsupported claim(s)", "needs_you", "article");
    expect(plain.lines).toHaveLength(1);
    expect(plain.detail).toBe("en still has 8 unsupported claim(s)");
  });

  it("reads a schedule the way a person says it", () => {
    expect(friendlySchedule("Mon/Wed/Fri ~06:10 (social-cycle.timer)")).toBe("Every Monday, Wednesday and Friday, around 06:10");
    expect(friendlySchedule("Mon 09:00 (MCP cron)")).toBe("Every Monday, at 09:00");
    expect(friendlySchedule(null)).toBeNull();
  });
});
