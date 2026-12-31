import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { FeedView } from "../src/components/feed";
import { StudioShell } from "../src/components/studio-shell";
import { WorkspaceContext, scopeLine } from "../src/components/workspace-context";
import { SectionNav } from "../src/components/section-nav";
import type { FeedEntry } from "../src/lib/feed";

const route = vi.hoisted(() => ({ pathname: "/c/fixture-account/site/fixture-site", query: "" as string | undefined }));
vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({
  rateFindingAction: vi.fn(),
  writeFindingAction: vi.fn(),
  writeTopicAction: vi.fn(),
}));
vi.mock("@/components/advanced-toggle", () => ({ AdvancedToggle: () => <button>Advanced data</button> }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams(route.query ?? ""),
}));

const decision: FeedEntry = {
  id: "fixture-decision", source: "item", at: "2026-12-07T12:00:00Z",
  needsYou: true, impact: 1, filters: ["all", "needs"],
  title: "Your new service page is ready.",
  eyebrow: "Website · Ready · Yesterday",
  why: "The draft answers the questions customers ask before booking.",
  what: "Review the changes before publishing.",
  preview: { kind: "page-change", after: "A clearer introduction, service details and a direct booking link." },
  actions: [{ label: "Review changes", href: "/review", variant: "primary" }],
  advanced: [],
};
const activity: FeedEntry = {
  ...decision, id: "fixture-activity", needsYou: false, source: "publish",
  title: "The contact page was updated.", why: null, what: null,
  preview: { kind: "publish" }, actions: [],
};

function feed(pinned: FeedEntry[] = []) {
  return <FeedView customerId="fixture-account" siteId="fixture-site"
    basePath="/c/fixture-account/feed" filter="all" pinned={pinned}
    stream={[activity]} needsCount={pinned.length}
    matters={{ matters: [], ignored: [] }} advanced={false}
    researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={0} board={null} pulse={null} />;
}

describe("owner workspace design", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    route.pathname = "/c/fixture-account/site/fixture-site";
    route.query = "";
  });
  it("keeps real actions without brochure headings or duplicated labels", () => {    const html = renderToStaticMarkup(feed([decision]));
    expect(html).toContain("Review change");
    expect(html).toContain("Your new service page is ready.");
    expect(html).toContain("decision-hero");
    expect(html).not.toContain("Your website</");
    expect(html).not.toContain("A place to make it yours");
    expect(html).not.toContain("For a closer look");
  });
  it("opens with one decision card, not a paper panel or a rating form", () => {
    const html = renderToStaticMarkup(feed([decision]));
    expect(html).not.toContain("feed-pinned");
    expect(html).not.toContain("today-pulse");
    expect(html).not.toContain("pulse-card");
    expect(html).not.toContain("rate-q");
    expect(html.match(/class="decision-hero"/g)).toHaveLength(1);
    expect(html).toContain("pulse-bar");
  });
  it("keeps four decisions to a hero and three rows, and names the rest", () => {
    const more = ["b", "c", "d"].map((id) => ({ ...decision, id, title: `Decision ${id}` }));
    const html = renderToStaticMarkup(feed([decision, ...more]));
    expect(html.match(/class="decision-row"/g)).toHaveLength(3);
    const extra = ["e", "f"].map((id) => ({ ...decision, id, title: `Decision ${id}` }));
    const crowded = renderToStaticMarkup(feed([decision, ...more, ...extra]));
    expect(crowded.match(/class="decision-row"/g)).toHaveLength(3);
    expect(crowded).toContain("All 6 waiting");
  });
  it("uses in-place details for decisions and activity, with actions outside summaries", () => {
    const next = { ...decision, id: "second", title: "A second decision", why: "A separate reason.", what: "Check the wording." };
    const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId="fixture-site"
      basePath="/c/fixture-account/feed" filter="all" pinned={[decision, next]}
      stream={[activity]} needsCount={2} matters={{ matters: [], ignored: [] }} advanced={false}
      researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={0} board={null} pulse={null} />);
    expect(html.match(/<details class="decision-hero"/g)).toHaveLength(1);
    expect(html.match(/<details class="decision-row"/g)).toHaveLength(1);
    const hero = html.slice(html.indexOf('<details class="decision-hero"'), html.indexOf("</details>"));
    expect(hero).toContain("<summary>");
    expect(hero).toContain("entry-expansion");
    // The action is not inside the summary (a click opens the body, it does not navigate), and it
    // sits on the panel floor outside the details so the decision can still be taken at rest.
    expect(hero).not.toContain("Review changes");
    const heroPanel = html.slice(html.indexOf('aria-label="One decision"'), html.indexOf("</section>", html.indexOf('aria-label="One decision"')));
    expect(heroPanel.indexOf("Review changes")).toBeGreaterThan(heroPanel.indexOf("</details>"));
    expect(html).toContain('<details class="activity-row">');
    const summary = hero.slice(hero.indexOf("<summary>"), hero.indexOf("</summary>"));
    expect(summary).not.toContain('href="/review"');
  });
  it("keeps the expanded body in server markup, frames post media, and retains all four number links", () => {
    const finding: FeedEntry = {
      ...decision, id: "research-evidence", source: "research", needsYou: false,
      title: "Research theme", why: "A concern · 3 sources.",
      preview: { kind: "research", title: "Research theme", lines: "A three-line summary is available as content.", query: "delivery",
        sources: [{ title: "Read source", url: "https://example.test/" + "long-path-".repeat(10), provider: "web_search" }] },
      actions: [], advanced: [],
    };
    const post = {
      id: "published-post", customerId: "fixture-account", customerName: null, laneId: "social", kind: "social", state: "published",
      title: "Published picture", body: "Post body", mediaUrl: "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E",
      mediaKind: "image", linkUrl: null, linkStatus: null, linkLocation: null, actionUrl: null, reason: null,
      channel: null, locale: null, happenedAt: null, notes: [],
    };
    const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId="fixture-site"
      basePath="/c/fixture-account/feed" filter="all" pinned={[decision]} stream={[finding, activity]}
      needsCount={1} matters={{ matters: [], ignored: [] }} advanced={false} researchNotConfigured={false}
      crawlseoError={null} briefsSkipped={0} items={[post]} publishedTotal={1}
      board={{ total: 1, ready: 1, byStatus: { detected: 1 }, byClass: {}, byType: {} }}
      pulse={{ clicks: 1, impressions: 10, sessions: 2, observed: null }} />);
    expect(html.match(/class="pulse-item"/g)).toHaveLength(4);
    expect(html).toContain('aria-label="This week in numbers"');
    expect(html).toContain('class="post-media"');
    expect(html).not.toContain("showcase-scrim");
    expect(html).toContain('<details class="showcase');
    expect(html).toContain('href="https://example.test/long-path-');
    expect(html).toContain('<details class="decision-hero"');
    expect(html).toContain('<div class="entry-expansion">');
    expect(html).toContain("A clearer introduction, service details and a direct booking link.");
    const summary = html.slice(html.indexOf('<details class="showcase'), html.indexOf("</summary>", html.indexOf('<details class="showcase')));
    expect(summary).not.toContain("<a ");
  });
  it("shows a missing measurement as absent, never as zero", () => {
    const html = renderToStaticMarkup(feed());
    expect(html.match(/pulse-value">—</g)).toHaveLength(3);
    expect(html).toContain('pulse-value">0</b><span class="pulse-label">published');
  });
  it("gives the empty decision state a useful action, not introductory copy", () => {
    const html = renderToStaticMarkup(feed());
    expect(html).toContain("Nothing waiting on you.");
    expect(html).toContain("Review SEO recommendations");
    expect(html).not.toContain("New decisions will appear here");
  });
  it("keeps missing search measurements distinct from recorded zero clicks", () => {
    const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId="fixture-site"
      basePath="/c/fixture-account/feed" filter="numbers" pinned={[]}
      stream={[{ ...activity, source: "numbers", preview: { kind: "numbers", clicks: 0, position: null } }]}
      needsCount={0} matters={{ matters: [], ignored: [] }} advanced={false}
      researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={0} board={null} pulse={null} />);
    expect(html).toContain("not recorded");
    expect(html).toContain("0 clicked");
    expect(html).not.toContain("seen 0 times");
  });
  it("shows what was researched, with the source, and the two ways to act on it", () => {
    const finding: FeedEntry = {
      ...decision,
      id: "fixture-research",
      source: "research",
      needsYou: false,
      title: "Delivery times worry people",
      eyebrow: "Research · A concern",
      why: "A concern · 72% confidence · 1 source.",
      what: "Tell us if it's relevant, and we'll chase it; if not, we'll stop.",
      preview: {
        kind: "research",
        title: "Delivery times worry people",
        lines: "Several people asked how long delivery takes.",
        query: "delivery playa del carmen",
        sources: [{ title: "How long is delivery?", url: "https://reddit.example/1", provider: "reddit" }],
      },
      actions: [],
      rating: { findingId: "find-1", rating: null, reason: null },
      advanced: [],
    };
    const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId="fixture-site"
      basePath="/c/fixture-account/site/fixture-site" filter="research" pinned={[]}
      stream={[finding]} needsCount={0} matters={{ matters: [], ignored: [] }} advanced={false}
      researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={0} board={null} pulse={null} />);
    // Research is a place she can get to by clicking, not only by knowing the query string.
    expect(html).toContain('href="/c/fixture-account/site/fixture-site?filter=research"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Is this useful to you?");
    expect(html).toContain("Write about this");
    expect(html).toContain("Have a topic or a news story we should write about?");
    expect(html).toContain("How long is delivery?");
    expect(html).toContain("https://reddit.example/1");
    expect(html).toContain("delivery playa del carmen");
    // A draft is what the button makes; publishing is a different decision and is not claimed.
    expect(html).toContain("Nothing is published");
  });

  it("puts the numbers and the newest research in a rail beside the decisions, not in the history list", () => {
    const finding: FeedEntry = {
      ...decision,
      id: "fixture-rail-research",
      source: "research",
      needsYou: false,
      title: "Delivery times worry people",
      eyebrow: "Research · A concern",
      why: "A concern · 3 sources.",
      what: null,
      preview: {
        kind: "research",
        title: "Delivery times worry people",
        lines: "Several people asked how long delivery takes.",
        query: "delivery playa del carmen",
        sources: [
          { title: "How long is delivery?", url: "https://reddit.example/1", provider: "reddit" },
          { title: null, url: "https://reviews.example/2", provider: "trust_pilot" },
        ],
      },
      actions: [],
      advanced: [],
    };
    const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId="fixture-site"
      basePath="/c/fixture-account/site/fixture-site" filter="all" pinned={[decision]}
      stream={[finding, activity]} needsCount={1} counts={{ needs: 1, research: 26 }}
      matters={{ matters: [], ignored: [] }} advanced={false}
      researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={12}
      board={{ total: 9, ready: 4, byStatus: { detected: 3, accepted: 2 }, byClass: {}, byType: {} }}
      pulse={{ clicks: 128, impressions: 900, sessions: 402, observed: null }} />);

    // The rail is a landmark beside the decisions, and its numbers are the four PulseBar doors.
    expect(html).toContain("today-numbers");
    expect(html).toContain('aria-label="This week in numbers"');
    expect(html).toContain("At a glance");
    expect(html).toContain('<b class="pulse-value">5</b>');
    expect(html).toContain('<b class="pulse-value">128</b>');
    expect(html).toContain('<b class="pulse-value">402</b>');
    expect(html).toContain('<b class="pulse-value">12</b>');
    expect(html).toContain('href="/c/fixture-account/seo?marketingSite=fixture-site"');
    expect(html.match(/href="\/c\/fixture-account\/analytics\?siteId=fixture-site"/g)).toHaveLength(2);
    expect(html).toContain('href="/c/fixture-account/content?view=published&amp;marketingSite=fixture-site"');

    // The finding: theme and verdict open, the pages it was read from behind a real disclosure.
    expect(html).toContain("Delivery times worry people");
    expect(html).toContain("A concern · 3 sources.");
    const label = html.indexOf("What it was read from");
    expect(label).toBeGreaterThan(-1);
    const evidence = html.slice(html.lastIndexOf("<details", label), html.indexOf("</details>", label));
    expect(evidence).toContain("People search: “delivery playa del carmen”");
    expect(evidence).toContain("https://reddit.example/1");
    expect(evidence).toContain("How long is delivery?");
    // A source without a title is named by its provider, never by an id or a raw slug.
    expect(evidence).toContain("trust pilot");
    expect(html).toContain('href="/c/fixture-account/updates?kind=research&amp;siteId=fixture-site"');
    expect(html).toContain('href="/c/fixture-account/updates?kind=activity&amp;siteId=fixture-site"');
    expect(html).toContain("All research");

    // Twenty-six findings used to bury the history; research now belongs to its widget and tab.
    const history = html.slice(html.indexOf('id="activity-title"'));
    const historySection = history.slice(0, history.indexOf("</section>"));
    expect(historySection).toContain("The contact page was updated.");
    expect(historySection).not.toContain("Delivery times worry people");
    expect(html.match(/Delivery times worry people/g)).toHaveLength(1);
  });

  it.each([["site/a&b", "&amp;siteId=site%2Fa%26b"], [null, ""]] as const)(
    "keeps quiet Today archive links in scope with siteId %j", (siteId, suffix) => {
      const html = renderToStaticMarkup(<FeedView customerId="fixture-account" siteId={siteId}
        basePath="/c/fixture-account/feed" filter="all" pinned={[]} stream={[]} needsCount={0}
        matters={{ matters: [], ignored: [] }} advanced={false} researchNotConfigured={false}
        crawlseoError={null} briefsSkipped={0} items={[]} publishedTotal={0} board={null} pulse={null} />);
      for (const kind of ["activity", "research"]) {
        expect(html).toContain(`href="/c/fixture-account/updates?kind=${kind}${suffix}"`);
      }
    },
  );

  it("renders the front-site character mount without requiring browser APIs on the server", () => {
    const html = renderToStaticMarkup(<StudioShell><span>Navigation</span></StudioShell>);
    expect(html).toContain('data-studio-egg-frame="/brand/brand-mark-frame.png"');
    expect(html).toContain("Navigation");
  });
  it("combines business and site selection and exposes explicit mobile sections", () => {
    const html = renderToStaticMarkup(<>
      <WorkspaceContext customers={[{ id: "fixture-account", name: "Sample studio" }]} sites={[]} operator={false} fallbackCustomer="fixture-account" />
      <SectionNav fallbackCustomer="fixture-account" operator={false} />
    </>);
    expect(html).toContain("Sample studio");
    expect(html).toContain("Find a business or site");
    expect(html).toContain('aria-label="Mobile sections"');
    expect(html).not.toContain(">Activity</");
  });
  it("switches websites inside Analytics and keeps the reporting window", () => {
    route.pathname = "/c/fixture-account/analytics";
    route.query = "siteId=fixture-site&days=90";
    const html = renderToStaticMarkup(<WorkspaceContext
      customers={[{ id: "fixture-account", name: "First business" }, { id: "fixture-other", name: "Second business" }]}
      sites={[
        { id: "fixture-site", customer_id: "fixture-account", customer_name: "First business",
          name: "First site", url: "https://first.test", status: "ready", domain: "first.test" },
        { id: "fixture-other-site", customer_id: "fixture-other", customer_name: "Second business",
          name: "Second site", url: "https://second.test", status: "ready", domain: "second.test" },
      ]} operator fallbackCustomer="fixture-account" />);
    expect(html).toContain('href="/c/fixture-other/analytics?days=90"');
    expect(html).toContain('href="/c/fixture-other/analytics?siteId=fixture-other-site&amp;days=90"');
    expect(html).toContain('href="/c/fixture-account/analytics?siteId=fixture-site&amp;days=90" aria-current="page"');
    expect(html).not.toContain("/fixture-other/analytics?siteId=fixture-site");
    expect(html).not.toContain("/fixture-other/site/fixture-other-site");
  });
  it("does not combine another business's site into the current context", () => {
    // /c/A/site/B is a 404: the header and the current marker must not present it as a real place.
    route.pathname = "/c/fixture-account/site/fixture-foreign/leads";
    const foreign = {
      id: "fixture-foreign", customer_id: "fixture-other", customer_name: "Second business",
      name: "Foreign site", url: "https://foreign.test", status: "ready", domain: "foreign.test",
    };
    const html = renderToStaticMarkup(<WorkspaceContext
      customers={[{ id: "fixture-account", name: "First business" }, { id: "fixture-other", name: "Second business" }]}
      sites={[{ id: "fixture-site", customer_id: "fixture-account", customer_name: "First business",
        name: "First site", url: "https://first.test", status: "ready", domain: "first.test" }, foreign]}
      operator fallbackCustomer="fixture-account" />);
    expect(html).toContain('aria-label="Switch business or site. First business, All websites"');
    expect(html).not.toContain("First business, foreign.test");
    expect(html).toContain("<small>All websites</small>");
    expect(html).not.toContain("<small>foreign.test</small>");
    expect(html).not.toContain('aria-current="page"');
    // The sound link is still offered under the business that owns it.
    expect(html).toContain('href="/c/fixture-other/site/fixture-foreign"');
  });
  it("names the site in scope by its address and never repeats the business name", () => {
    const site = { id: "s", customer_id: "a", customer_name: "Sample studio", name: "Sample studio", url: "https://sample.test/", status: "ready", domain: null };
    expect(scopeLine("Sample studio", site)).toBe("sample.test");
    expect(scopeLine("sample.test", { ...site, name: "Sample studio" })).toBe("Sample studio");
    expect(scopeLine("Sample studio", { ...site, url: "https://Sample studio" })).toBe("Website");
    expect(scopeLine("Sample studio", undefined)).toBe("All websites");
  });
  it("shows Marketing's query scope in the selector, only for the business that owns the site", () => {
    route.pathname = "/c/fixture-account/marketing";
    route.query = "siteId=fixture-site&view=opportunities&item=old-site-item";
    const first = { id: "fixture-site", customer_id: "fixture-account", customer_name: "First business",
      name: "First business", url: "https://first.test", status: "ready", domain: null };
    const second = { ...first, id: "second-site", name: "Second website", url: "https://second.test" };
    const render = (sites = [first, second]) => renderToStaticMarkup(<WorkspaceContext
      customers={[{ id: "fixture-account", name: "First business" }]} sites={sites} operator={false} fallbackCustomer="fixture-account" />);
    const html = render();
    expect(html).toContain('aria-label="Switch business or site. First business, first.test"');
    expect(html).toContain('href="/c/fixture-account/marketing?siteId=second-site&amp;view=opportunities"');
    expect(html).not.toContain("old-site-item");
    const summary = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
    expect(summary.match(/First business/g)).toHaveLength(2); // the aria-label and the name, never a second line
    expect(summary).toContain("<small>first.test</small>");
    route.query = "siteId=elsewhere";
    expect(render()).toContain("<small>Choose a website</small>");
    route.query = "siteId=fixture-site&siteId=fixture-site";
    expect(render([first])).toContain("<small>Choose a website</small>");
    route.query = "";
    expect(render()).toContain("<small>Choose a website</small>");
    expect(render([first])).toContain("<small>first.test</small>");
    expect(render([first, { ...second, status: "failed" }])).not.toContain("second-site");
  });
  it("marks the current site only when the path names its own business", () => {
    route.pathname = "/c/fixture-account/site/fixture-site/leads";
    const html = renderToStaticMarkup(<WorkspaceContext
      customers={[{ id: "fixture-account", name: "First business" }, { id: "fixture-other", name: "Second business" }]}
      sites={[
        { id: "fixture-site", customer_id: "fixture-account", customer_name: "First business",
          name: "First site", url: "https://first.test", status: "ready", domain: "first.test" },
        { id: "fixture-foreign", customer_id: "fixture-other", customer_name: "Second business",
          name: "Foreign site", url: "https://foreign.test", status: "ready", domain: "foreign.test" },
      ]} operator fallbackCustomer="fixture-account" />);
    expect(html).toContain('aria-label="Switch business or site. First business, first.test"');
    expect(html).toContain("<small>first.test</small>");
    const current = html.match(/<a[^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(current).toHaveLength(1);
    expect(current[0]).toContain('href="/c/fixture-account/site/fixture-site"');
  });
  it("can export an isolated visual fixture without adding a production preview route", () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const nav = <StudioShell>
      <WorkspaceContext customers={[{ id: "fixture-account", name: "Sample studio" }]} sites={[]} operator={false} fallbackCustomer="fixture-account" />
      <SectionNav fallbackCustomer="fixture-account" operator={false} />
      <div className="rail-foot"><span className="workspace-label">WH</span></div>
    </StudioShell>;
    const rich: FeedEntry = {
      ...decision,
      id: "fixture-rich",
      source: "research",
      eyebrow: "SEO · Measured · New",
      title: "Close the nine-place gap on ‘alex karp height’",
      why: "Seen 390 times in Google and you're usually #29.",
      proof: [
        { value: "390", label: "impressions", source: "Google · last 28 days" },
        { value: "12", label: "clicks", source: "Google · last 28 days" },
        { value: "#29", label: "position", source: "Google · last 28 days" },
      ],
      preview: { kind: "page-change", after: "Add a section to the Alex Karp record that answers “height”." },
      actions: [{ label: "See the idea", href: "/c/fixture-account/opportunities/op-1", variant: "primary" }],
    };
    const longDecision: FeedEntry = {
      ...decision, id: "fixture-long-change", title: "A page change with a deliberately long heading that should wrap without clipping at small widths",
      why: "Searchers repeatedly ask whether delivery is available throughout the region, and this change puts the exact answer beside the booking action.",
      what: "This intentionally long next-step sentence checks that the preview remains readable when the decision expands on a narrow screen.",
      proof: [{ value: "390", label: "impressions", source: "Google · last 28 days" }, { value: "12", label: "clicks", source: "Google · last 28 days" }],
      preview: { kind: "page-change", before: "Previous short introduction.", after: "A long proposed change with proof that keeps the service area, expected delivery times, booking information, and customer questions together in a single readable page section." },
    };
    const queueDecisions = [
      { ...decision, id: "fixture-queue-1", title: "Confirm the new service area copy." },
      { ...decision, id: "fixture-queue-2", title: "Approve the delivery details." },
    ];
    const researchFixture: FeedEntry = {
      ...decision, id: "fixture-research-latest", source: "research", needsYou: false,
      title: "Delivery times are a recurring question", why: "A concern · 3 sources.",
      preview: { kind: "research", title: "Delivery times are a recurring question", lines: "People want to know when their order will arrive and which areas are covered before they book.", query: "delivery time service area", sources: [
        { title: "Delivery information", url: "https://research.example/one/" + "very-long-source-path-".repeat(8), provider: "web_search" },
        { title: "Customer questions", url: "https://reviews.example/two", provider: "review_site" },
        { title: "Local delivery guide", url: "https://guide.example/three", provider: "web_search" },
      ] }, actions: [], advanced: [],
    };
    const activityFixture = Array.from({ length: 6 }, (_, index) => ({
      ...activity, id: `fixture-activity-${index}`, title: `Activity item ${index + 1}: delivery and service updates`,
      why: "The latest change keeps the answer visible and gives the team a clear next step.",
      what: "Review the updated information.", at: `2026-12-0${index + 1}T12:00:00Z`,
    }));
    const wideImage = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="240" viewBox="0 0 1200 240"><rect width="1200" height="240" fill="#192c38"/><circle cx="600" cy="120" r="80" fill="#70eef4"/></svg>');
    const tallImage = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="1200" viewBox="0 0 240 1200"><rect width="240" height="1200" fill="#332c48"/><circle cx="120" cy="600" r="80" fill="#b9a8ff"/></svg>');
    const publishedFixture = [
      { id: "fixture-published-wide", laneId: "social", kind: "social", state: "published", title: "A wide, complete image stays centered in its frame", body: "Published artwork with its full original composition.", mediaUrl: wideImage },
      { id: "fixture-published-tall", laneId: "social", kind: "social", state: "published", title: "A portrait image is contained rather than cropped", body: "Portrait artwork.", mediaUrl: tallImage },
      { id: "fixture-published-text", laneId: "articles", kind: "article", state: "published", title: "A text-only published article", body: "A short excerpt for the text-only published entry.", mediaUrl: null },
    ].map((item) => ({ customerId: "fixture-account", customerName: "Sample studio", mediaKind: "image", linkUrl: null, linkStatus: null, linkLocation: null, actionUrl: null, reason: null, channel: null, locale: "en", happenedAt: "2026-12-07T12:00:00Z", notes: [], ...item }));
    const desk = renderToStaticMarkup(<div className="shell owner-workspace">
      {nav}<div className="stage"><main><div className="page"><p className="note">Component fixture · sample data, not a live account</p>
        <FeedView customerId="fixture-account" siteId="fixture-site" basePath="/c/fixture-account/feed" filter="all"
          pinned={[longDecision, ...queueDecisions]} stream={[researchFixture, ...activityFixture]} needsCount={3}
          counts={{ research: 1 }} matters={{ matters: ["Delivery clarity"], ignored: ["Generic claims"] }} advanced={false}
          researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={publishedFixture} publishedTotal={18}
          board={{ total: 9, ready: 4, byStatus: { detected: 3, accepted: 2 }, byClass: {}, byType: {} }}
          pulse={{ clicks: 128, impressions: 900, sessions: 402, observed: null }} />
      </div></main></div>
    </div>);
    for (const [name, pinned] of [["decisions", [decision]], ["decisions-rich", [rich]], ["empty", []]] as const) {
      const markup = renderToStaticMarkup(<div className="shell owner-workspace">
        {nav}<div className="stage"><main><div className="page"><p className="note">Component fixture · sample data, not a live account</p>{feed([...pinned])}</div></main></div>
      </div>);
      writeFileSync(`${dir}/${name}.html`, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"></head><body>${markup}<script type="module">import {mountEgg} from '/studio-character.js'; mountEgg(document.querySelector('.studio-dock'));</script></body></html>`);
    }
    writeFileSync(`${dir}/today-v2.html`, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"></head><body>${desk}<script type="module">import {mountEgg} from '/studio-character.js'; mountEgg(document.querySelector('.studio-dock'));</script></body></html>`);
    // The tabbed views behind the filters share the desk's material; export one so a screenshot
    // can catch a gradient pill or a cropped picture before it ships.
    const tabs = renderToStaticMarkup(<div className="shell owner-workspace">
      {nav}<div className="stage"><main><div className="page"><p className="note">Component fixture · sample data, not a live account</p>
        <FeedView customerId="fixture-account" siteId="fixture-site" basePath="/c/fixture-account/feed" filter="needs"
          pinned={[longDecision, ...queueDecisions]} stream={[researchFixture, ...activityFixture]} needsCount={3}
          counts={{ needs: 3, research: 1 }} matters={{ matters: ["Delivery clarity"], ignored: [] }} advanced={false}
          researchNotConfigured={false} crawlseoError={null} briefsSkipped={0} items={publishedFixture} publishedTotal={18}
          board={{ total: 9, ready: 4, byStatus: { detected: 3, accepted: 2 }, byClass: {}, byType: {} }}
          pulse={{ clicks: 128, impressions: 900, sessions: 402, observed: null }} />
      </div></main></div>
    </div>);
    writeFileSync(`${dir}/today-tabs.html`, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"></head><body>${tabs}</body></html>`);
  });
});
