import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), readRuns: vi.fn(), readRun: vi.fn(), readLanes: vi.fn(),
  readAttention: vi.fn(), readCustomer: vi.fn(), readBindings: vi.fn(),
  readItems: vi.fn(), listOpportunities: vi.fn(), readActions: vi.fn(),
}));
vi.mock("@/lib/crawlseo-refs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crawlseo-refs")>();
  const { stepsFromBindings } = await import("./fixtures/crawlseo-refs-mock");
  return {
    ...actual,
    readCrawlseoRefs: async (database: unknown, customerId: string) =>
      actual.crawlseoRefsFrom(customerId, stepsFromBindings(await mocks.readBindings(database as never, customerId))),
  };
});
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.access }));
vi.mock("@/lib/db", () => ({ db: async () => ({}), isoDaysAgo: () => "2026-11-07T00:00:00.000Z" }));
vi.mock("@/lib/views", () => ({
  readRuns: mocks.readRuns, readRun: mocks.readRun, readLanes: mocks.readLanes,
  readAttention: mocks.readAttention, readCustomer: mocks.readCustomer, readBindings: mocks.readBindings,
}));
vi.mock("@/lib/content", () => ({ readItems: mocks.readItems }));
vi.mock("@/lib/crawlseo", () => ({ listOpportunities: mocks.listOpportunities }));
vi.mock("@/lib/autopilot-log", () => ({
  actionState: (action: { verdict: string; status: string | null }) => action.status === "verified" || action.status === "corrected" ? "done" : action.verdict === "held" ? "waiting" : action.verdict === "refused" ? "refused" : "failed",
  readActions: mocks.readActions,
  STATE_CHIP: { done: "succeeded", refused: "refused", waiting: "waiting_human", failed: "failed", working: "running" },
  STATE_TEXT: { done: "Done", refused: "Refused", waiting: "Waiting on you", failed: "Failed", working: "Sent, checking" },
}));
vi.mock("@/components/action-button", () => ({ ActionButton: ({ label }: { label: string }) => <button>{label}</button> }));
vi.mock("@/components/item-card", () => ({ ItemCard: ({ item }: { item: { title: string } }) => <article>{item.title}</article> }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import RunsPage from "../src/app/c/[customerId]/runs/page";
import RunPage from "../src/app/c/[customerId]/runs/[runId]/page";
import OverviewPage from "../src/app/c/[customerId]/overview/page";
import AutopilotPage from "../src/app/c/[customerId]/autopilot/page";

const run = {
  id: "run-fixture", lane: "articles", stage: "publish", status: "succeeded",
  startedAt: "2026-12-07T10:00:00Z", finishedAt: "2026-12-07T10:01:00Z",
  summary: "Published seasonal guide", errorCode: null, errorDetail: null, customerId: "fixture-account",
  customerName: "Fixture studio", customerKey: "wix_site:fixture", source: "editorial:home",
  sourceRef: "article-reference-with-a-long-value", trigger: "schedule", costMicros: 12000,
  raw: "source output", observedAt: "2026-12-07T10:02:00Z",
  artifacts: [{ kind: "url", label: "en", url: "https://example.test/guide", externalId: null, liveStatus: 301, liveLocation: "/", checkedAt: "2026-12-07T10:02:00Z" }],
};
const lane = {
  id: "articles", name: "Articles", description: "Editorial publishing", staleAfterH: 216,
  cycleStage: "cron", enabled: 1, scheduleText: "Mon 07:30 (article cron)", scheduleControlled: 0,
  adapter: "wix_blog", lastStatus: "failed", lastStartedAt: run.startedAt,
  lastSummary: "A factual channel result", lastCustomerId: "fixture-account", runs30d: 8,
  failed30d: 1, configured: true,
};
const action = {
  id: "action-1", customer_id: "fixture-account", site_id: "site-fixture",
  opportunity_id: "idea-1", title: "Clarify the delivery page", verdict: "held",
  reason: "The service area is not recorded.", instruction: "Add the supported delivery area.",
  question: "Which towns do you serve?", model: "fixture-model", status: null,
  verification: null, corrections: 0, created_at: "2026-12-07T09:00:00Z",
  steps: [{ kind: "checked", verdict: "unknown", detail: "Service area could not be verified.", instruction: null, message_id: null, model: null, created_at: "2026-12-07T09:00:00Z" }],
};
const item = { id: "content-1", title: "Published article" };

async function render(node: Promise<React.ReactNode>) {
  return renderToStaticMarkup(await node);
}
async function runs(query: Record<string, string | undefined> = {}) {
  return render(RunsPage({ params: Promise.resolve({ customerId: "fixture-account" }), searchParams: Promise.resolve(query) }));
}
async function overview() { return render(OverviewPage({ params: Promise.resolve({ customerId: "fixture-account" }) })); }
async function autopilot(filter?: string) {
  return render(AutopilotPage({ params: Promise.resolve({ customerId: "fixture-account" }), searchParams: Promise.resolve({ filter }) }));
}

describe("operations working surfaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("React", React);
    mocks.access.mockResolvedValue({});
    // Match the selected failed filter shown in the exported list fixture.
    mocks.readRuns.mockResolvedValue({ rows: [{ ...run, status: "failed", errorCode: "PUBLISH_FAILED" }], total: 1 });
    mocks.readRun.mockResolvedValue({ ...run });
    mocks.readLanes.mockResolvedValue([{ ...lane }]);
    mocks.readAttention.mockResolvedValue([{ kind: "live", tone: "error", text: "Fixture studio · articles: reported success, but its URL redirects", href: "/c/fixture-account/runs/run-fixture" }]);
    mocks.readCustomer.mockResolvedValue({ id: "fixture-account", name: "Fixture studio", domain: "example.test" });
    mocks.readBindings.mockResolvedValue([{ system: "crawlseo_project", value: "fixture-project", note: null }]);
    mocks.readItems.mockImplementation(async (_db: unknown, filter: { states: string[] }) => filter.states.includes("published") ? [item] : []);
    mocks.listOpportunities.mockResolvedValue({ items: [{ id: "idea-1", title: "Improve delivery page", pageUrl: "https://example.test/delivery", newPage: false, decisionReady: true }] });
    mocks.readActions.mockResolvedValue([{ ...action }]);
  });

  it("renders filtered runs with real result links and preserves filter context", async () => {
    const html = await runs({ lane: "articles", status: "failed", stage: "publish" });
    expect(html).toContain("Published seasonal guide");
    expect(html).toContain("/c/fixture-account/runs/run-fixture");
    expect(html).toContain("name=\"stage\"");
    expect(html).toContain("articles");
    expect(mocks.readRuns).toHaveBeenCalledWith({}, expect.objectContaining({ lane: "articles", status: "failed", stage: "publish" }));
  });

  it("distinguishes no matching activity from populated data", async () => {
    mocks.readRuns.mockResolvedValue({ rows: [], total: 0 });
    expect(await runs({ status: "failed" })).toContain("No runs match these filters.");
  });

  it("shows reported result separately from suspicious artifact redirect and bounds raw output", async () => {
    const html = await render(RunPage({ params: Promise.resolve({ customerId: "fixture-account", runId: run.id }) }));
    expect(html).toContain("Reported outcome · succeeded");
    expect(html.split("Published seasonal guide")).toHaveLength(2);
    expect(html).toContain("Output checks below show the recorded artifact status.");
    expect(html).toContain("At least one output redirects");
    expect(html).toContain("Raw output");
    expect(html).toContain("article-reference-with-a-long-value");
  });

  it("shows artifact-free/unknown detail without pretending a live check exists", async () => {
    mocks.readRun.mockResolvedValue({ ...run, status: "unknown", artifacts: [], raw: null, summary: null });
    const html = await render(RunPage({ params: Promise.resolve({ customerId: "fixture-account", runId: run.id }) }));
    expect(html).toContain("No artifact was recorded");
    expect(html).toContain("No output artifacts were recorded");
  });

  it("renders overview exceptions, channel facts, content and recommendation shortcuts", async () => {
    const html = await overview();
    expect(html).toContain("Channel status");
    expect(html).toContain("reported success, but its URL redirects");
    expect(html).toContain("Runs on the box&#x27;s own clock");
    expect(html).toContain("Published article");
    expect(html).toContain("Improve delivery page");
  });

  it("keeps overview empty and upstream failure states distinct", async () => {
    mocks.readAttention.mockResolvedValue([]);
    mocks.readItems.mockResolvedValue([]);
    mocks.listOpportunities.mockRejectedValue(new Error("offline"));
    const html = await overview();
    expect(html).toContain("No attention items are recorded");
    expect(html).toContain("Recommendation data could not be read");
    expect(html).toContain("No published items recorded");
  });

  it("renders autopilot questions, instruction disclosure and recorded verification timeline", async () => {
    const html = await autopilot();
    expect(html).toContain("Which towns do you serve?");
    expect(html).toContain("Instruction sent");
    expect(html).toContain("Service area could not be verified.");
    expect(html).toContain("Run once");
    expect(html).toContain("Waiting on you");
  });

  it("renders an empty autopilot ledger and filtered no-results state", async () => {
    mocks.readActions.mockResolvedValue([]);
    expect(await autopilot()).toContain("No recorded actions yet");
    mocks.readActions.mockResolvedValue([{ ...action }]);
    expect(await autopilot("failed")).toContain("Nothing in this filter");
  });

  it("exports representative fixture pages with the real production stylesheets linked", async () => {
    const dir = process.env.WORKSPACE_VISUAL_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const pages = {
      "runs-list": await runs({ lane: "articles", status: "failed" }),
      "runs-detail": await render(RunPage({ params: Promise.resolve({ customerId: "fixture-account", runId: run.id }) })),
      autopilot: await autopilot(),
    };
    for (const [name, body] of Object.entries(pages)) {
      const document = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/workspace-system.css"><link rel="stylesheet" href="/operations-workspace.css"></head><body><div class="shell owner-workspace"><div class="stage"><main><div class="page"><p class="note">Component fixture · sample data, not a live account</p>${body}</div></main></div></div></body></html>`;
      writeFileSync(`${dir}/${name}.html`, document);
    }
  });
});
