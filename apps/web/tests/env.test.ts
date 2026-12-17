import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
  fails: false,
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => {
    if (state.fails) throw new Error("no context");
    return { env: state.env };
  },
}));

import { config, requireSetting, secretSetting, setting } from "../src/lib/env";

describe("env accessor", () => {
  const previous = process.env.TEST_ENV_SECRET;

  beforeEach(() => {
    state.env = {};
    state.fails = false;
    delete process.env.TEST_ENV_SECRET;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.TEST_ENV_SECRET;
    else process.env.TEST_ENV_SECRET = previous;
  });

  it("reads a classic Worker secret string from the binding context", async () => {
    state.env.TEST_ENV_SECRET = "classic-secret";
    await expect(setting("TEST_ENV_SECRET")).resolves.toBe("classic-secret");
    await expect(requireSetting("TEST_ENV_SECRET")).resolves.toBe("classic-secret");
  });

  it("resolves a Secrets Store binding through get()", async () => {
    const get = vi.fn(async () => "store-secret");
    state.env.TEST_ENV_SECRET = { get };
    await expect(setting("TEST_ENV_SECRET")).resolves.toBe("store-secret");
    expect(get).toHaveBeenCalledTimes(1);
    await expect(secretSetting("TEST_ENV_SECRET")).resolves.toBe("store-secret");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("prefers a present Secrets Store binding over a classic secret and process.env", async () => {
    process.env.TEST_ENV_SECRET = "old-process-env";
    state.env.TEST_ENV_SECRET = { get: async () => "store-secret" };
    await expect(setting("TEST_ENV_SECRET")).resolves.toBe("store-secret");
  });

  it("falls back to process.env off a Worker or in tests", async () => {
    process.env.TEST_ENV_SECRET = "env-fallback";
    state.fails = true;
    await expect(setting("TEST_ENV_SECRET")).resolves.toBe("env-fallback");
  });

  it("returns undefined for an unset binding and throws through requireSetting", async () => {
    state.env.TEST_ENV_SECRET = { get: async () => undefined };
    await expect(setting("TEST_ENV_SECRET")).resolves.toBeUndefined();
    await expect(requireSetting("TEST_ENV_SECRET")).rejects.toThrow(/not configured/);
  });

  it("exposes the binding context map for vars and bindings alike", async () => {
    state.env.VAR = "plain";
    state.env.BINDING = { get: async () => "from-store" };
    await expect(config()).resolves.toEqual({ VAR: "plain", BINDING: state.env.BINDING });
  });
});
