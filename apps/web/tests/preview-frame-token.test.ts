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

  it("refuses a token that was edited or has expired", async () => {
    process.env.SESSION_SECRET = "test-secret";
    const token = await frameToken("customer-a", "proposal-1");
    await expect(frameAllowed("customer-a", "proposal-1", token.replace(/\d{13}/, "1"))).resolves.toBe(false);
    await expect(frameAllowed("customer-a", "proposal-1", null)).resolves.toBe(false);
    const expired = `${Date.now() - 1000}.${token.split(".")[1]}`;
    await expect(frameAllowed("customer-a", "proposal-1", expired)).resolves.toBe(false);
  });
});
