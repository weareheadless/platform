import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { category, matches, weeklyBrief } from "@/lib/market";
import type { ResearchFinding } from "@/lib/research";
import { MarketResearch } from "@/components/market-research";

vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({ marketRatingAction: vi.fn(), writeFindingAction: vi.fn() }));
vi.mock("@/app/c/[customerId]/updates/actions", () => ({ olderResearch: vi.fn() }));
vi.mock("@/components/research-edit", () => ({ ResearchEdit: () => <button>Update website</button> }));

const now = Date.parse("2026-12-15T12:00Z");
const finding: ResearchFinding = {
  id: "first", runId: "one", theme: "Shipping delays", type: "CONCERN", primaryQuery: null,
  summary: "Buyers ask about holiday delivery.", implication: "Explain the cutoff before checkout.",
  confidence: 74, sentiment: null, urgency: null, suggestedActionKind: null,
  createdAt: "2026-12-14T03:00Z", opportunityId: "idea-2",
  sources: [{ provider: "Press", title: "Delivery survey", excerpt: null, url: "https://example.org/", publishedAt: "2026-11-01" }],
};

describe("market research", () => {
  it("distinguishes a new finding from old news, repeated findings and undated headlines", () => {
    const headline = { ...finding, type: "NEWS", theme: "Old headline" };
    const repeated = { ...finding, theme: "Rates" };
    expect(weeklyBrief([headline, { ...headline, sources: [] }, repeated, finding, finding,
      { ...repeated, theme: " rates ", createdAt: "2026-10-01" }], now)).toEqual([finding]);
  });

  it("keeps business concerns visible alongside their linked opportunities until dismissed", () => {
    expect(category(finding)).toBe("Customers");
    expect(matches(finding, "Opportunities")).toBe(true);
    expect(matches(finding, "Saved", "relevant")).toBe(true);
    expect(matches(finding, "Customers", "ignored")).toBe(false);
    expect(matches(finding, "Dismissed", "ignored")).toBe(true);
  });

  it("shows the source date, implication and direct opportunity; avoids acting on a contradicted claim", () => {
    const render = (item: ResearchFinding) => renderToStaticMarkup(<MarketResearch customerId="account" siteId="site"
      now={now} first={{ items: [item], total: 1, nextCursor: null, notConfigured: false, failed: false }}
      ratings={[]} writeFailed={false} />);
    const html = render(finding);
    expect(html).toContain("Explain the cutoff");
    expect(html).toContain("Nov 1, 2026");
    expect(html).toContain("/c/account/opportunities/idea-2?marketingSite=site");
    expect(html).toContain("Draft article");
    const disputed = render({ ...finding, verification: { status: "contradicted", reason: "Present" } });
    expect(disputed).not.toContain("Update website");
    expect(disputed).not.toContain("Draft article");
    expect(disputed).toContain("Ask");
  });
});
