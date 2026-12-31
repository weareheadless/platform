import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";

import { Kpi } from "../src/components/analytics-kpi";
import { TrendChart, nearestIndex } from "../src/components/analytics-charts";
import { RecordCta } from "../src/components/record-cta";
import { UpdatesView, kindOf, questionFor } from "../src/components/updates-view";
import type { FeedEntry } from "../src/lib/feed";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));

const finding: FeedEntry = {
  id: "research:fixture", source: "research", at: "2026-12-10T09:00:00Z",
  needsYou: false, impact: 0, filters: ["research", "all"],
  title: "Delivery times are a recurring question",
  eyebrow: "Research · A concern",
  why: "A concern · 4 sources.",
  what: "Tell us if it's relevant, and we'll chase it.",
  proof: [{ value: "82%", label: "confidence", source: "Research" }],
  preview: {
    kind: "research", title: "Delivery times are a recurring question",
    lines: "People want to know when their order will arrive before they book.",
    query: "delivery time service area",
    sources: [{ title: "Delivery information", url: "https://example.com/delivery", provider: "web_search" }],
  },
  actions: [],
  advanced: [],
  rating: { findingId: "fixture", rating: null, reason: null },
};

const numbers: FeedEntry = {
  ...finding, id: "numbers:fixture", source: "numbers", at: "2026-12-09T08:00:00Z",
  title: "‘emergency plumber’ moved up nine places", eyebrow: "SEO · Measured · Next",
  why: "Seen 390 times in Google; you are usually #12.",
  what: "A page that answers it directly would keep the gain.",
  proof: [{ value: "390", label: "impressions", source: "Google · last 28 days" }],
  preview: { kind: "numbers", query: "emergency plumber", position: 12, previousPosition: 21, impressions: 390, clicks: 14 },
  actions: [{ label: "See the idea", href: "/c/fixture-account/opportunities/op-1", variant: "primary" }],
};

const published: FeedEntry = {
  ...finding, id: "publish:fixture", source: "publish", at: "2026-12-08T15:00:00Z",
  title: "The December newsletter went out", eyebrow: "Newsletter · Published",
  why: null, what: null, proof: undefined,
  preview: { kind: "publish" }, actions: [], rating: undefined,
};

const counts = { all: 3, search: 1, research: 1, site: 1 };

function updates(entries: FeedEntry[] = [finding, numbers, published]) {
  return <UpdatesView siteId="site/a&b" entries={entries} counts={counts} filter="all" base="/c/fixture-account" />;
}

describe("analytics reading", () => {
  beforeEach(() => vi.stubGlobal("React", React));

  it("maps a pointer to the measured day it is over, and clamps at the edges", () => {
    const view = { width: 760, padLeft: 46, padRight: 14, count: 10 };
    const rect = { left: 0, width: 760 };
    expect(nearestIndex(46, rect, view)).toBe(0);
    expect(nearestIndex(746, rect, view)).toBe(9);
    expect(nearestIndex(-400, rect, view)).toBe(0);
    expect(nearestIndex(5000, rect, view)).toBe(9);
    // The same pointer on a half-width plot is the same day: the mapping is in view units.
    expect(nearestIndex(190, { left: 0, width: 380 }, view)).toBe(4);
    expect(nearestIndex(0, { left: 0, width: 0 }, view)).toBeNull();
    expect(nearestIndex(100, rect, { ...view, count: 1 })).toBeNull();
  });

  it("links every headline number to the panel that explains it, with the way it moved", () => {
    const html = renderToStaticMarkup(
      <div className="kpi-row">
        <Kpi label="Clicks" value="216" delta={4.2} note="Google Search" href="#queries" />
        <Kpi label="Page views" value="1,104" delta={null} note="On-site" />
      </div>,
    );
    expect(html).toContain('href="#queries"');
    expect(html).toContain("kpi-go");
    expect(html).toContain("↑");
    expect(html).toContain('aria-label="up 4.2 per cent"');
    // No delta is a dash, never a zero dressed as a measurement.
    expect(html).toContain("kpi-delta-flat");
  });

  it("draws the trend once and leaves a probe for the reader", () => {
    const html = renderToStaticMarkup(
      <TrendChart labels={["18 Nov", "19 Nov", "20 Nov"]} series={[{ name: "Clicks", values: [18, 24, 19], tone: "primary" }]} />,
    );
    expect(html).toContain('pathLength="1"');
    expect(html).toContain("Point at a day");
    expect(html).toContain("<path d=\"M 46");
  });
});

describe("updates stream", () => {
  beforeEach(() => vi.stubGlobal("React", React));

  it("keeps a decision off the record and names the source of every fact", () => {
    expect(kindOf(numbers)).toBe("search");
    expect(kindOf(finding)).toBe("research");
    expect(kindOf(published)).toBe("site");
    const html = renderToStaticMarkup(updates());
    expect(html.match(/class="update-row"/g)).toHaveLength(3);
    expect(html).toContain('<span class="update-kicker">Research</span>');
    expect(html).toContain("A concern · 4 sources.");
    expect(html).toContain("390");
  });

  it("folds every row to a native detail so the evidence opens in place", () => {
    const html = renderToStaticMarkup(updates());
    const rows = [...html.matchAll(/<details class="update-row"[^>]*>([\s\S]*?)<\/details>/g)].map((match) => match[1]!);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toContain("<summary");
      expect(row).toContain("entry-expansion");
      // A click opens the record; it never navigates away from the stream.
      expect(row.slice(0, row.indexOf("</summary>"))).not.toContain("<a ");
    }
  });

  it("hands an item to the assistant with the question already written", () => {
    const html = renderToStaticMarkup(updates());
    expect(html).toContain("Ask about this");
    // One per row, plus the surface's own action: ask about the week.
    expect(html.match(/class="ask-about"/g)).toHaveLength(4);
    expect(html).toContain("Ask about this week");
  });

  it("carries the evidence in the question, so a finding need not be looked up again", () => {
    expect(questionFor(numbers)).toContain("position 12");
    expect(questionFor(numbers)).toContain("390 impressions");
    expect(questionFor(finding)).toContain("the research summary says:");
    expect(questionFor(published)).toContain("How did");
  });

  it("says a quiet stream is quiet instead of drawing an empty panel", () => {
    const html = renderToStaticMarkup(updates([]));
    expect(html).toContain("Nothing has come in yet.");
    expect(html).not.toContain("update-row");
    expect(html).toContain('href="/c/fixture-account/seo?siteId=site%2Fa%26b"');
  });

  it("counts what is behind each filter and links them", () => {
    const html = renderToStaticMarkup(updates());
    for (const kind of ["activity", "search", "research", "site"]) {
      expect(html).toContain(`href="/c/fixture-account/updates?kind=${kind}&amp;siteId=site%2Fa%26b"`);
    }
    expect(html).toContain("3 things from 3 sources");
  });

  it("exports the visual fixtures", () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const shell = (body: string, css: string[]) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${css.map((href) => `<link rel="stylesheet" href="${href}">`).join("")}</head><body><div class="shell owner-workspace"><div class="stage"><main><div class="page">${body}</div></main></div></div></body></html>`;
    writeFileSync(`${dir}/updates.html`, shell(
      renderToStaticMarkup(updates([
        finding, numbers, published,
        { ...finding, id: "research:second", at: "2026-12-08T09:00:00Z", title: "People compare you with two named competitors" },
        { ...numbers, id: "numbers:second", at: "2026-12-08T07:00:00Z", title: "‘boiler service near me’ slipped four places" },
      ])),
      ["/globals.css", "/workspace-system.css"],
    ));
    writeFileSync(`${dir}/banner.html`, shell(
      renderToStaticMarkup(<RecordCta customerId="fixture-account" gaps={["offers", "audience"]} hasSite />),
      ["/globals.css", "/workspace-system.css"],
    ));
    const labels = ["18 Nov", "19 Nov", "20 Nov", "21 Nov", "22 Nov", "23 Nov", "24 Nov", "25 Nov", "26 Nov", "27 Nov"];
    const analytics = renderToStaticMarkup(
      <div className="analytics">
        <header className="analytics-top">
          <div><p className="analytics-eyebrow">Search &amp; site performance</p><h1>susimacdonald.com</h1><p className="analytics-sub">18 Nov → 27 Nov · measured yesterday</p></div>
          <div className="analytics-controls">
            <span className="analytics-range" role="group" aria-label="Reporting window">
              <a href="#7">7 days</a><a href="#28" aria-current="page">28 days</a><a href="#90">90 days</a>
            </span>
          </div>
        </header>
        <section className="kpi-row">
          <Kpi label="Clicks" value="216" delta={4.2} note="Google Search" href="#queries" />
          <Kpi label="Impressions" value="5,408" delta={-2.8} note="Google Search" href="#queries" />
          <Kpi label="CTR" value="4.0%" delta={0} note="Google Search" href="#queries" />
          <Kpi label="Average position" value="14.2" delta={-6.1} inverse note="Lower is better" href="#queries" />
          <Kpi label="Sessions" value="402" delta={11.4} note="On-site" href="#onsite" />
          <Kpi label="Users" value="361" delta={9.1} note="On-site" href="#onsite" />
          <Kpi label="Page views" value="1,104" delta={null} note="On-site" href="#onsite" />
        </section>
        <section id="search-performance" className="analytics-panel analytics-performance">
          <header className="panel-head">
            <div><p className="panel-eyebrow">Google Search Console</p><h2>Search performance</h2></div>
            <div className="panel-side"><p className="panel-meta">128 queries · 34 pages</p><a className="panel-go" href="#seo">What to change ↗</a></div>
          </header>
          <div className="chart-grid">
            <div className="chart-cell">
              <div className="chart-head"><h3>Clicks</h3><b>216</b></div>
              <TrendChart labels={labels} series={[{ name: "Clicks", values: [18, 24, 19, 31, 22, 27, 35, 21, 19, 26], tone: "primary" }]} height={210} />
            </div>
            <div className="chart-cell">
              <div className="chart-head"><h3>Impressions</h3><b>5,408</b></div>
              <TrendChart labels={labels} series={[{ name: "Impressions", values: [480, 512, 501, 690, 540, 610, 728, 505, 470, 566], tone: "secondary" }]} height={210} />
            </div>
          </div>
        </section>
      </div>,
    );
    writeFileSync(`${dir}/analytics-desk.html`, shell(analytics, ["/globals.css", "/workspace-system.css", "/analytics-workspace.css"]));
  });
});
