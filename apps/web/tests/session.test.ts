import { describe, expect, it } from "vitest";

import { canSee, createSessionValue, verifySessionValue } from "@/lib/session";

const secret = "test-secret-that-is-long-enough-for-hmac";

describe("sessions", () => {
  it("round-trips an operator session and rejects a tampered payload", async () => {
    const value = await createSessionValue({ sub: "operator", role: "operator" }, secret);
    const session = await verifySessionValue(value, secret);
    expect(session?.role).toBe("operator");

    const [body] = value.split(".");
    const forged = `${body}.${"A".repeat(43)}`;
    expect(await verifySessionValue(forged, secret)).toBeNull();
    expect(await verifySessionValue(value, "another-secret")).toBeNull();
  });

  it("refuses an expired session", async () => {
    const value = await createSessionValue({ sub: "operator", role: "operator" }, secret);
    const realNow = Date.now;
    Date.now = () => realNow() + 13 * 60 * 60 * 1000;
    try {
      expect(await verifySessionValue(value, secret)).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});

describe("access", () => {
  it("lets the operator see every customer and a customer see only their own", () => {
    expect(canSee({ sub: "operator", role: "operator", exp: 0 }, "atelier-harmonie")).toBe(true);
    expect(canSee({ sub: "operator", role: "operator", exp: 0 }, "all")).toBe(true);
    expect(canSee({ sub: "u1", role: "customer", customerId: "casamigo", exp: 0 }, "casamigo")).toBe(true);
    expect(canSee({ sub: "u1", role: "customer", customerId: "casamigo", exp: 0 }, "oceanicvibes")).toBe(false);
    expect(canSee({ sub: "u1", role: "customer", customerId: "casamigo", exp: 0 }, "all")).toBe(false);
  });
});
