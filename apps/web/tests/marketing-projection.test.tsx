import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketingBrief } from "@/components/marketing/MarketingBrief";
import type { MarketingContext } from "@/components/marketing/MarketingParts";
import { DeliveryView, InvestigationsView, ResultsView, StrategyView } from "@/components/marketing/MarketingViews";
import type { ContentJobListItem } from "@/lib/content-jobs";
import type { FeedEntry } from "@/lib/feed";
import type { MarketingWorkspaceData } from "@/lib/marketing-load";
import { priorities } from "@/lib/marketing-priorities";
import {
  evidenceFor, isFailedWork, marketingViewHref, newsletterDecisions, readMarketingLocation, researchCollection, reviewState,
  safeExternalUrl,
} from "@/lib/marketing-projection";
import type { ResearchFinding, ResearchList } from "@/lib/research";

const ctx: MarketingContext = { customerId: "a", siteId: "s", siteName: "Site", base: "/c/a", returnScope: "?marketingSite=s", questions: [], owner: false };
const newsletter = { id: "nl", title: "Pick this week’s newsletter", why: "Two drafts are ready.", what: "Nothing is sent until you send it in HubSpot.",
  at: "2026-12-28T09:00:00Z", needsYou: true,
  newsletter: { options: [{ label: "A", subject: "Winter hours", previewText: null }, { label: "B", subject: "New menu", previewText: "Try it" }] } } as unknown as FeedEntry;
const failed = { id: "j1", subject: "Weekly article", contentKind: "article", latestOutcome: "failed", latestAt: "2026-12-29T06:00:00Z",
  latestReasonCode: "readback_failed", state: "active", nextDueAt: null, delivery: "draft" } as unknown as ContentJobListItem;
const finding = (patch: Partial<ResearchFinding> = {}): ResearchFinding => ({
  id: "f1", runId: "r", type: "market", theme: "Weekend demand", primaryQuery: null, summary: "Families search on Fridays.",
  confidence: null, sentiment: null, urgency: null, suggestedActionKind: null, createdAt: "2026-12-20T00:00:00Z",
  runCompletedAt: "2026-12-21T00:00:00Z",
  sources: [{ provider: "web", url: "https://news.example/a", title: "Local paper", excerpt: null, publishedAt: "2026-10-02T00:00:00Z" },
    { provider: null, url: "ftp://x", title: null, excerpt: null }], ...patch,
});
const researchList = (items: ResearchFinding[]): ResearchList => ({ total: 9, items, nextCursor: null, notConfigured: false, failed: false }) as ResearchList;
const workspace = (patch: Partial<MarketingWorkspaceData> = {}): MarketingWorkspaceData => ({
  review: reviewState("unconnected"), jobs: [failed], newsletters: newsletterDecisions([newsletter]),
  research: researchList([finding()]), search: undefined, impact: undefined, ...patch,
});
const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe("location", () => {
  it("keeps the site on every view and falls back to the briefing", () => {
    expect(marketingViewHref("a", "s")).toBe("/c/a/marketing?siteId=s");
    expect(marketingViewHref("a", "s", "investigations", { role: "search" })).toBe("/c/a/marketing?siteId=s&view=investigations&role=search");
    expect(readMarketingLocation({ view: "nope" })).toEqual({ view: "brief", role: null, item: null });
    expect(readMarketingLocation({ view: "opportunities", item: "x", role: "y" })).toEqual({ view: "opportunities", role: null, item: "x" });
  });
});

describe("projection", () => {
  it("states each review state without claiming no review exists", () => {
    for (const read of ["unavailable", "unconnected", null] as const) expect(reviewState(read).line).not.toMatch(/no review exists|hasn’t been assessed/i);
    expect(reviewState("unavailable").kind).toBe("unavailable");
    const failedReview = priorities.parse({ status: "failed", planRevision: 1, items: [], questions: [] });
    expect(reviewState(failedReview).line).toContain("didn’t finish");
  });

  it("allows only http(s) links without credentials", () => {
    expect(safeExternalUrl("https://a.example/x")).toBe("https://a.example/x");
    for (const bad of ["javascript:alert(1)", "https://u:p@a.example", "data:text/html,x", "//a.example", "", null]) expect(safeExternalUrl(bad)).toBeNull();
  });

  it("joins evidence on the exact cycle and source and keeps missing originals explicit", () => {
    const review = priorities.parse({ status: "reviewed", planRevision: 1, items: [], questions: [],
      evidence: [{ cycle: "w", source: "pages:1", label: "Home", date: "not a date" }] });
    expect(evidenceFor(review, "w", ["pages:1", "pages:2", "context"])).toEqual([
      { key: "0", kind: "Site pages", label: "Home", url: null, date: null },
      { key: "1", kind: "Site pages", label: null, url: null, date: null },
    ]);
    expect(evidenceFor(review, "x", ["pages:1"])[0]!.label).toBeNull();
    expect(evidenceFor(review, null, ["pages:1"])[0]!.label).toBeNull();
  });

  it("takes only waiting newsletter decisions and failed work", () => {
    expect(newsletterDecisions([newsletter, { ...newsletter, id: "sent", needsYou: false }, { ...newsletter, id: "post", newsletter: undefined } as FeedEntry]).map((d) => d.id)).toEqual(["nl"]);
    expect(["failed", "missed", "delivery_unknown"].every((o) => isFailedWork({ ...failed, latestOutcome: o } as ContentJobListItem))).toBe(true);
    expect(isFailedWork({ ...failed, latestOutcome: "succeeded" })).toBe(false);
  });

  it("keeps the research collection date apart and unavailable apart from empty", () => {
    expect(researchCollection(null).state).toBe("unavailable");
    expect(researchCollection({ ...researchList([]), notConfigured: true }).state).toBe("unconnected");
    expect(researchCollection(researchList([finding(), finding({ id: "f2", runCompletedAt: null, createdAt: "2026-12-25T00:00:00Z" })])).latest).toBe("2026-12-25T00:00:00Z");
  });
});

describe("views", () => {
  it("briefing puts the decision, the failure and research status first, with Compare drafts going to the feed", () => {
    const out = html(<MarketingBrief ctx={ctx} data={workspace()} />);
    const first = out.split('class="mk-path"')[0]!;
    expect(first).toContain("Compare drafts");
    expect(first).toContain('href="/c/a/site/s?filter=needs#ow-decision"');
    expect(first).toContain("Weekly article · Failed on 29 Dec 2026");
    expect(first).toContain("could not be read back");
    expect(first).toContain('href="/c/a/jobs/j1?marketingSite=s"');
    expect(first).toContain("Research collected 21 Dec 2026");
    expect(out).not.toMatch(/>Send<|Approve/);
    expect(out).toContain("Not connected");
  });

  it("says unavailable, never zero, when records can't be read", () => {
    const out = html(<MarketingBrief ctx={{ ...ctx, questions: null }} data={workspace({ jobs: null, newsletters: null, research: null, review: reviewState("unavailable") })} />);
    expect(out).toContain("couldn’t be checked");
    expect(out).toContain("Work status is unavailable");
    expect(out).toContain("Research is unavailable");
    expect(out).toContain("Unknown");
    expect(out).not.toMatch(/>0 /);
  });

  it("shows recorded running work and supported findings in the briefing with deep links", () => {
    const review = priorities.parse({
      status: "reviewed", planRevision: 0, items: [], questions: [],
      investigations: [{ role: "analytics", findings: [{
        observation: "More visitors reach the contact page at weekends.",
        implication: "Check if more of those visits become enquiries.",
        uncertainty: "Form coverage is incomplete.",
        sources: ["analytics:1"],
      }] }],
    });
    const running: ContentJobListItem = { ...failed, id: "running-job", subject: "January newsletter", latestOutcome: "running", latestReasonCode: "editorial_queued" };
    const out = html(<MarketingBrief ctx={ctx} data={workspace({ jobs: [failed, running], review: reviewState(review) })} />);
    const first = out.split('class="mk-path"')[0]!;
    expect(first).toContain('id="mk-work-title">Work underway');
    expect(first).toContain('href="/c/a/jobs/running-job?marketingSite=s"');
    expect(first).toContain("Waiting in Editorial");
    expect(first).toContain("More visitors reach the contact page at weekends.");
    expect(first).toContain('href="/c/a/marketing?siteId=s&amp;view=investigations&amp;role=analytics#finding-1"');
    expect(first).toContain('href="/c/a/marketing?siteId=s&amp;view=results"');
    expect(first).not.toContain("No running attempts");
  });

  it("keeps collected research apart from specialist reports, with source dates and safe links", () => {
    const out = html(<InvestigationsView ctx={ctx} data={workspace()} role={null} />);
    expect(out).toContain("These aren’t the team’s specialist findings");
    expect(out).toContain("collected <time");
    expect(out).toContain("Source date <time");
    expect(out).toContain("2 Oct 2026");
    expect(out).toContain('href="https://news.example/a"');
    expect(out).not.toContain("ftp://");
    expect(out).toContain("Source date not recorded");
    expect(out).toContain("Showing the newest 1 of 9");
  });

  it("does not present the business profile as a strategy", () => {
    const out = html(<StrategyView ctx={ctx} data={workspace()} />);
    expect(out).toContain("isn’t a strategy");
    expect(out).toContain("/c/a/settings?siteId=s");
  });

  it("delivery sends the newsletter choice to the feed and lists work", () => {
    const out = html(<DeliveryView ctx={ctx} data={workspace()} />);
    expect(out).toContain("Nothing is sent from Marketing");
    expect(out).toContain("Winter hours");
    expect(out).toContain("Weekly article");
  });

  it("results show a missing value as not recorded and state attribution is unestablished", () => {
    const period = (value: number | null) => ({ start: "2026-10-01T00:00:00Z", end: "2026-10-31T00:00:00Z", value });
    const review = priorities.parse({ status: "reviewed", planRevision: 1, items: [], questions: [], outcomes: [{
      baseline: { data: { metric: "bookings", unit: "bookings", before: period(4), comparisonLimits: "Same month last year." } },
      observation: { data: { after: period(null) } }, delivery: { data: { verifiedAt: "2026-11-01T00:00:00Z" } },
      causalAttribution: "unestablished" }] });
    const out = html(<ResultsView ctx={ctx} data={workspace({ review: reviewState(review) })} />);
    expect(out).toContain("Not recorded");
    expect(out).toContain("don’t prove the work caused");
    expect(out).toContain("Same month last year.");
    expect(out).toContain('href="/c/a/analytics?siteId=s"');
  });
});
