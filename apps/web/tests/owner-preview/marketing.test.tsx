import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Marketing, type MarketingData } from "@/components/owner-preview/Marketing";
import { DraftsDetail, draftChoice } from "@/components/owner-preview/MarketingDetails";
import { marketingData } from "./marketing";

const go = vi.fn();
const html = (page: string, reviewed = false, data: MarketingData = marketingData) =>
  renderToStaticMarkup(<Marketing page={page} go={go} reviewed={reviewed} data={data} />);
/** Visible text only, entities decoded, so assertions read like the screen. */
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

const p = marketingData.production;
const review = marketingData.review!;
const views = ["marketing", "strategy", "investigations", "opportunities", "delivery", "results"].map((v) =>
  v === "marketing" ? v : `marketing/${v}`,
);
const details = ["marketing/drafts", "marketing/run", "marketing/research", "marketing/search", "marketing/notes"];
const reviewedDetails = [
  ...review.specialists.map((s) => `marketing/investigations/${s.id}`),
  ...review.proposals.map((o) => `marketing/opportunities/${o.id}`),
];
const NOT_FOUND = "This record isn’t part of the current state.";

afterEach(() => {
  go.mockReset();
  vi.unstubAllGlobals();
});

describe("Marketing preview · disconnected production state", () => {
  it("leads with the draft choice, then the failure, then research and review status", () => {
    const t = text(html("marketing"));
    const order = [p.decision!.headline, "Compare drafts", p.failure!.headline, "Inspect failed run", p.research!.headline];
    const at = order.map((s) => t.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(t).toContain(p.decision!.safety);
    // No review content and no profile substitute.
    expect(t).not.toContain(review.objective);
    expect(t).not.toMatch(/specialists/i);
    // Missing outcome is Unknown, never zero.
    expect(t).toContain("Measured outcomes Unknown");
    expect(t).not.toMatch(/Measured outcomes 0/);
  });

  it("does not claim that no assessment, proposal or delivery exists", () => {
    const inv = text(html("marketing/investigations"));
    expect(inv).toContain(p.assessmentGap);
    for (const s of review.specialists) expect(inv).not.toContain(s.role);
    expect(text(html("marketing/opportunities"))).toContain(p.proposalGap);
    expect(text(html("marketing/delivery"))).toContain(p.deliveryNote);
    for (const page of [...views, ...details]) {
      const t = text(html(page));
      expect(t).not.toMatch(/No specialist has assessed|has(n’t| not) shipped|there are no proposals/i);
    }
  });

  it("keeps the source date apart from the collection date and joins them only by record", () => {
    const t = text(html("marketing/research"));
    const item = p.research!.items[0]!;
    expect(item.collection).toBeNull();
    expect(t).toContain(`source dated ${item.sourceDate}`);
    expect(t).toContain(`Collection · ${p.research!.collected}`);
    expect(t).toContain("No record links this item to a collection run.");
    expect(t).not.toMatch(new RegExp(`collected ${item.sourceDate}`, "i"));
  });

  it("counts different units separately", () => {
    const t = text(html("marketing/delivery"));
    expect(t).toContain("19 need attention");
    expect(t).toContain("38 await review");
    expect(t).toContain("15 open · 5 ready");
    expect(t).toContain("Verified deliveries Unknown");
  });
});

describe("Marketing preview · experimental review", () => {
  it("follows the agency hierarchy with all eight specialists and twelve findings", () => {
    const brief = text(html("marketing", true));
    expect(brief).toContain(review.banner);
    expect(brief).toContain(review.objective);
    expect(brief.indexOf(review.objective)).toBeLessThan(brief.indexOf(review.trailTitle));
    expect(review.specialists).toHaveLength(8);
    expect(review.specialists.reduce((n, s) => n + s.findings.length, 0)).toBe(12);
    const team = html("marketing/investigations", true);
    expect(team.match(/class="mk-tile"/g)).toHaveLength(8);
    expect(text(team)).toContain("8 independent reports · 12 findings");
  });

  it("never contradicts the reviewed state on any view or detail, including research and notes", () => {
    for (const page of [...views, ...details, ...reviewedDetails]) {
      const t = text(html(page, true));
      expect(t, page).not.toContain(NOT_FOUND);
      expect(t, page).not.toMatch(/No (strategy )?review (is )?connected/i);
      expect(t, page).not.toContain(p.research!.reviewState);
    }
    const research = text(html("marketing/research", true));
    expect(research).toContain(p.research!.reviewedNote);
    expect(research).not.toContain("Review state");
  });

  it("traces each proposal to its evidence, owner part and success test", () => {
    for (const o of review.proposals) {
      const t = text(html(`marketing/opportunities/${o.id}`, true));
      for (const part of [o.observation, o.case, o.rationale, o.change, o.ownerRole, o.uncertainty, o.measure, o.approval]) {
        expect(t).toContain(part);
      }
      for (const id of o.evidence.specialists) {
        expect(html(`marketing/opportunities/${o.id}`, true)).toContain(`href="#marketing/investigations/${id}"`);
      }
    }
  });
});

describe("Marketing preview · held proposals", () => {
  const held = review.proposals.filter((o) => o.hold);
  const open = review.proposals.filter((o) => !o.hold);

  it("shows the hold condition, its reason and that it was not delivered as a question", () => {
    expect(held).toHaveLength(1);
    for (const o of held) {
      const t = text(html(`marketing/opportunities/${o.id}`, true));
      expect(t).toContain("Held until confirmed");
      expect(t).toContain(o.hold!.condition);
      expect(t).toContain(o.hold!.delivered);
    }
    const list = text(html("marketing/opportunities", true));
    expect(list).toContain("Held until a fact is confirmed");
    expect(list).toContain(held[0]!.hold!.reason);
  });

  it("does not attach a hold to a proposal that has none", () => {
    for (const o of open) {
      expect(text(html(`marketing/opportunities/${o.id}`, true))).not.toContain("Held until confirmed");
    }
  });
});

describe("Marketing preview · missing records", () => {
  const empty: MarketingData = {
    review: null,
    production: { ...p, decision: null, failure: null, research: null, search: null, notes: null },
  };

  it("shows the dated quiet state instead of placeholders", () => {
    const t = text(html("marketing", false, empty));
    expect(t).toContain(p.quiet);
    expect(t).not.toContain("Compare drafts");
    expect(t).not.toContain("Inspect failed run");
  });

  it("answers missing detail routes with a way back, never a substituted record", () => {
    for (const page of details) expect(text(html(page, false, empty))).toContain(NOT_FOUND);
    expect(text(html("marketing/opportunities/nope", true))).toContain(NOT_FOUND);
    expect(text(html("marketing/investigations/nope", true))).toContain(NOT_FOUND);
    expect(text(html("marketing/investigations/competitor-research", false))).toContain(NOT_FOUND);
    expect(text(html("marketing/unknown"))).toContain(NOT_FOUND);
  });

  it("falls back to production, flagged, when the reviewed example is missing", () => {
    const t = text(html("marketing", true, { ...marketingData, review: null }));
    expect(t).toContain("No reviewed example is available");
    expect(t).toContain(p.decision!.headline);
    expect(t).not.toContain(review.objective);
  });

  it("states unrecorded facts as not recorded", () => {
    expect(p.failure!.nextActor).toBeNull();
    expect(text(html("marketing/run"))).toContain("Who acts next Not recorded");
    expect(text(html("marketing/strategy"))).toContain("Last known review Not recorded");
  });
});

describe("Marketing preview · draft choice writes nothing", () => {
  it("describes the effect of a choice purely", () => {
    const d = p.decision!;
    expect(draftChoice(d, null).choice).toBeNull();
    expect(draftChoice(d, "B").effect).toBe(d.options[1]!.effect);
    expect(draftChoice(d, "Z").choice).toBeNull();
  });

  it("keeps confirmation disabled and has no form, send or network path", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const markup = renderToStaticMarkup(<DraftsDetail d={p.decision!} go={go} initial="B" />);
    const t = text(markup);
    expect(t).toContain(p.decision!.options[1]!.effect);
    expect(t).toContain(p.decision!.consequence);
    expect(markup).toMatch(/<button[^>]*class="mk-cta"[^>]*disabled=""/);
    expect(markup).not.toContain("<form");
    expect(markup.match(/<button/g)!.length).toBe(markup.match(/<button type="button"/g)!.length);
    expect(t).not.toMatch(/\bSend (now|newsletter)\b/i);
    for (const page of [...views, ...details, ...reviewedDetails]) {
      html(page);
      html(page, true);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  });
});

describe("Marketing preview · links", () => {
  const known = new Set([
    "today",
    "leads",
    "website",
    "analytics",
    "settings",
    "settings/connections",
    ...views,
    ...details,
    ...reviewedDetails,
  ]);

  it("points every link at a route that renders", () => {
    for (const reviewed of [false, true]) {
      for (const page of [...views, ...details, ...(reviewed ? reviewedDetails : [])]) {
        for (const [, href] of html(page, reviewed).matchAll(/href="#([^"]*)"/g)) {
          expect(known.has(href!), `${page} → ${href}`).toBe(true);
          if (href!.startsWith("marketing")) {
            expect(text(html(href!, reviewed)), `${page} → ${href}`).not.toContain(NOT_FOUND);
          }
        }
      }
    }
  });

  it("renders the six view tabs on every route with exactly one active", () => {
    for (const page of [...views, ...details]) {
      const markup = html(page);
      expect(markup.match(/class="mk-tab"/g)).toHaveLength(6);
      expect(markup.match(/class="mk-tab" aria-current="page"/g)).toHaveLength(1);
    }
  });
});
