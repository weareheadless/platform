import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DESTINATIONS, Shell, destinationOf } from "@/components/owner-preview/Shell";
import { Today, type TodayData } from "@/components/owner-preview/Today";

import { todayData } from "./today";

const go = () => {};
const today = (data: TodayData) => renderToStaticMarkup(<Today go={go} data={data} />);
const shell = (page: string) =>
  renderToStaticMarkup(
    <Shell page={page} go={go} business="Test Business" site="test.example">
      <p>content</p>
    </Shell>,
  );

/** Text positions, so the tests can assert reading order without a browser. */
const at = (html: string, text: string) => {
  const i = html.indexOf(text);
  expect(i, `missing: ${text}`).toBeGreaterThan(-1);
  return i;
};
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;
const currentNav = (html: string) =>
  [...html.matchAll(/<a href="#([^"]+)" class="ow-nav-item" aria-current="page">/g)].map((m) => m[1]);

const failure = todayData.alerts.find((a) => a.kind === "failure")!;
const review = todayData.alerts.find((a) => a.kind === "review")!;
const coverage = todayData.alerts.find((a) => a.kind === "coverage")!;

describe("owner preview Today", () => {
  it("leads with the one decision and its single primary action, then failure, then review state", () => {
    const html = today(todayData);
    expect(count(html, /class="ow-cta"/g)).toBe(1);
    expect(html).toContain(`href="#${todayData.decision!.action.to}" class="ow-cta"`);
    const decision = at(html, todayData.decision!.title);
    const action = at(html, todayData.decision!.action.label);
    const failed = at(html, failure.title);
    const reviewed = at(html, review.title);
    const covered = at(html, coverage.title);
    expect(decision).toBeLessThan(action);
    expect(action).toBeLessThan(failed);
    expect(failed).toBeLessThan(reviewed);
    expect(reviewed).toBeLessThan(covered);
    expect(at(html, "ow-status")).toBeGreaterThan(covered);
  });

  it("says choosing does not send and previews no choice until the owner selects one", () => {
    const html = today(todayData);
    expect(html).toContain(todayData.decision!.boundary);
    expect(count(html, /aria-pressed="false"/g)).toBe(todayData.decision!.options.length);
    expect(html).not.toContain('aria-pressed="true"');
    for (const o of todayData.decision!.options) {
      expect(html).toContain(o.subject);
      expect(html).not.toContain(o.effect);
    }
  });

  it("keeps the owner's failure and review wording verbatim, dated, with its schedule", () => {
    const html = renderToStaticMarkup(<Today go={go} data={todayData} />).replaceAll("&#x27;", "'");
    expect(failure.title).toMatch(/\d{1,2} [A-Z][a-z]{2}/);
    expect(review.title).toMatch(/collected \d{1,2} [A-Z][a-z]{2}/);
    expect(review.title).toContain("No strategy review connected");
    for (const text of [failure.title, failure.detail, failure.meta!, review.title, review.detail]) {
      expect(html).toContain(text);
    }
    expect(html).toContain(`href="#${failure.action!.to}"`);
    expect(html).toContain(`href="#${review.action!.to}"`);
  });

  it("lets optional notes be hidden, failures only snoozed, and never hides the decision", () => {
    const html = today(todayData);
    const optional = todayData.alerts.filter((a) => a.optional).length + todayData.recent.filter((r) => r.optional).length;
    expect(count(html, />Hide</g)).toBe(optional);
    expect(count(html, />Snooze</g)).toBe(1);
    expect(html).toContain(`aria-label="Snooze until the next attempt, ${failure.snoozeUntil}"`);
    expect(html).not.toContain(`aria-label="Hide: ${failure.title}"`);
    expect(html).not.toContain(`aria-label="Hide: ${todayData.decision!.title}"`);
    expect(html).not.toContain("ow-hidden-bar");
  });

  it("shows a missing status value as Unknown, never as zero", () => {
    const missing = todayData.status.find((s) => s.value === null)!;
    const html = today(todayData);
    expect(html).toMatch(new RegExp(`${missing.label}</span><span class="ow-stat-value ow-unknown">Unknown<`));
    for (const s of todayData.status) expect(html).toContain(`href="#${s.to}" class="ow-stat"`);
  });

  it("puts the first failure first when no decision is waiting, with no primary button", () => {
    const html = today({ ...todayData, decision: null });
    expect(count(html, /class="ow-cta"/g)).toBe(0);
    expect(html).toContain("ow-alert-lead");
    expect(at(html, failure.title)).toBeLessThan(at(html, review.title));
    expect(count(html, new RegExp(failure.title, "g"))).toBe(1);
    expect(html).not.toContain(todayData.quiet);
  });

  it("shows the dated quiet line only when nothing waits and nothing failed", () => {
    const html = today({ ...todayData, decision: null, alerts: [review, coverage] });
    expect(html).toContain(todayData.quiet);
    expect(html).not.toContain("ow-alert-lead");
    expect(at(html, todayData.quiet)).toBeLessThan(at(html, review.title));
  });

  it("omits empty sections instead of showing placeholders", () => {
    const html = today({ ...todayData, alerts: [], recent: [] });
    expect(html).not.toContain("Needs a closer look");
    expect(html).not.toContain("Recent work");
  });
});

describe("owner preview Shell", () => {
  const routes: Record<string, string> = {
    today: "today",
    leads: "leads",
    website: "website",
    marketing: "marketing",
    analytics: "analytics",
    settings: "settings",
    "marketing/drafts": "marketing",
    "marketing/run": "marketing",
    "marketing/research": "marketing",
    "settings/connections": "settings",
    "website/guide": "website",
  };

  it("renders the six destinations in order with the business and site in view", () => {
    const html = shell("today");
    expect([...html.matchAll(/class="ow-nav-item"[^>]*><svg[^]*?<span>([^<]+)<\/span>/g)].map((m) => m[1])).toEqual(
      DESTINATIONS.map((d) => d.label),
    );
    expect(html).toContain("Test Business");
    expect(html).toContain("test.example");
    expect(html).toMatch(/<div class="ow">/);
    expect(html).toContain("<p>content</p>");
  });

  it.each(Object.entries(routes))("marks exactly one destination active for %s", (page, destination) => {
    expect(destinationOf(page)).toBe(destination);
    expect(currentNav(shell(page))).toEqual([destination]);
  });

  it("shows a back breadcrumb for views inside a destination only", () => {
    expect(shell("today")).not.toContain("ow-crumb");
    const html = shell("settings/connections");
    expect(html).toContain("ow-crumb");
    expect(html).toMatch(/<a href="#settings">.*Settings<\/a>/);
    expect(html).toContain('aria-current="location">Connections<');
  });

  it("marks nothing active for a route outside the six destinations", () => {
    expect(currentNav(shell("unknown/place"))).toEqual([]);
  });
});
