import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteJob } from "@/lib/site-jobs";

/**
 * A workspace revision that is still preparing is normal, not a provenance failure.
 *
 * The dashboard keeps the change waiting, re-reads the workspace's revision state, and only
 * freezes a ready review once it is prepared. A revision that never becomes prepared records one
 * failed review after the bounded attempts, and that failed review can be prepared again once the
 * revision is ready.
 */

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const NATIVE = "https://preview.wix.com/site/preview-123";
const DIFF = "- gap: 14px;\n+ gap: 12px;";
const json = { "content-type": "application/json" };

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  sent: [] as { body: SiteJob; options?: { delaySeconds?: number } }[],
  revision: null as Record<string, unknown> | null,
  fetchCalls: [] as string[],
  logged: [] as string[],
}));

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  state.sent = [];
  state.revision = { identity: IDENTITY, state: "preparing", base_commit: BASE, tree: "tree-ready" };
  state.fetchCalls = [];
  state.logged = [];
});

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      SITE_JOBS: {
        send: async (body: SiteJob, options?: { delaySeconds?: number }) => {
          state.sent.push({ body, options });
        },
      },
    },
    ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) },
  }),
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/webmaster-chat", () => ({
  isWorking: () => false,
  WebmasterChat: () => <div className="chat-stub" />,
}));
vi.mock("@/components/plan-note", () => ({ planPrice: async () => null }));
vi.mock("@/app/c/[customerId]/opportunities/site-actions", () => ({
  buyDomainAction: async () => undefined,
  checkDomainAction: async () => undefined,
  connectDomainAction: async () => undefined,
  deleteSiteAction: async () => undefined,
  disconnectDomainAction: async () => undefined,
  manageBillingAction: async () => undefined,
  searchDomainAction: async () => undefined,
  subscribeAction: async () => undefined,
}));
vi.mock("@/app/c/[customerId]/site/[siteId]/history/actions", () => ({ undoHistoryAction: async () => undefined }));
vi.mock("@/lib/sandbox-actions", () => ({ preparePreviewAction: async () => undefined }));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function world() {
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://site.test', 'ready', 'wix', 'owner/site')",
    )
    .run();
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map(String).join(" "));
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    state.fetchCalls.push(url.toString());
    if (url.hostname === "workspace.test" && url.pathname.endsWith("/preview") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ attempt: state.revision, serving: null }), { status: 200, headers: json });
    }
    if (url.hostname === "workspace.test" && url.pathname.endsWith("/wix-preview")) {
      return new Response(JSON.stringify({ url: NATIVE, previewId: "preview-1" }), { status: 200, headers: json });
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500, headers: json });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function working(rev: Record<string, unknown>) {
  return {
    dirty: true,
    files: ["src/components/views/AboutView.astro"],
    diff: DIFF,
    patch: null,
    revision: rev,
  } as never;
}

async function siteRow() {
  const { readSiteById } = await import("@/lib/sites");
  return (await readSiteById(state.database, "site-a"))!;
}

function reviews() {
  return state.sqlite!
    .prepare("SELECT id, status, proposal_id, error, source_json FROM site_reviews ORDER BY rowid")
    .all() as { id: string; status: string; proposal_id: string | null; error: string | null; source_json: string | null }[];
}

function messages() {
  return state.sqlite!
    .prepare("SELECT role, body, author FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid")
    .all() as { role: string; body: string; author: string | null }[];
}

function proposalRow() {
  return state.sqlite!
    .prepare("SELECT id, preview_json FROM code_proposals WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
    .get() as { id: string; preview_json: string };
}

async function startPreparing() {
  world();
  const { recordWorkingCopy } = await import("@/lib/webmaster");
  const site = await siteRow();
  await recordWorkingCopy(
    state.database,
    site,
    "Center the page heading",
    "Done.",
    working({ identity: IDENTITY, state: "preparing", base_commit: BASE }),
    "owner",
  );
  return { site, proposal: proposalRow() };
}

describe("a review whose workspace revision is still preparing", () => {
  it("shows Preparing the preview, waits, then freezes one ready review once prepared", async () => {
    const { proposal } = await startPreparing();

    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.body).toMatchObject({
      kind: "review-freeze",
      siteId: "site-a",
      proposalId: proposal.id,
      identity: IDENTITY,
      attempt: 1,
    });
    expect(state.sent[0]!.options).toEqual({ delaySeconds: 60 });
    expect(reviews()).toHaveLength(0);
    expect(messages()).toEqual([]);

    const { readChange } = await import("@/lib/change-view");
    const shown = await readChange(state.database, proposal.id);
    expect(shown?.previewProblem).toBe("Preparing the preview…");
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const html = renderToStaticMarkup(
      await PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain("Preparing the preview…");
    expect(html).not.toContain("Ask for the change again");
    expect(html).not.toContain("could not be prepared");

    state.revision = { identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-ready" };
    const { runSiteJob } = await import("@/lib/site-jobs");
    await runSiteJob(state.sent[0]!.body, { database: state.database });

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ready", proposal_id: proposal.id, error: null });
    expect(JSON.parse(rows[0]!.source_json!)).toEqual({ identity: IDENTITY, base_commit: BASE, tree: "tree-ready" });
    expect(messages()).toEqual([]);
    expect(state.sent).toHaveLength(1);
    const saved = JSON.parse(proposalRow().preview_json).revision;
    expect(saved).toMatchObject({ identity: IDENTITY, state: "prepared", baseCommit: BASE, tree: "tree-ready" });
  });

  it("records one failed review after the bounded attempts, then prepares it again once ready", async () => {
    const { site, proposal } = await startPreparing();

    const { runSiteJob } = await import("@/lib/site-jobs");
    let processed = 0;
    while (processed < state.sent.length && processed < 30) {
      await runSiteJob(state.sent[processed]!.body, { database: state.database });
      processed += 1;
    }
    expect(processed).toBe(15);
    expect(state.sent.map((entry) => (entry.body as Extract<SiteJob, { kind: "review-freeze" }>).attempt)).toEqual(
      Array.from({ length: 15 }, (_, index) => index + 1),
    );
    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.error).toContain("still preparing");
    const notes = messages().filter((message) => message.author === "webmaster");
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toContain("still preparing");
    expect(notes[0]!.body).toContain("Prepare preview again");
    expect(notes[0]!.body).not.toContain("Ask for the change again");

    state.revision = { identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-ready" };
    const { retryFailedProposalPreview } = await import("@/lib/webmaster");
    const retried = await retryFailedProposalPreview(state.database, site, proposal.id, rows[0]!.id, "owner");
    expect(retried.status).toBe("ready");
    const after = reviews();
    expect(after.filter((review) => review.status === "ready")).toHaveLength(1);
    expect(after.filter((review) => review.status === "failed")).toHaveLength(1);
    expect(JSON.parse(after.find((review) => review.status === "ready")!.source_json!)).toEqual({
      identity: IDENTITY,
      base_commit: BASE,
      tree: "tree-ready",
    });
    expect(JSON.parse(proposalRow().preview_json).revision.state).toBe("prepared");
  });

  it("freezes one review for duplicate follow-up messages", async () => {
    await startPreparing();
    state.revision = { identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-ready" };
    const { runSiteJob } = await import("@/lib/site-jobs");
    const job = state.sent[0]!.body;
    await Promise.all([runSiteJob(job, { database: state.database }), runSiteJob(job, { database: state.database })]);

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("ready");
    expect(state.fetchCalls.filter((url) => url.endsWith("/wix-preview"))).toHaveLength(1);
  });

  it("validates the review-freeze queue message", async () => {
    const { isSiteJobMessage } = await import("@/lib/site-jobs");
    expect(isSiteJobMessage({ kind: "review-freeze", siteId: "site-1", proposalId: "p-1", identity: IDENTITY, attempt: 1 })).toBe(true);
    expect(isSiteJobMessage({ kind: "review-freeze", siteId: "site-1", proposalId: "p-1", identity: IDENTITY })).toBe(false);
    expect(isSiteJobMessage({ kind: "review-freeze", siteId: "site-1", proposalId: "", identity: IDENTITY, attempt: 1 })).toBe(false);
    expect(isSiteJobMessage({ kind: "review-freeze", siteId: "site-1", proposalId: "p-1", identity: "", attempt: 1 })).toBe(false);
    expect(isSiteJobMessage({ kind: "review-freeze", siteId: "site-1", proposalId: "p-1", identity: IDENTITY, attempt: -1 })).toBe(false);
  });
});
