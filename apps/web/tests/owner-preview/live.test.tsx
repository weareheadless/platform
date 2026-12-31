import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FeedView } from "@/components/feed";
import { SectionNav } from "@/components/section-nav";
import { TodayNotes } from "@/components/owner-today";
import type { ContentJobListItem } from "@/lib/content-jobs";
import type { FeedEntry } from "@/lib/feed";
import { jobFailures, leadsAlerts, leadsStatus, marketingReview, orderAlerts, todayLine, type PrioritiesRead } from "@/lib/owner-today";

const route = vi.hoisted(() => ({ path: "", query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.query),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({
  rateFindingAction: vi.fn(),
  writeFindingAction: vi.fn(),
  writeTopicAction: vi.fn(),
}));
vi.mock("@/components/advanced-toggle", () => ({ AdvancedToggle: () => <button>Advanced data</button> }));

function nav(path: string, query = "", operator = false) {
  route.path = path;
  route.query = query;
  return renderToStaticMarkup(<SectionNav fallbackCustomer="acct" operator={operator} />);
}

function job(over: Partial<ContentJobListItem>): ContentJobListItem {
  return {
    id: "job-1", customerId: "acct", contentKind: "newsletter", instruction: "", subject: "December letter",
    locales: ["en"], destinationRef: "d", target: null, schedule: { kind: "manual" }, nextDueAt: "2027-01-06T09:00:00Z",
    delivery: "draft", state: "active", latestOutcome: "failed", latestStage: null, latestReasonCode: null,
    latestAt: "2026-12-28T09:00:00Z", ...over,
  } as ContentJobListItem;
}

function priorities(over: Record<string, unknown>): PrioritiesRead {
  return { status: "reviewed", planRevision: 3, items: [], questions: [], ...over } as unknown as PrioritiesRead;
}

describe("live owner navigation", () => {
  const desktop = (html: string) => html.slice(0, html.indexOf("</nav>"));

  it("puts the six destinations in the top bar as real routes, carrying the site from a site screen", () => {
    const html = desktop(nav("/c/acct/site/s1/leads"));
    expect(html).toContain('aria-label="Sections"');
    for (const href of ["/c/acct/site/s1", "/c/acct/site/s1/leads", "/c/acct/site/s1/edit", "/c/acct/marketing?siteId=s1", "/c/acct/analytics?siteId=s1", "/c/acct/settings?siteId=s1"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html.match(/class="rail-link"/g)).toHaveLength(6);
    expect(html).toMatch(/href="\/c\/acct\/site\/s1\/leads"[^>]*aria-current="page"/);
    expect(html).not.toContain("Activity");
  });

  it("keeps Marketing's site in scope for Today, Leads and Website, and marks Marketing for its sub-screens", () => {
    const html = desktop(nav("/c/acct/marketing", "siteId=s2"));
    expect(html).toContain('href="/c/acct/feed?siteId=s2"');
    expect(html).toContain('href="/c/acct/site/s2/leads"');
    expect(html).toContain('href="/c/acct/site/s2/edit"');
    expect(html).toMatch(/href="\/c\/acct\/marketing\?siteId=s2"[^>]*aria-current="page"/);
    expect(desktop(nav("/c/acct/jobs", "marketingSite=s2"))).toMatch(/href="\/c\/acct\/marketing\?siteId=s2"[^>]*aria-current="page"/);
    expect(desktop(nav("/c/acct/feed"))).toMatch(/href="\/c\/acct\/feed"[^>]*aria-current="page"/);
  });

  it("offers the same links, scope and current marker in the phone menu", () => {
    const html = nav("/c/acct/marketing", "siteId=s2");
    const phone = html.slice(html.indexOf('class="mobile-sections"'));
    expect(phone).toContain('aria-label="Sections. Current: Marketing"');
    expect(phone).toContain('aria-label="Mobile sections"');
    expect(phone).toContain('href="/c/acct/feed?siteId=s2"');
    expect(phone).toMatch(/href="\/c\/acct\/marketing\?siteId=s2"[^>]*aria-current="page"/);
  });

  it("adds Activity for the operator only", () => {
    const html = desktop(nav("/c/all/feed", "", true));
    expect(html).toContain('href="/c/all/runs"');
    expect(html.match(/class="rail-link"/g)).toHaveLength(7);
  });
});

describe("Today facts", () => {
  const now = new Date("2026-12-30T10:00:00Z");

  it("dates each failed attempt and never offers to hide one", () => {
    const [failed, missed, unknown] = jobFailures([
      job({}),
      job({ id: "job-2", latestOutcome: "missed", subject: null, state: "paused", latestAt: "2026-12-27T09:00:00Z" }),
      job({ id: "job-3", latestOutcome: "delivery_unknown", nextDueAt: null }),
      job({ id: "job-4", latestOutcome: "succeeded" as ContentJobListItem["latestOutcome"] }),
      job({ id: "job-5", state: "archived" }),
    ], "/c/acct");
    expect(failed).toMatchObject({ kind: "failure", optional: false, title: "Newsletter “December letter” failed on 28 Dec", meta: "Next attempt 6 Jan", href: "/c/acct/jobs/job-1" });
    expect(missed!.title).toBe("Newsletter was missed on 27 Dec");
    expect(missed!.meta).toBe("Schedule paused · no next attempt");
    expect(unknown!.meta).toBe("No next attempt scheduled");
    expect(jobFailures([job({ latestAt: null })], "/c/acct")[0]!.title).toContain("(date not recorded)");
  });

  it("reports leads gaps from the records, never as zero", () => {
    expect(leadsAlerts({ failedNotifications: 2, readable: true, leadsHref: "/l" })).toEqual([
      expect.objectContaining({ kind: "failure", optional: false, href: "/l?failed=1", title: "2 lead notification emails could not be sent" }),
    ]);
    expect(leadsAlerts({ failedNotifications: 0, readable: false, leadsHref: "/l" })).toEqual([
      expect.objectContaining({ kind: "coverage", optional: true }),
    ]);
    expect(leadsAlerts({ failedNotifications: 0, readable: true, leadsHref: "/l" })).toEqual([]);
    expect(leadsStatus(true, null, 0)).toBe("No messages yet");
    expect(leadsStatus(true, "2026-12-29T08:00:00Z", 0)).toBe("Last message 29 Dec");
    expect(leadsStatus(false, null, 0)).toBe("Not readable here");
  });

  it("reads the scoped marketing review and links to it", () => {
    const href = "/c/acct/marketing?siteId=s1";
    expect(marketingReview(null, href)).toEqual({ status: null, alert: null });
    expect(marketingReview("unavailable", href)).toMatchObject({ status: null, alert: { kind: "review", href } });
    expect(marketingReview("unconnected", href).status).toBe("No review connected");
    expect(marketingReview(priorities({ status: "failed" }), href)).toMatchObject({ status: "Review failed", alert: { kind: "failure", optional: false } });
    expect(marketingReview(priorities({ status: "running" }), href)).toEqual({ status: "Review in progress", alert: null });
    expect(marketingReview(priorities({}), href)).toEqual({ status: "Reviewed", alert: null });
    const asking = marketingReview(priorities({ items: [{ status: "proposed" }, { status: "accepted" }], questions: [{}] }), href);
    expect(asking.status).toBe("1 proposal · 1 open question");
    expect(asking.alert).toMatchObject({ kind: "review", optional: true, revision: "3:1:1", href });
  });

  it("orders failures, then review, then coverage", () => {
    const alerts = orderAlerts([
      ...leadsAlerts({ failedNotifications: 0, readable: false, leadsHref: "/l" }),
      marketingReview("unconnected", "/m").alert!,
      ...jobFailures([job({})], "/c/acct"),
    ]);
    expect(alerts.map((a) => a.kind)).toEqual(["failure", "review", "coverage"]);
    expect(todayLine(now)).toBe("Wednesday · 30 December 2026");
  });
});

describe("Today notes", () => {
  it("leads with the failure, offers Hide only on optional notes and shows unread values as Unknown", () => {
    const alerts = orderAlerts([...jobFailures([job({})], "/c/acct"), marketingReview("unconnected", "/m").alert!]);
    const html = renderToStaticMarkup(
      <TodayNotes viewerId="viewer" customerId="acct" siteId="s1" alerts={alerts} status={[{ label: "Marketing review", value: null, href: "/m" }]} />,
    );
    expect(html.indexOf("ow-alert-failure")).toBeLessThan(html.indexOf("ow-alert-review"));
    expect(html).toContain("ow-alert-lead");
    expect(html.match(/>Hide</g)).toHaveLength(1);
    expect(html).toContain('aria-label="Hide: No strategy review connected"');
    expect(html).toContain(">Unknown<");
  });

  it("says when nothing failed, with the date", () => {
    const html = renderToStaticMarkup(<TodayNotes viewerId="viewer" customerId="acct" siteId="s1" alerts={[]} status={[]} now={new Date("2026-12-30T10:00:00Z")} />);
    expect(html).toContain("Wednesday · 30 December 2026 · Nothing failed");
  });
});

describe("Today in the feed", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    route.path = "/c/acct/feed";
  });

  const decision: FeedEntry = {
    id: "d1", source: "item", at: "2026-12-29T12:00:00Z", needsYou: true, impact: 1, filters: ["all", "needs"],
    title: "Pick this week's newsletter", eyebrow: null, why: null, what: null, preview: { kind: "page-change" },
    actions: [], advanced: [],
  } as unknown as FeedEntry;

  it("puts the notes under the decision, in the panel Marketing links to, and keeps the feed controls", () => {
    const html = renderToStaticMarkup(
      <FeedView customerId="acct" siteId="s1" basePath="/c/acct/site/s1" filter="all" pinned={[decision]} stream={[]} needsCount={1}
        matters={{ matters: [], ignored: [] }} advanced={false} researchNotConfigured={false} crawlseoError={null} briefsSkipped={0}
        items={[]} publishedTotal={0} board={null} pulse={null} afterDecision={<p className="probe">notes</p>} />,
    );
    const panel = html.slice(html.indexOf('id="ow-decision"'));
    expect(panel.indexOf("Pick this week")).toBeLessThan(panel.indexOf('class="probe"'));
    expect(panel.indexOf('class="probe"')).toBeLessThan(panel.indexOf("today-numbers"));
    expect(html).toContain('aria-label="Parts of the feed"');
    expect(html).toContain('href="/c/acct/site/s1?filter=needs"');
  });
});

describe("live workspace layout", () => {
  const css = readFileSync(new URL("../../src/components/owner-preview/shell.css", import.meta.url), "utf8");
  const live = css.slice(css.indexOf("/* ---------- Live workspace")).replace(/\/\*[\s\S]*?\*\//g, "");

  it("keeps the reset below any class and leaves the studio's full screen alone", () => {
    expect(css).not.toMatch(/^\.ow :where\(/m);
    expect(css).toMatch(/^:where\(\.ow\) :where\(h1/m);
    expect(live).not.toMatch(/(?:^|[\s;{])(?:transform|filter|backdrop-filter|contain)\s*:/m);
  });

  it("never hides the top bar's sections or adds a second rail", () => {
    expect(css).not.toContain("ow-live");
    expect(css).not.toMatch(/\.desktop-sections|\.mobile-sections/);
  });

  it("puts .page straight under main, with no side frame", () => {
    const layout = readFileSync(new URL("../../src/app/c/[customerId]/layout.tsx", import.meta.url), "utf8");
    expect(layout).not.toMatch(/OwnerNav|ow-frame|ow-live|ow-main/);
    expect(layout).toMatch(/return \(\s*<div className="page">[\s\S]*WorkspaceSections[\s\S]*\{children\}[\s\S]*AssistantDock/);
  });
});
