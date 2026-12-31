import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { featuredFindingPreference } from "@/components/marketing/FeaturedFinding";
import { isFindingHidden, setFindingHidden } from "@/components/marketing/FeaturedFindingDisclosure";
import { MarketingBrief } from "@/components/marketing/MarketingBrief";
import type { MarketingContext } from "@/components/marketing/MarketingParts";
import { InvestigationsView } from "@/components/marketing/MarketingViews";
import type { MarketingWorkspaceData } from "@/lib/marketing-load";
import { priorities } from "@/lib/marketing-priorities";
import { reviewState } from "@/lib/marketing-projection";

const ctx: MarketingContext = {
  customerId: "business", siteId: "site", siteName: "Example", base: "/c/business",
  returnScope: "?marketingSite=site", questions: [], owner: false,
};
const scope = { viewerId: "viewer", customerId: ctx.customerId, siteId: ctx.siteId };
const finding = {
  observation: "More visitors open the contact page at weekends.",
  implication: "Check how many of those visits lead to enquiries.",
  uncertainty: "Form coverage is incomplete.",
  sources: ["analytics:traffic"],
};
const reviewWithFinding = () => priorities.parse({
  status: "reviewed", planRevision: 1, items: [], questions: [], investigationCycle: "cycle-1",
  investigations: [{ role: "analytics", findings: [finding] }],
  evidence: [{ cycle: "cycle-1", source: "analytics:traffic", label: "Weekend activity" }],
});
const workspace = (review = reviewWithFinding()): MarketingWorkspaceData => ({
  review: reviewState(review), jobs: null, newsletters: null, research: null, search: undefined, impact: undefined,
});
const memoryStorage = (): Storage => {
  const items = new Map<string, string>();
  return {
    get length() { return items.size; },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
    clear: () => { items.clear(); },
  };
};

describe("featured finding preference", () => {
  it("partitions the hide by viewer, business, website and finding, and stores only opaque identifiers", () => {
    const review = reviewWithFinding();
    const report = review.investigations![0]!;
    const storageKey = featuredFindingPreference(scope, review, report)!;
    expect(storageKey).toMatch(/^ow-marketing-finding:v1:[0-9a-f]{64}$/);
    const storage = memoryStorage();
    expect(setFindingHidden(storage, storageKey, true)).toBe(true);
    expect(storage.getItem(storageKey)).toBe("1");
    expect(isFindingHidden(storage, storageKey)).toBe(true);
    for (const field of ["viewerId", "customerId", "siteId"] as const) {
      const other = featuredFindingPreference({ ...scope, [field]: "other" }, review, report)!;
      expect(isFindingHidden(storage, other)).toBe(false);
    }
    const otherRole = featuredFindingPreference(scope, review, { ...report, role: "search" })!;
    expect(isFindingHidden(storage, otherRole)).toBe(false);
    expect(setFindingHidden(storage, storageKey, false)).toBe(true);
    expect(isFindingHidden(storage, storageKey)).toBe(false);
  });

  it("shows changed material and leaves a newer hide intact if an old tab restores", () => {
    const review = reviewWithFinding();
    const report = review.investigations![0]!;
    const storageKey = featuredFindingPreference(scope, review, report)!;
    const storage = memoryStorage();
    setFindingHidden(storage, storageKey, true);
    const refreshed = featuredFindingPreference(scope, {
      ...review, investigationCycle: "cycle-2", evidence: [{ ...review.evidence![0]!, cycle: "cycle-2" }],
    }, report)!;
    const edited = featuredFindingPreference(scope, review, {
      ...report, findings: [{ ...finding, uncertainty: "Forms now have complete coverage." }],
    })!;
    const changedEvidence = featuredFindingPreference(scope, {
      ...review, evidence: [{ ...review.evidence![0]!, label: "Revised activity report" }],
    }, report)!;
    for (const updated of [refreshed, edited, changedEvidence]) {
      expect(updated).not.toBe(storageKey);
      expect(isFindingHidden(storage, updated)).toBe(false);
    }
    setFindingHidden(storage, edited, true);
    expect(setFindingHidden(storage, storageKey, false)).toBe(true);
    expect(isFindingHidden(storage, edited)).toBe(true);
  });

  it("fails open on unexpected or inaccessible browser storage", () => {
    const storage = memoryStorage();
    storage.setItem("key", "not-a-revision");
    expect(isFindingHidden(storage, "key")).toBe(false);
    const denied = () => { throw new Error("Storage denied"); };
    storage.getItem = denied;
    storage.setItem = denied;
    expect(isFindingHidden(storage, "key")).toBe(false);
    expect(setFindingHidden(storage, "key", true)).toBe(false);
    expect(setFindingHidden(storage, "key", false)).toBe(false);
  });
});

describe("Marketing Briefing", () => {
  it("renders the finding open for hydration and leaves the drill-down independent of the preference", () => {
    const data = workspace();
    const markup = renderToStaticMarkup(<MarketingBrief ctx={ctx} data={data} viewerId={scope.viewerId} />);
    expect(markup).toContain(finding.observation);
    expect(markup.match(/>Hide<\/button>/g)).toHaveLength(1);
    expect(markup).toContain('href="/c/business/marketing?siteId=site&amp;view=investigations&amp;role=analytics#finding-1"');
    expect(markup).toContain("Newsletter decisions couldn’t be checked");
    expect(markup).toContain("Work status is unavailable");
    expect(markup).toContain("Research is unavailable");
    const investigations = renderToStaticMarkup(<InvestigationsView ctx={ctx} data={data} role="analytics" />);
    expect(investigations).toContain('id="finding-1"');
    expect(investigations).toContain("Weekend activity");
    expect(investigations).not.toContain(">Hide</button>");
  });

  it("never offers to hide missing evidence, context-only findings or a finding without an authenticated scope", () => {
    const review = reviewWithFinding();
    const report = review.investigations![0]!;
    const cases = [
      workspace({ ...review, evidence: [] }),
      workspace({ ...review, investigations: [{ ...report, findings: [{ ...finding, sources: ["context"] }] }] }),
      workspace({ ...review, investigations: [{ ...report, findings: [{ ...finding, sources: [...finding.sources, "pages:missing"] }] }] }),
    ];
    for (const data of cases) {
      const markup = renderToStaticMarkup(<MarketingBrief ctx={ctx} data={data} viewerId={scope.viewerId} />);
      expect(markup).toContain(finding.observation);
      expect(markup).toContain("Finding and evidence");
      expect(markup).not.toContain(">Hide</button>");
    }
    expect(renderToStaticMarkup(<MarketingBrief ctx={ctx} data={workspace()} />)).not.toContain(">Hide</button>");
  });
});
