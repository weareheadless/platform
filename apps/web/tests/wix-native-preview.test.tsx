import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Dashboard half of the native Wix code review preview.
 *
 * Freezing a Wix code proposal asks the workspace runtime once for the prepared revision's native
 * Wix preview, stores its validated https URL on the exact review row, and fails the review (with
 * no preview URL) when that request is refused. The preview page and workspace draw only that
 * stored URL, never the local revision frame, and stale/wrong/superseded reviews stay closed.
 * No real Wix service is called: every fetch is mocked.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  fetchCalls: [] as { url: string; method: string; authorization: string | null }[],
  previewAnswer: { status: 200, body: {} as unknown },
  currentRevision: { identity: "rev-1a2b3c4d5e6f7a8b", state: "prepared", base_commit: "db6e9511475f4061130c57ca453a1ae959652e14" } as Record<string, unknown> | null,
  logged: [] as string[],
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

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const NATIVE = "https://preview.wix.com/site/preview-123";
const DIFF = "- gap: 14px;\n+ gap: 12px;";

const json = { "content-type": "application/json" };

function world(provider: "wix" | "emdash" = "wix") {
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://site.test', 'ready', ?, 'owner/site')",
    )
    .run(provider);
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  return made;
}

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  state.fetchCalls = [];
  state.previewAnswer = { status: 200, body: { url: NATIVE, previewId: "preview-abc" } };
  state.currentRevision = { identity: IDENTITY, state: "prepared", base_commit: BASE };
  state.logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map(String).join(" "));
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    state.fetchCalls.push({
      url: url.toString(),
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
    });
    if (url.hostname === "workspace.test" && url.pathname.endsWith("/preview") && (init?.method ?? "GET") === "GET") {
      return new Response(
        JSON.stringify({ attempt: state.currentRevision, serving: state.currentRevision }),
        { status: 200, headers: json },
      );
    }
    if (url.hostname === "workspace.test" && url.pathname.endsWith("/wix-preview")) {
      const body = state.previewAnswer.body;
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status: state.previewAnswer.status,
        headers: json,
      });
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500, headers: json });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function working(diff = DIFF, identity = IDENTITY, tree = "tree-workspace-1") {
  return {
    dirty: true,
    files: ["src/Header.astro"],
    diff,
    patch: null,
    revision: { identity, state: "prepared", base_commit: BASE, tree },
  } as never;
}

async function siteRow() {
  const { readSiteById } = await import("@/lib/sites");
  return (await readSiteById(state.database, "site-a"))!;
}

async function proposal(siteId = "site-a", identity = IDENTITY) {
  const { createProposal } = await import("@/lib/code-proposals");
  return createProposal(state.database, {
    site_id: siteId,
    customer_id: "tenant-a",
    message: "Narrow the header",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: DIFF }],
    preview: null,
    revision: {
      identity,
      state: "prepared",
      baseCommit: BASE,
      tree: "tree-workspace-1",
      manifest: [],
      manifestTotal: 0,
      error: null,
      preparedAt: null,
    },
    author: "owner",
  });
}

const contentBody = {
  contract: "content-v1" as const,
  digest: "",
  body: { settings: {}, menus: {}, entries: {} },
};

async function freezeProposal(proposalId: string, previewUrl: string | null, identity = IDENTITY) {
  const { freezeReview } = await import("@/lib/site-reviews");
  const site = await siteRow();
  return freezeReview(state.database, site, {
    message: "Narrow the header",
    proposalId,
    identity,
    baseCommit: BASE,
    tree: "tree-workspace-1",
    previewUrl,
    author: "owner",
    calls: [],
    content: contentBody,
  });
}

describe("requesting the native Wix preview from the workspace runtime", () => {
  it("posts to the encoded revision route with the bearer token and returns typed url/previewId", async () => {
    world();
    const { requestWixPreview } = await import("@/lib/site-agent-api");
    const agent = {
      siteId: "site-a",
      baseUrl: "https://workspace.test/v1/workspace",
      token: "ws-token",
      conversationId: 7,
    };

    await expect(requestWixPreview(agent, "rev/a b")).resolves.toEqual({ url: NATIVE, previewId: "preview-abc" });
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]).toMatchObject({
      url: "https://workspace.test/v1/workspace/revision/rev%2Fa%20b/wix-preview",
      method: "POST",
      authorization: "Bearer ws-token",
    });
  });

  it("throws the runtime's error sentence on non-2xx and rejects malformed or non-https answers", async () => {
    world();
    const { requestWixPreview } = await import("@/lib/site-agent-api");
    const agent = {
      siteId: "site-a",
      baseUrl: "https://workspace.test/v1/workspace",
      token: "ws-token",
      conversationId: 7,
    };

    state.previewAnswer = { status: 422, body: { error: "the checkout has local changes" } };
    await expect(requestWixPreview(agent, IDENTITY)).rejects.toThrow("the checkout has local changes");

    state.previewAnswer = { status: 200, body: { url: "http://preview.wix.com/site/preview-123", previewId: "p1" } };
    await expect(requestWixPreview(agent, IDENTITY)).rejects.toThrow("valid https");

    state.previewAnswer = { status: 200, body: { url: NATIVE } };
    await expect(requestWixPreview(agent, IDENTITY)).rejects.toThrow("preview id");
  });
});

describe("freezing a Wix code review stores the native preview", () => {
  it("requests the preview once, saves the validated URL on the exact review, and reuses it", async () => {
    world("wix");
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();

    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");

    const rows = state.sqlite
      .prepare("SELECT id, status, preview_url, source_json FROM site_reviews")
      .all() as { id: string; status: string; preview_url: string | null; source_json: string | null }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ready", preview_url: NATIVE });
    expect(JSON.parse(rows[0]!.source_json!)).toEqual({
      identity: IDENTITY,
      base_commit: BASE,
      tree: "tree-workspace-1",
    });
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]).toMatchObject({
      url: `https://workspace.test/v1/workspace/revision/${encodeURIComponent(IDENTITY)}/wix-preview`,
      method: "POST",
      authorization: "Bearer ws-token",
    });

    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");
    const again = state.sqlite.prepare("SELECT id, preview_url FROM site_reviews").all() as { id: string; preview_url: string | null }[];
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: rows[0]!.id, preview_url: NATIVE });
    expect(state.fetchCalls).toHaveLength(1);
  });

  it("updates the exact reusable review row when a legacy row has no preview URL", async () => {
    world("wix");
    const proposalRow = await proposal();
    const old = await freezeProposal(proposalRow.id, null);
    expect(old.status).toBe("ready");
    expect(old.preview_url).toBeNull();

    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();
    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");

    const rows = state.sqlite.prepare("SELECT id, status, preview_url FROM site_reviews").all() as {
      id: string;
      status: string;
      preview_url: string | null;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, status: "ready", preview_url: NATIVE });
    expect(state.fetchCalls).toHaveLength(1);
  });

  it("records a failed review with no preview URL when the runtime refuses or returns a bad answer", async () => {
    world("wix");
    state.previewAnswer = { status: 500, body: { error: "wix preview exited 1" } };
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();

    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");

    const rows = state.sqlite
      .prepare("SELECT status, preview_url, error, source_json FROM site_reviews")
      .all() as { status: string; preview_url: string | null; error: string | null; source_json: string | null }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.preview_url).toBeNull();
    expect(rows[0]!.error).toContain("wix preview exited 1");
    expect(JSON.parse(rows[0]!.source_json!)).toEqual({
      identity: IDENTITY,
      base_commit: BASE,
      tree: "tree-workspace-1",
    });
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_reviews WHERE status = 'ready'").get()).toMatchObject({ n: 0 });
  });

  it("leaves the EmDash freeze path unchanged with no Wix preview request", async () => {
    world("emdash");
    state.sqlite.prepare("DELETE FROM site_agents").run();
    const proposalRow = await proposal();
    const existing = await freezeProposal(proposalRow.id, null);
    expect(existing.status).toBe("ready");

    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();
    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");

    const rows = state.sqlite.prepare("SELECT id, status, preview_url FROM site_reviews").all() as {
      id: string;
      status: string;
      preview_url: string | null;
    }[];
    expect(rows).toEqual([{ id: existing.id, status: "ready", preview_url: null }]);
    expect(state.fetchCalls).toEqual([]);
  });
});

describe("showing only the stored native Wix preview", () => {
  it("exposes nativePreviewUrl on the read model and renders it in the preview page instead of the local frame", async () => {
    world("wix");
    const proposalRow = await proposal();
    const review = await freezeProposal(proposalRow.id, NATIVE);
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, proposalRow.id, review);
    expect(shown?.nativePreviewUrl).toBe(NATIVE);
    expect(shown?.approvalProblem).toBeNull();
    expect(shown?.previewProblem).toBeNull();

    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const element = await PreviewPage({
      params: Promise.resolve({ customerId: "tenant-a", proposalId: proposalRow.id }),
      searchParams: Promise.resolve({ r: review.id }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain(`src="${NATIVE}"`);
    expect(html).toContain(`href="${NATIVE}"`);
    expect(html).not.toContain(`/preview/${proposalRow.id}/frame`);
    expect(state.fetchCalls).toEqual([]);
  });

  it("offers Publish for the staged Wix preview and queues that exact review on click", async () => {
    world("wix");
    const row = await proposal();
    const review = await freezeProposal(row.id, NATIVE);
    const { markStaged } = await import("@/lib/code-proposals");
    await markStaged(state.database, row.id, {
      revision: IDENTITY, branch: "webmaster/header", sha: "a".repeat(40), tree: "tree-workspace-1",
    });
    const jobs = await import("@/lib/site-jobs");
    const enqueue = vi.spyOn(jobs, "enqueueSiteJob").mockResolvedValue("queued");
    const { Workspace } = await import("@/components/workspace");
    const html = renderToStaticMarkup(await Workspace({
      customerId: "tenant-a", site: await siteRow(), messages: [], publishes: [], snapshots: [], subscription: null,
    }));
    expect(html).toContain(`src="${NATIVE}"`);
    expect(html).toContain(`Publish ${IDENTITY.slice(4, 12)}`);
    expect(enqueue).not.toHaveBeenCalled();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    await publishRevisionAction("tenant-a", "site-a", row.id, review.id);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(state.sqlite.prepare("SELECT review_id, proposal_id FROM publish_operations").get())
      .toEqual({ review_id: review.id, proposal_id: row.id });
  });

  it.each(["absent", "starting", "failed"] as const)("renders the saved native frame and link when the sandbox is %s", async (status) => {
    world("wix");
    const proposalRow = await proposal();
    await freezeProposal(proposalRow.id, NATIVE);
    const api = await import("@/lib/site-agent-api");
    const sandbox = vi.spyOn(api, "readSandbox").mockResolvedValue({ state: status, warm: null });
    const { Workspace } = await import("@/components/workspace");
    const site = await siteRow();
    const element = await Workspace({
      customerId: "tenant-a",
      site,
      messages: [],
      publishes: [],
      snapshots: [],
      subscription: null,
    });
    const html = renderToStaticMarkup(element);
    expect(sandbox).toHaveBeenCalled();
    expect(html).toContain(`src="${NATIVE}"`);
    expect(html).toContain(`href="${NATIVE}"`);
    expect(html).not.toContain(`/preview/${proposalRow.id}/frame`);
    expect(html).toContain("Stage ");
  });

  it("fails closed on a sketch, invalid URL, wrong review and superseded review", async () => {
    world("wix");
    const proposalRow = await proposal();
    const review = await freezeProposal(proposalRow.id, NATIVE);
    const { readChange } = await import("@/lib/change-view");
    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");

    const wrong = await proposal();
    const wrongReview = await freezeProposal(wrong.id, NATIVE, "rev-different00000000");
    const shownWrong = await readChange(state.database, proposalRow.id, wrongReview);
    expect(shownWrong?.nativePreviewUrl).toBeNull();
    expect(shownWrong?.approvalProblem).toContain("The Wix preview is unavailable");

    await expect(
      PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: proposalRow.id }),
        searchParams: Promise.resolve({ r: wrongReview.id }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    state.sqlite.prepare("UPDATE site_reviews SET status = 'superseded' WHERE id = ?").run(review.id);
    const supersededHtml = renderToStaticMarkup(
      await PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId: proposalRow.id }),
        searchParams: Promise.resolve({ r: review.id }),
      }),
    );
    expect(supersededHtml).toContain("This review has been replaced by a newer change.");
    expect(supersededHtml).not.toContain(`<iframe`);
    expect(supersededHtml).not.toContain(NATIVE);

    const shownSuperseded = await readChange(state.database, proposalRow.id, { ...review, status: "superseded" });
    expect(shownSuperseded?.nativePreviewUrl).toBeNull();
    expect(shownSuperseded?.approvalProblem).toBeTruthy();

    const invalid = await freezeProposal(proposalRow.id, NATIVE);
    state.sqlite.prepare("UPDATE site_reviews SET preview_url = 'http://preview.wix.com/site/not-https' WHERE id = ?").run(invalid.id);
    const shownInvalid = await readChange(state.database, proposalRow.id);
    expect(shownInvalid?.nativePreviewUrl).toBeNull();
    expect(shownInvalid?.approvalProblem).toContain("The Wix preview is unavailable");

    expect(state.fetchCalls).toEqual([]);
  });

  async function settle(action: Promise<unknown>): Promise<void> {
    await action.catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return;
      throw error;
    });
  }

  async function failedPreview(message = "Narrow the header", identity = IDENTITY, tree = "tree-workspace-1") {
    state.previewAnswer = { status: 404, body: { error: "preview route missing" } };
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();
    await recordWorkingCopy(state.database, site, message, "Done.", working(DIFF, identity, tree), "owner");
    const proposal = state.sqlite.prepare("SELECT id FROM code_proposals ORDER BY rowid DESC LIMIT 1").get() as { id: string };
    const failed = state.sqlite
      .prepare("SELECT id, status, error, source_json FROM site_reviews ORDER BY rowid DESC LIMIT 1")
      .get() as { id: string; status: string; error: string | null; source_json: string | null };
    return { site, proposalId: proposal.id, failed };
  }

  it("prepares a failed native Wix preview again for the same revision, then the review is approvable", async () => {
    world("wix");
    const { site, proposalId, failed } = await failedPreview();
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("preview route missing");
    const note = state.sqlite
      .prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
      .get() as { body: string };
    expect(note.body).toContain("Prepare preview again");
    expect(note.body).not.toContain("Ask for the change again");

    const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
    const html = renderToStaticMarkup(
      await PreviewPage({
        params: Promise.resolve({ customerId: "tenant-a", proposalId }),
        searchParams: Promise.resolve({ r: failed.id }),
      }),
    );
    expect(html).toContain("Prepare preview again");
    expect(html).not.toContain("Ask for the change again");

    state.previewAnswer = { status: 200, body: { url: NATIVE, previewId: "preview-abc" } };
    state.fetchCalls = [];
    const jobs = await import("@/lib/site-jobs");
    const enqueue = vi.spyOn(jobs, "enqueueSiteJob").mockResolvedValue("queued");
    const { retryPreviewAction, publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");

    await settle(retryPreviewAction("tenant-a", "site-a", proposalId, failed.id));

    expect(state.fetchCalls.filter((call) => call.url.endsWith("/wix-preview"))).toHaveLength(1);
    const reviews = state.sqlite
      .prepare("SELECT id, status, preview_url, source_json FROM site_reviews ORDER BY rowid")
      .all() as { id: string; status: string; preview_url: string | null; source_json: string | null }[];
    const ready = reviews.find((review) => review.status === "ready")!;
    expect(ready).toMatchObject({ preview_url: NATIVE });
    expect(JSON.parse(ready.source_json!)).toEqual({ identity: IDENTITY, base_commit: BASE, tree: "tree-workspace-1" });
    // The failed review stays as history; the proposal still names the same revision identity.
    expect(reviews.filter((review) => review.status === "failed")).toHaveLength(1);
    const proposal = state.sqlite.prepare("SELECT preview_json FROM code_proposals WHERE id = ?").get(proposalId) as {
      preview_json: string;
    };
    expect(JSON.parse(proposal.preview_json).revision.identity).toBe(IDENTITY);

    // The existing approve path accepts the prepared review unchanged.
    await publishRevisionAction("tenant-a", "site-a", proposalId, ready.id);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(state.sqlite.prepare("SELECT review_id, proposal_id, status FROM publish_operations").get()).toMatchObject({
      review_id: ready.id,
      proposal_id: proposalId,
      status: "queued",
    });
    expect(state.sqlite.prepare("SELECT status FROM site_reviews WHERE id = ?").get(ready.id)).toMatchObject({
      status: "publishing",
    });
    expect(site.id).toBe("site-a");
  });

  it("refuses to prepare a failed preview again when its revision is no longer the workspace's current prepared revision", async () => {
    world("wix");
    const { proposalId, failed } = await failedPreview();
    state.currentRevision = { identity: "rev-9999888877776666", state: "prepared", base_commit: BASE, tree: "tree-other" };
    state.previewAnswer = { status: 200, body: { url: NATIVE, previewId: "preview-abc" } };
    state.fetchCalls = [];
    const { retryPreviewAction } = await import("@/app/c/[customerId]/preview/actions");

    await settle(retryPreviewAction("tenant-a", "site-a", proposalId, failed.id));

    expect(state.fetchCalls.filter((call) => call.url.endsWith("/wix-preview"))).toHaveLength(0);
    const reviews = state.sqlite.prepare("SELECT status FROM site_reviews ORDER BY rowid").all() as { status: string }[];
    expect(reviews).toEqual([{ status: "failed" }]);
    const note = state.sqlite
      .prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
      .get() as { body: string };
    expect(note.body).toContain("no longer the workspace's current prepared revision");
  });

  it("creates one review when two presses prepare the failed preview again at once", async () => {
    world("wix");
    const { proposalId, failed } = await failedPreview();
    state.previewAnswer = { status: 200, body: { url: NATIVE, previewId: "preview-abc" } };
    state.fetchCalls = [];
    const { retryPreviewAction } = await import("@/app/c/[customerId]/preview/actions");

    await Promise.all([
      settle(retryPreviewAction("tenant-a", "site-a", proposalId, failed.id)),
      settle(retryPreviewAction("tenant-a", "site-a", proposalId, failed.id)),
    ]);

    const rows = state.sqlite.prepare("SELECT status FROM site_reviews ORDER BY rowid").all() as { status: string }[];
    expect(rows.filter((row) => row.status === "ready")).toHaveLength(1);
    expect(rows.filter((row) => row.status === "failed")).toHaveLength(1);
    expect(rows).toHaveLength(2);
    expect(state.fetchCalls.filter((call) => call.url.endsWith("/wix-preview"))).toHaveLength(1);
  });

  it("keeps the change's ready review when a turn prepares a new revision with the same exact source tree", async () => {
    world("wix");
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();
    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");
    const before = state.sqlite
      .prepare("SELECT id, status, preview_url, source_json FROM site_reviews ORDER BY rowid")
      .all() as { id: string; status: string; preview_url: string | null; source_json: string | null }[];
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ status: "ready", preview_url: NATIVE });

    state.fetchCalls = [];
    await recordWorkingCopy(
      state.database,
      site,
      "What are your opening hours?",
      "Tuesday to Sunday.",
      working(DIFF, "rev-9f8e7d6c5b4a3210", "tree-workspace-1"),
      "owner",
    );

    const after = state.sqlite
      .prepare("SELECT id, status, preview_url, source_json FROM site_reviews ORDER BY rowid")
      .all() as { id: string; status: string; preview_url: string | null; source_json: string | null }[];
    expect(after).toEqual(before);
    expect(state.fetchCalls.filter((call) => call.url.endsWith("/wix-preview"))).toHaveLength(0);
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages").get()).toMatchObject({ n: 0 });
    const proposal = state.sqlite.prepare("SELECT preview_json FROM code_proposals WHERE site_id = 'site-a'").get() as {
      preview_json: string;
    };
    expect(JSON.parse(proposal.preview_json).revision.identity).toBe(IDENTITY);
  });

  it("supersedes the old ready review when the newly prepared revision's exact source tree differs", async () => {
    world("wix");
    const { recordWorkingCopy } = await import("@/lib/webmaster");
    const site = await siteRow();
    await recordWorkingCopy(state.database, site, "Narrow the header", "Done.", working(), "owner");
    const old = state.sqlite.prepare("SELECT id FROM site_reviews ORDER BY rowid DESC LIMIT 1").get() as { id: string };
    state.previewAnswer = { status: 200, body: { url: "https://preview.wix.com/site/preview-456", previewId: "preview-456" } };
    state.fetchCalls = [];

    await recordWorkingCopy(
      state.database,
      site,
      "Also change the padding",
      "Done.",
      working(DIFF, "rev-9f8e7d6c5b4a3210", "tree-workspace-2"),
      "owner",
    );

    const rows = state.sqlite
      .prepare("SELECT id, status, preview_url, superseded_by, source_json FROM site_reviews ORDER BY rowid")
      .all() as {
      id: string;
      status: string;
      preview_url: string | null;
      superseded_by: string | null;
      source_json: string | null;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: old.id, status: "superseded", superseded_by: rows[1]!.id });
    expect(rows[1]).toMatchObject({ status: "ready", preview_url: "https://preview.wix.com/site/preview-456" });
    expect(JSON.parse(rows[1]!.source_json!)).toEqual({
      identity: "rev-9f8e7d6c5b4a3210",
      base_commit: BASE,
      tree: "tree-workspace-2",
    });
    expect(state.fetchCalls.filter((call) => call.url.endsWith("/wix-preview"))).toHaveLength(1);
  });

  it("keeps Wix mixed and held changes refused even with a stored preview URL", async () => {
    world("wix");
    const { createPending } = await import("@/lib/site-pending");
    const { freezeReview } = await import("@/lib/site-reviews");
    const site = await siteRow();
    const change = await createPending(
      state.database,
      site,
      "Change the words",
      [
        {
          tool: "content_update",
          args: { collection: "SiteText", id: "row-1", data: { en: "New words" } },
          swaps: [{ find: "Old words", replace: "New words", all: true }],
          expect: { en: "Old words" },
        },
      ],
      "owner",
    );
    const review = await freezeReview(state.database, site, {
      message: change.message,
      changeId: change.id,
      identity: "rev-held1234567890",
      previewUrl: NATIVE,
      author: "owner",
      calls: change.calls,
      content: contentBody,
    });
    const { readChange } = await import("@/lib/change-view");
    const shown = await readChange(state.database, change.id, review);
    expect(shown?.nativePreviewUrl).toBeNull();
    expect(shown?.approvalProblem).toContain("content or menu changes");
    expect(shown?.previewProblem).toBe(shown?.approvalProblem);
  });
});
