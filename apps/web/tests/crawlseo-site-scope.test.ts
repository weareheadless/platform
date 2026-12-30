import { afterEach, describe, expect, it, vi } from "vitest";

import { listOpportunities, readBrief } from "@/lib/crawlseo";

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => (name === "CRAWLSEO_URL" ? "https://crawlseo.test" : "platform-token"),
}));

vi.mock("@/lib/cache", () => ({
  cached: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
}));

afterEach(() => vi.unstubAllGlobals());

describe("CrawlSEO site-scoped opportunity reads", () => {
  it("carries the trusted site ref in opportunity list and brief requests", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
    });

    await listOpportunities("platform:tenant-a", {
      siteId: "platform:tenant-a:site-a",
      status: "detected",
    });
    await readBrief("platform:tenant-a", "opportunity/one", "platform:tenant-a:site-a");

    expect(urls).toEqual([
      "https://crawlseo.test/api/internal/platform/projects/platform%3Atenant-a/opportunities?siteId=platform%3Atenant-a%3Asite-a&status=detected&limit=25",
      "https://crawlseo.test/api/internal/platform/projects/platform%3Atenant-a/opportunities/opportunity%2Fone/brief?siteId=platform%3Atenant-a%3Asite-a",
    ]);
  });
});
