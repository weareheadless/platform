import { describe, expect, it } from "vitest";

import { frameAllowed, frameToken } from "@/lib/preview-frame-token";

describe("the design window's key", () => {
  it("draws exactly the change it was minted for", async () => {
    process.env.SESSION_SECRET = "test-secret";
    const token = await frameToken("customer-a", "proposal-1");
    await expect(frameAllowed("customer-a", "proposal-1", token)).resolves.toBe(true);
    await expect(frameAllowed("customer-b", "proposal-1", token)).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-2", token)).resolves.toBe(false);
  });

  it("mints a short-lived capability, not a session-long credential", async () => {
    process.env.SESSION_SECRET = "test-secret";
    const token = await frameToken("customer-a", "proposal-1");
    const remaining = Number(token.split(".")[0]) - Date.now();
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(15 * 60_000);
  });

  it("refuses a token that was edited or has expired", async () => {
    process.env.SESSION_SECRET = "test-secret";
    const token = await frameToken("customer-a", "proposal-1");
    await expect(frameAllowed("customer-a", "proposal-1", token.replace(/\d{13}/, "1"))).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-1", null)).resolves.toBe(false);
    const expired = `${Date.now() - 1000}.${token.split(".")[1]}`;
    await expect(frameAllowed("customer-a", "proposal-1", expired)).resolves.toBe(false);
  });

  it("lets a freshly minted token open the same change and nothing more, so a refresh widens nothing", async () => {
    process.env.SESSION_SECRET = "test-secret";
    // Re-minting for the same change is what the editor does on every poll: the new key must open
    // exactly the change the old one did, and no other customer's or proposal's document.
    const refreshed = await frameToken("customer-a", "proposal-1");
    await expect(frameAllowed("customer-a", "proposal-1", refreshed)).resolves.toBe(true);
    await expect(frameAllowed("customer-b", "proposal-1", refreshed)).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-2", refreshed)).resolves.toBe(false);
  });

  it("binds the exact stored review id, so a token minted for one review cannot fetch another", async () => {
    process.env.SESSION_SECRET = "test-secret";
    const tokenA = await frameToken("customer-a", "proposal-1", "review-a");
    await expect(frameAllowed("customer-a", "proposal-1", tokenA, "review-a")).resolves.toBe(true);
    await expect(frameAllowed("customer-a", "proposal-1", tokenA, "review-b")).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-1", tokenA, null)).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-1", tokenA)).resolves.toBe(false);
    const noReview = await frameToken("customer-a", "proposal-1");
    await expect(frameAllowed("customer-a", "proposal-1", noReview)).resolves.toBe(true);
    await expect(frameAllowed("customer-a", "proposal-1", noReview, "review-a")).resolves.toBe(false);
  });
});
