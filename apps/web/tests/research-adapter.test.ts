import { afterEach, describe, expect, it, vi } from "vitest";

import { assembleFeed, type FeedEntry } from "@/lib/feed";
import { listResearchFindings } from "@/lib/research";

/**
 * The adapter, against the exact body CrawlSEO now serves.
 *
 * The endpoint was missing for so long that the only thing ever tested was "an empty list renders
 * an empty state". This fixes the shape in a test: a finding keeps its theme, its search, its
 * confidence and the sources it was read from, and the feed entry built from it can be rated and
 * written about.
 */

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => (name === "CRAWLSEO_URL" ? "https://crawlseo.test/crawlseo" : "platform-token"),
}));

vi.mock("@/lib/cache", () => ({
  cached: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
}));

/** One page of the live response, as CrawlSEO answers it (fields verbatim). */
const body = {
  siteId: "cmx0ppf6d00mhoytsoslsbmd0",
  domain: "weareheadless.com",
  total: 26,
  nextCursor: "b2Zmc2V0OjE=",
  items: [
    {
      id: "cmxfa3fdl1exioy9fvjrsjfba",
      runId: "cmxf3nifo0uy7oyd0nx20ncmg",
      type: "POSITIONING_GAP",
      theme: "Market is naming AI-run site operations; the site's method page is framed as SEO detectors",
      primaryQuery: "AI website management",
      summary: "Vendors are packaging AI-run site operations as a category.",
      confidence: 1,
      sentiment: null,
      urgency: null,
      suggestedActionKind: "add_section",
      runTitle: "Scheduled market research — weekly:2026-12-07",
      runCompletedAt: "2026-12-08T22:45:55.363Z",
      createdAt: "2026-12-08T22:36:15.897Z",
      sources: [
        { provider: "google_news_rss", url: "https://news.example/ai-native", title: "AI Native by Design", excerpt: "Lessons learned", publishedAt: null },
      ],
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("research findings, as the engine serves them", () => {
  it("keeps the finding's own words, its search and the page it was read from", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));
    const list = await listResearchFindings("cmx0ppf6d00mhoytsoslsbmd0", { limit: 3 });

    expect(list.notConfigured).toBe(false);
    expect(list.total).toBe(26);
    expect(list.nextCursor).toBe("b2Zmc2V0OjE=");
    expect(list.items[0]).toMatchObject({
      id: "cmxfa3fdl1exioy9fvjrsjfba",
      type: "POSITIONING_GAP",
      primaryQuery: "AI website management",
      suggestedActionKind: "add_section",
    });
    expect(list.items[0]?.sources).toEqual([
      { provider: "google_news_rss", url: "https://news.example/ai-native", title: "AI Native by Design", excerpt: "Lessons learned", publishedAt: null },
    ]);
  });

  it("builds a feed entry the owner can judge and act on", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status: 200 }));
    const list = await listResearchFindings("cmx0ppf6d00mhoytsoslsbmd0");
    const entries = assembleFeed({
      customerId: "customer-a",
      siteId: "site-a",
      items: [],
      opportunities: [],
      briefs: [],
      research: list.items,
      ratings: [],
      messages: [],
      publishes: [],
    });
    const entry = entries.find((candidate: FeedEntry) => candidate.source === "research")!;
    expect(entry.title).toContain("AI-run site operations");
    expect(entry.preview.query).toBe("AI website management");
    expect(entry.preview.sources?.[0]?.url).toBe("https://news.example/ai-native");
    expect(entry.rating).toMatchObject({ findingId: "cmxfa3fdl1exioy9fvjrsjfba", rating: null });
  });

  it("says it is not connected when the engine answers 404, rather than pretending it was read", async () => {
    vi.stubGlobal("fetch", async () => new Response("Not found", { status: 404 }));
    const list = await listResearchFindings("cmx0ppf6d00mhoytsoslsbmd0");
    expect(list).toMatchObject({ total: 0, items: [], notConfigured: true, failed: false });
  });

  it("says the engine failed, rather than that research is not configured", async () => {
    // An outage is not a configuration fact: "not connected yet" would hide it.
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    const list = await listResearchFindings("cmx0ppf6d00mhoytsoslsbmd0");
    expect(list).toMatchObject({ total: 0, items: [], notConfigured: false, failed: true });
  });
});
