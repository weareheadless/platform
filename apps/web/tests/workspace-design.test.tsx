import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { FeedView } from "../src/components/feed";
import { StudioShell } from "../src/components/studio-shell";
import { WorkspaceContext } from "../src/components/workspace-context";
import { SectionNav } from "../src/components/section-nav";
import type { FeedEntry } from "../src/lib/feed";

const route = vi.hoisted(() => ({ pathname: "/c/fixture-account/site/fixture-site" }));
vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({
  rateFindingAction: vi.fn(),
  writeFindingAction: vi.fn(),
  writeTopicAction: vi.fn(),
}));
vi.mock("@/components/advanced-toggle", () => ({ AdvancedToggle: () => <button>Advanced data</button> }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));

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
  it("keeps four decisions to a hero and two rows", () => {
    const more = ["b", "c", "d"].map((id) => ({ ...decision, id, title: `Decision ${id}` }));
    const html = renderToStaticMarkup(feed([decision, ...more]));
    expect(html.match(/class="decision-row"/g)).toHaveLength(2);
    expect(html).toContain("See all 4 waiting");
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
    expect(html).toContain("Is this useful to you?");
    expect(html).toContain("Write about this");
    expect(html).toContain("Have a topic or a news story we should write about?");
    expect(html).toContain("How long is delivery?");
    expect(html).toContain("https://reddit.example/1");
    expect(html).toContain("delivery playa del carmen");
    // A draft is what the button makes; publishing is a different decision and is not claimed.
    expect(html).toContain("Nothing is published");
  });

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
  it("preserves account-level Analytics when switching businesses without carrying a site id", () => {
    route.pathname = "/c/fixture-account/analytics";
    const html = renderToStaticMarkup(<WorkspaceContext
      customers={[{ id: "fixture-account", name: "First business" }, { id: "fixture-other", name: "Second business" }]}
      sites={[]} operator fallbackCustomer="fixture-account" />);
    expect(html).toContain('href="/c/fixture-other/analytics"');
    expect(html).not.toContain("/fixture-other/site/fixture-site");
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
    for (const [name, pinned] of [["decisions", [decision]], ["decisions-rich", [rich]], ["empty", []]] as const) {
      const markup = renderToStaticMarkup(<div className="shell owner-workspace">
        {nav}<div className="stage"><main><div className="page"><p className="note">Component fixture · sample data, not a live account</p>{feed([...pinned])}</div></main></div>
      </div>);
      writeFileSync(`${dir}/${name}.html`, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"></head><body>${markup}<script type="module">import {mountEgg} from '/studio-character.js'; mountEgg(document.querySelector('.studio-dock'));</script></body></html>`);
    }
  });
});
