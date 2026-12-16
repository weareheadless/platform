import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config";

afterEach(() => {
  vi.unstubAllEnvs();
});

function requiredEnv() {
  vi.stubEnv("INGEST_URL", "https://worker.test/api/ingest/runs");
  vi.stubEnv("INGEST_TOKEN", "ingest-fake");
}

describe("collector CrawlSEO caller token", () => {
  it("prefers COLLECTOR_CRAWLSEO_TOKEN", () => {
    requiredEnv();
    vi.stubEnv("COLLECTOR_CRAWLSEO_TOKEN", "collector-token-fake");
    vi.stubEnv("PLATFORM_INTERNAL_TOKEN", "legacy-platform-fake");
    expect(loadConfig([]).crawlseoToken).toBe("collector-token-fake");
  });

  it("falls back to PLATFORM_INTERNAL_TOKEN while COLLECTOR_CRAWLSEO_TOKEN is unset", () => {
    requiredEnv();
    vi.stubEnv("COLLECTOR_CRAWLSEO_TOKEN", "");
    vi.stubEnv("PLATFORM_INTERNAL_TOKEN", "legacy-platform-fake");
    expect(loadConfig([]).crawlseoToken).toBe("legacy-platform-fake");
  });

  it("is empty when neither name is set", () => {
    requiredEnv();
    vi.stubEnv("COLLECTOR_CRAWLSEO_TOKEN", "");
    vi.stubEnv("PLATFORM_INTERNAL_TOKEN", "");
    expect(loadConfig([]).crawlseoToken).toBe("");
  });
});
