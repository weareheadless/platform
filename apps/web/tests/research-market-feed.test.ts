import { afterEach, describe, expect, it, vi } from "vitest";

import { findingInstructionFor } from "@/lib/research-instruction";
import { listResearchFindings, parseFinding } from "@/lib/research";

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => (name === "CRAWLSEO_URL" ? "https://crawlseo.test/crawlseo" : "platform-token"),
}));

vi.mock("@/lib/cache", () => ({
  cached: async (_key: string, _ttl: number, load: () => Promise<unknown>) => load(),
}));

afterEach(() => vi.unstubAllGlobals());

describe("market research findings", () => {
  it("reads the market window, parses its extra fields, news and dated sources, and requests by exact id", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({
        total: 2,
        nextCursor: null,
        items: [
          {
            id: "finding-1",
            runId: "run-1",
            type: "POSITIONING_GAP",
            theme: "Buyers compare methods",
            summary: "The site does not explain the process.",
            primaryQuery: null,
            confidence: null,
            sentiment: null,
            urgency: null,
            suggestedActionKind: null,
            implication: "Explain how the work is done.",
            lens: "offer",
            runCompletedAt: "2026-12-08T22:45:55.363Z",
            opportunityId: "opp-1",
            verification: { status: "contradicted", reason: "The page already does." },
            createdAt: "2026-12-08T22:36:15.897Z",
            sources: [
              { provider: "news", url: "javascript:alert(1)", title: "Bad", excerpt: null, publishedAt: null },
              { provider: "news", url: "https://news.example/a", title: "Good", excerpt: "Excerpt", publishedAt: "2026-12-01T00:00:00Z" },
            ],
          },
          {
            id: "news-1",
            runId: "run-1",
            type: "NEWS",
            theme: "New rules",
            summary: "A regulation changed.",
            confidence: null,
            createdAt: null,
            sources: [],
          },
        ],
      }), { status: 200 });
    });

    const list = await listResearchFindings("site-1", { market: true, id: "news-1", limit: 60 });
    const url = new URL(urls[0]!);
    expect(url.searchParams.get("market")).toBe("1");
    expect(url.searchParams.get("id")).toBe("news-1");
    expect(url.searchParams.get("limit")).toBe("60");

    expect(list.items[0]).toMatchObject({
      implication: "Explain how the work is done.",
      lens: "offer",
      runCompletedAt: "2026-12-08T22:45:55.363Z",
      opportunityId: "opp-1",
      verification: { status: "contradicted", reason: "The page already does." },
      confidence: null,
    });
    expect(list.items[0]?.sources).toEqual([
      {
        provider: "news",
        url: "https://news.example/a",
        title: "Good",
        excerpt: "Excerpt",
        publishedAt: "2026-12-01T00:00:00Z",
      },
    ]);
    expect(list.items[1]?.type).toBe("NEWS");
    expect(list.items[1]?.confidence).toBeNull();
  });

  it("never cites an unsafe source URL in an article brief", () => {
    const item = parseFinding({
      id: "f1",
      theme: "A theme",
      summary: "A summary",
      sources: [
        { url: "javascript:alert(1)", title: "Bad" },
        { url: "https://safe.example/a", title: "Safe" },
      ],
    })!;
    const brief = findingInstructionFor(item);
    expect(brief).toContain("https://safe.example/a");
    expect(brief).not.toContain("javascript:");
  });
});
