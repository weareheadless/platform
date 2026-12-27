import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workspace shows one review, and the press beside it is that review.
 *
 * The window and the toolbar used to be built from two different reads, so a held content change
 * could be on screen while the button published a source change (or nothing), and a change
 * belonging to another site of the same customer could take the window over. These tests render
 * the real workspace against a real database and hold the choice: the frame, the "Open preview"
 * link and the one press all name the same change.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  pressed: [] as { name: string; args: unknown[] }[],
  builds: [] as { siteId: string; staged: { sha?: string | null; tree?: string | null }; retry: boolean }[],
  failReviewHost: false,
  workingHosts: 0,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/components/refresh-while", () => ({
  RefreshWhile: ({ ms }: { ms?: number }) => React.createElement("span", { "data-refresh-while": String(ms ?? "") }),
}));
vi.mock("@/components/webmaster-chat", () => ({
  isWorking: () => false,
  WebmasterChat: () => <div className="chat-stub" />,
}));
vi.mock("@/components/plan-note", () => ({ planPrice: vi.fn(async () => null) }));
vi.mock("@/components/workspace-starting", () => ({
  WorkspaceStarting: ({ phase }: { phase: string }) =>
    React.createElement("div", { "data-workspace-starting": phase }),
}));
vi.mock("@/app/c/[customerId]/preview/actions", () => {
  const record = (name: string) =>
    Object.assign(async () => undefined, {
      bind: (_thisArg: unknown, ...args: unknown[]) => {
        state.pressed.push({ name, args });
        return async () => undefined;
      },
    });
  return {
    publishRevisionAction: record("publish"),
    stageRevisionAction: record("stage"),
    retryPublishAction: record("retry"),
    rollbackReleaseAction: record("rollback"),
  };
});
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
vi.mock("@/lib/site-agent-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-agent-api")>()),
  startReviewBuild: async (
    _database: unknown,
    siteId: string,
    staged: { sha?: string | null; tree?: string | null },
    options: { retry?: boolean } = {},
  ) => {
    state.builds.push({ siteId, staged, retry: options.retry ?? true });
  },
}));
vi.mock("@/lib/review-host", () => ({
  prepareWorkingHost: async (siteId: string) => {
    state.workingHosts++;
    return `w${(siteId === "site-h" ? "b" : "a").repeat(16)}.weareheadless.site`;
  },
  prepareReviewHost: async () => {
    if (state.failReviewHost) throw new Error("host mint failed");
    return `r${"c".repeat(16)}.weareheadless.site`;
  },
  forgetReviewHost: async () => undefined,
  forgetReviewHosts: async () => undefined,
  forgetWorkingHost: async () => undefined,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");


function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  for (const [id, url] of [
    ["site-a", "https://a.example.com"],
    ["site-a2", "https://a2.example.com"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES (?, 'tenant-a', ?, 'ready', 'emdash')")
      .run(id, url);
  }
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-h', 'tenant-a', 'https://h.example.com', 'ready', 'emdash', 'owner/site')")
    .run();
  state.database = database;
  state.sqlite = sqlite;
  return { database, sqlite };
}

async function proposal(database: import("@/lib/d1").D1Database, siteId: string, at: string, identity: string) {
  const { createProposal } = await import("@/lib/code-proposals");
  const created = await createProposal(database, {
    site_id: siteId,
    customer_id: "tenant-a",
    message: `A source change on ${siteId}`,
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px;\n+ gap: 12px;" }],
    preview: { html: [] },
    revision: { identity, state: "prepared", baseCommit: "db6e951", manifest: [], manifestTotal: 0, error: null, preparedAt: null },
    author: "owner",
  });
  state.sqlite.prepare("UPDATE code_proposals SET created_at = ? WHERE id = ?").run(at, created.id);
  return created;
}

/** Render the real workspace for one site, as the edit page does. */
async function render(siteId: string, extra: { refused?: string | null } = {}): Promise<string> {
  const { Workspace } = await import("@/components/workspace");
  const { readSiteForCustomer } = await import("@/lib/sites");
  const site = (await readSiteForCustomer(state.database, "tenant-a", siteId))!;
  const element = await Workspace({
    customerId: "tenant-a",
    site,
    messages: [],
    publishes: [],
    subscription: null,
    ...extra,
  });
  return renderToStaticMarkup(element);
}

function release(
  sqlite: Database.Database,
  input: { id: string; siteId?: string; repo: string; sha: string; at: string; state?: string; kind?: string; restores?: string | null; source?: string },
): void {
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, finished_at, kind, restores, source) VALUES (?, ?, NULL, ?, 'main', ?, ?, 'owner', ?, ?, ?, ?, ?)",
    )
    .run(
      input.id,
      input.siteId ?? "site-h",
      input.repo,
      input.sha,
      input.state ?? "succeeded",
      input.at,
      input.at,
      input.kind ?? "release",
      input.restores ?? null,
      input.source ?? "container",
    );
}

/** Any review frame the workspace itself would embed; it must be none now the window is live. */
function framed(markup: string): string[] {
  return [...new Set([...markup.matchAll(/\/preview\/([^/?&"]+)\/frame/g)].map((match) => match[1]!))];
}

function previewUrls(markup: string): { frame: string; open: string } {
  const unescape = (value: string) => value.replace(/&amp;/g, "&");
  const frame = unescape(markup.match(/<iframe[^>]*\ssrc="([^"]+)"/)?.[1] ?? "");
  const open = unescape(markup.match(/href="([^"]*)"[^>]*>Open preview/)?.[1] ?? "");
  return { frame, open };
}

/** The change whose review link the workspace toolbar offers, if any. */
function reviewLinks(markup: string): string[] {
  return [
    ...new Set(
      [...markup.matchAll(/href="[^"]*\/preview\/([^/?&"#]+)(?:\?[^"]*)?"[^>]*>Open preview/g)].map(
        (match) => match[1]!,
      ),
    ),
  ];
}

beforeEach(() => {
  // Keep the December 1 proposals inside the two-week review window.
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-14T12:00:00Z"));
  process.env.SESSION_SECRET = "test-secret";
  state.pressed.length = 0;
  state.builds.length = 0;
  state.failReviewHost = false;
  state.workingHosts = 0;
});

it("quotes the Stripe price per site and directs owners to checkout when unavailable", async () => {
  world();
  const { planPrice } = await import("@/components/plan-note");
  vi.mocked(planPrice).mockResolvedValueOnce("$49 USD a month").mockRejectedValueOnce(new Error("unavailable"));
  expect(await render("site-h")).toContain("$49 USD a month per site");
  expect(await render("site-h")).toContain("review the price for this site at checkout");
}, 20_000);

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the workspace's one review", () => {
  it("shows each site only its own change under the same customer", async () => {
    const { database } = world();
    const first = await proposal(database, "site-a", "2026-12-01T10:00:00Z", "rev-aaaabbbbccccdddd");
    const second = await proposal(database, "site-a2", "2026-12-01T11:00:00Z", "rev-eeeeffff00001111");

    const a = await render("site-a");
    expect(framed(a)).toEqual([]);
    expect(reviewLinks(a)).toEqual([first.id]);
    expect(previewUrls(a).frame).toBe("https://a.example.com/?v=0");
    expect(a).not.toContain(second.id);
    expect(a).toContain("Stage aaaabbbb");

    const b = await render("site-a2");
    expect(framed(b)).toEqual([]);
    expect(reviewLinks(b)).toEqual([second.id]);
    expect(b).not.toContain(first.id);
  }, 20_000);

  it("draws the newest source revision as the frame and the stage", async () => {
    const { database } = world();
    const older = await proposal(database, "site-a", "2026-12-01T10:00:00Z", "rev-0000111122223333");
    const source = await proposal(database, "site-a", "2026-12-01T11:00:00Z", "rev-aaaabbbbccccdddd");

    const html = await render("site-a");
    expect(framed(html)).toEqual([]);
    expect(reviewLinks(html)).toEqual([source.id]);
    expect(html).not.toContain(older.id);
    expect(previewUrls(html).frame).toBe("https://a.example.com/?v=0");
    // The press names the site's current revision.
    expect(html).toContain("Stage aaaabbbb");
  });

  it("never carries a content digest in the iframe URL and never restores content", async () => {
    const { database, sqlite } = world();
    const identity = "rev-abc1234567890a";
    const source = await proposal(database, "site-a", "2026-12-01T11:00:00Z", identity);
    const digest = "e".repeat(64);
    sqlite
      .prepare(
        `INSERT INTO site_reviews (id, site_id, customer_id, status, message, proposal_id, source_json,
           content_contract, content_digest, content_text, created_at, frozen_at)
         VALUES ('review-1', 'site-a', 'tenant-a', 'ready', 'A source change', ?, ?, 'content-v1', ?, ?, '2026-12-01T11:00:01Z', '2026-12-01T11:00:01Z')`,
      )
      .run(source.id, JSON.stringify({ identity }), digest, JSON.stringify({ settings: {}, menus: {}, entries: {} }));
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)")
      .run("site-a", "https://workspace.test/v1/workspace", "ws-token", "2026-12-10T00:00:00Z", "2026-12-10T00:00:00Z");
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("Not found", { status: 404 });
    });

    const { frame, open } = previewUrls(await render("site-a"));

    // The window draws the live working copy; the review is one click away on its page. Neither
    // URL carries a content digest and no frozen content is read.
    expect(frame).toMatch(/^https:\/\/w[a-z2-7]{16}\.weareheadless\.site\/$/);
    expect(frame).not.toContain("/frame");
    expect(open).toBe(`/c/tenant-a/preview/${source.id}?r=review-1`);
    expect(frame).not.toContain("c=");
    expect(open).not.toContain("c=");
  });

  it("offers rollback only for a verified container release from the site's own repository", async () => {
    const { sqlite } = world();
    release(sqlite, { id: "rel-live", repo: "owner/site", sha: "1".repeat(40), at: "2026-12-10T15:00:00Z" });
    release(sqlite, { id: "rel-old", repo: "owner/site", sha: "2".repeat(40), at: "2026-12-09T10:00:00Z" });
    expect(await render("site-h")).toContain("Roll back");

    // A legacy workflow row is not a platform rollback target.
    sqlite.prepare("UPDATE site_releases SET source = 'legacy' WHERE id = 'rel-old'").run();
    expect(await render("site-h")).not.toContain("Roll back");
  });

  it("offers one retry press for a failed retryable publish operation", async () => {
    const { database, sqlite } = world();
    const identity = "rev-aaaabbbbccccdddd";
    const source = await proposal(database, "site-a", "2026-12-14T11:50:00Z", identity);
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, error, requested_by, created_at, finished_at) VALUES ('op-failed', 'site-a', 'tenant-a', 'publish', ?, ?, 'failed', ?, 'the front upload was refused', 'owner', '2026-12-14T11:55:00Z', '2026-12-14T11:56:00Z')",
      )
      .run(
        source.id,
        review.id,
        JSON.stringify([
          { name: "upload", status: "failed", attempt: 1, detail: "the front upload was refused", outcome: null, retryable: true, updatedAt: null },
        ]),
      );
    sqlite.prepare("UPDATE site_reviews SET status = 'failed' WHERE id = ?").run(review.id);

    const html = await render("site-a");

    expect(html.match(/Try publishing again/g)).toHaveLength(1);
    expect(html).toContain("the front upload was refused");
    expect(state.pressed).toContainEqual({ name: "retry", args: ["tenant-a", "site-a", source.id, review.id] });
  });

  it("hides rollback while another publish operation is active and shows a refusal honestly", async () => {
    const { sqlite } = world();
    release(sqlite, { id: "rel-live", repo: "owner/site", sha: "1".repeat(40), at: "2026-12-10T15:00:00Z" });
    release(sqlite, { id: "rel-old", repo: "owner/site", sha: "2".repeat(40), at: "2026-12-09T10:00:00Z" });
    sqlite
      .prepare("INSERT INTO publish_operations (id, site_id, customer_id, status, steps_json, requested_by, created_at) VALUES ('op-1', 'site-h', 'tenant-a', 'running', '[]', 'owner', '2026-12-14T00:00:00Z')")
      .run();

    expect(await render("site-h")).not.toContain("Roll back");
    expect(await render("site-h", { refused: "A rollback is already running for this site." })).toContain(
      "A rollback is already running for this site.",
    );
  });

  it("binds the toolbar stage press to the current ready review", async () => {
    const { database, sqlite } = world();
    const identity = "rev-aaaabbbbccccdddd";
    const source = await proposal(database, "site-h", "2026-12-01T11:00:00Z", identity);
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, { id: "site-h", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-h', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    vi.stubGlobal("fetch", async () => new Response("Not found", { status: 404 }));

    const html = await render("site-h");

    expect(html).toContain("Stage aaaabbbb");
    expect(state.pressed).toContainEqual({ name: "stage", args: ["tenant-a", "site-h", source.id, review.id] });
  });

  it("binds the toolbar publish press to the current ready review", async () => {
    const { database, sqlite } = world();
    const identity = "rev-aaaabbbbccccdddd";
    const source = await proposal(database, "site-h", "2026-12-01T11:00:00Z", identity);
    const { markStaged } = await import("@/lib/code-proposals");
    await markStaged(database, source.id, {
      branch: `change/${identity}`,
      revision: identity,
      sha: "a".repeat(40),
      tree: "b".repeat(40),
    });
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, { id: "site-h", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      tree: "b".repeat(40),
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-h', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    vi.stubGlobal("fetch", async () => new Response("Not found", { status: 404 }));

    state.builds.length = 0;
    const html = await render("site-h");

    expect(html).toContain("Publish aaaabbbb");
    expect(state.pressed).toContainEqual({ name: "publish", args: ["tenant-a", "site-h", source.id, review.id] });
    // Both frames and the Open preview action use the staged review host, not the working host.
    expect(previewUrls(html).open).toBe("https://rcccccccccccccccc.weareheadless.site/");
    expect(previewUrls(html).frame).toBe(previewUrls(html).open);
    expect(state.workingHosts).toBe(0);
    expect(html).not.toContain(`/preview/${source.id}`);
    expect(html).toMatch(/href="https:\/\/rcccccccccccccccc\.weareheadless\.site\/"[^>]*target="_blank"/);
    expect(state.builds).toEqual([
      { siteId: "site-h", staged: { sha: "a".repeat(40), tree: "b".repeat(40) }, retry: false },
    ]);
  });

  it("does not substitute a working or live site when a staged review host cannot be minted", async () => {
    const { database, sqlite } = world();
    const identity = "rev-aaaabbbbccccdddd";
    const source = await proposal(database, "site-h", "2026-12-01T11:00:00Z", identity);
    const { markStaged } = await import("@/lib/code-proposals");
    await markStaged(database, source.id, {
      branch: `change/${identity}`,
      revision: identity,
      sha: "a".repeat(40),
      tree: "b".repeat(40),
    });
    const { recordReview } = await import("@/lib/site-reviews");
    await recordReview(database, { id: "site-h", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      tree: "b".repeat(40),
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-h', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    state.failReviewHost = true;

    const html = await render("site-h");

    expect(html).toContain("The staged review preview is unavailable. Refresh to retry");
    expect(html).not.toContain('src="https://wbbbbbbbbbbbbbbbb.weareheadless.site/');
    expect(html).not.toContain('src="https://h.example.com/');
    expect(state.workingHosts).toBe(0);
  });

  it("refreshes the editor while a publish operation is running and stops after it succeeds", async () => {
    const { database, sqlite } = world();
    const source = await proposal(database, "site-a", "2026-12-01T11:00:00Z", "rev-aaaabbbbccccdddd");
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, status, steps_json, requested_by, created_at) VALUES ('op-pub', 'site-a', 'tenant-a', 'publish', ?, 'running', '[]', 'owner', '2026-12-14T00:00:00Z')",
      )
      .run(source.id);

    const running = await render("site-a");
    expect(running).toContain("Publishing now. The result will land here and in the conversation when it finishes.");
    expect(running).toContain('data-refresh-while="2000"');

    sqlite.prepare("UPDATE publish_operations SET status = 'succeeded', finished_at = '2026-12-14T00:02:00Z' WHERE id = 'op-pub'").run();
    const done = await render("site-a");
    expect(done).not.toContain('data-refresh-while');
    expect(done).not.toContain("Publishing now. The result will land here and in the conversation when it finishes.");
  });

  it("refreshes the editor while a rollback operation is running", async () => {
    const { sqlite } = world();
    sqlite
      .prepare(
        "INSERT INTO publish_operations (id, site_id, customer_id, kind, status, steps_json, requested_by, created_at) VALUES ('op-rb', 'site-h', 'tenant-a', 'rollback', 'queued', '[]', 'owner', '2026-12-14T00:00:00Z')",
      )
      .run();

    const running = await render("site-h");
    expect(running).toContain("Publishing now. The result will land here and in the conversation when it finishes.");
    expect(running).toContain('data-refresh-while="2000"');

    sqlite.prepare("UPDATE publish_operations SET status = 'succeeded', finished_at = '2026-12-14T00:02:00Z' WHERE id = 'op-rb'").run();
    expect(await render("site-h")).not.toContain('data-refresh-while');
  });

  it("does not use an unrelated review or working copy when an active publish linkage mismatches", async () => {
    const { database, sqlite } = world();
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const source = await proposal(database, "site-a", "2026-12-14T11:50:00Z", "rev-aaaabbbbccccdddd");
    const foreign = await proposal(database, "site-a2", "2026-12-14T11:51:00Z", "rev-eeeeffff00001111");
    const { recordReview } = await import("@/lib/site-reviews");
    const foreignReview = await recordReview(database, { id: "site-a2", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: foreign.message,
      proposalId: foreign.id,
      identity: "rev-eeeeffff00001111",
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    sqlite
      .prepare("INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, requested_by, created_at) VALUES ('op-mismatch', 'site-a', 'tenant-a', 'publish', ?, ?, 'running', '[]', 'owner', '2026-12-14T11:54:00Z')")
      .run(source.id, foreignReview.id);

    const html = await render("site-a");
    expect(html).toContain("The staged review preview is unavailable while this publish is running.");
    expect(html).not.toContain("waaaaaaaaaaaaaaaa.weareheadless.site");
    expect(html).not.toContain("rcccccccccccccccc.weareheadless.site");
    expect(html).not.toContain(`Open preview`);
  });

  it("shows the live site and latest successful publish after a Wix change completes, even when its review is gone", async () => {
    const { database, sqlite } = world();
    const identity = "rev-aaaabbbbccccdddd";
    const source = await proposal(database, "site-h", "2026-12-01T11:00:00Z", identity);
    sqlite
      .prepare("UPDATE sites SET provider = 'wix' WHERE id = 'site-h'")
      .run();
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, { id: "site-h", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, run_url, created_at, finished_at, kind) VALUES ('rel-done', 'site-h', ?, 'owner/site', 'main', ?, 'succeeded', 'owner', 'https://github.com/owner/site/actions/runs/9', '2026-12-10T14:00:00Z', '2026-12-10T14:02:00Z', 'release')",
      )
      .run(source.id, "1".repeat(40));
    sqlite.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?").run(source.id);
    sqlite.prepare("DELETE FROM site_reviews WHERE id = ?").run(review.id);

    const html = await render("site-h");
    expect(html).not.toContain("The Wix preview is unavailable");
    expect(html).not.toContain("Ask in chat for a new preview");
    expect(html).toContain("Live now. Released by your site");
    expect(html).toContain("own build at 14:02 UTC.");
    expect(html).toContain('href="https://github.com/owner/site/actions/runs/9"');
    expect(html).toContain('src="https://h.example.com/?v=rel-done"');
    expect(html).not.toContain(`/preview/${source.id}`);
    expect(html).not.toContain('data-refresh-while');

    // A stale proposed row whose release already succeeded is finished too.
    sqlite.prepare("UPDATE code_proposals SET status = 'proposed' WHERE id = ?").run(source.id);
    const stale = await render("site-h");
    expect(stale).not.toContain("The Wix preview is unavailable");
    expect(stale).toContain("Live now. Released by your site");
    expect(stale).toContain("own build at 14:02 UTC.");
  });


  it("opens on the live working copy of a site with a workspace, with its review only behind the link", async () => {
    const { database, sqlite } = world();
    const identity = "rev-abc1234567890a";
    const source = await proposal(database, "site-a", "2026-12-01T11:00:00Z", identity);
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity,
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    vi.stubGlobal("fetch", async () => new Response("Not found", { status: 404 }));

    const html = await render("site-a");
    const { frame, open } = previewUrls(html);

    expect(framed(html)).toEqual([]);
    expect(frame).toBe("https://waaaaaaaaaaaaaaaa.weareheadless.site/");
    expect(html).not.toContain("sandbox=");
    expect(html).toContain("Working copy");
    expect(open).toBe(`/c/tenant-a/preview/${source.id}?r=${review.id}`);
  });

  it("keeps the staged review preview through publish, then shows live or explicit failure", async () => {
    const { database, sqlite } = world();
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    release(sqlite, {
      id: "rel-previous",
      siteId: "site-a",
      repo: "owner/site",
      sha: "3".repeat(40),
      at: "2026-12-14T10:00:00Z",
    });
    const older = await proposal(database, "site-a", "2026-12-14T11:40:00Z", "rev-older0000000000");
    const source = await proposal(database, "site-a", "2026-12-14T11:50:00Z", "rev-abc1234567890a");
    const { markStaged } = await import("@/lib/code-proposals");
    await markStaged(database, source.id, {
      branch: "change/rev-abc1234567890a",
      revision: "rev-abc1234567890a",
      sha: "a".repeat(40),
      tree: "b".repeat(40),
    });
    const { recordReview } = await import("@/lib/site-reviews");
    const stored = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: source.message,
      proposalId: source.id,
      identity: "rev-abc1234567890a",
      baseCommit: "db6e951",
      tree: "b".repeat(40),
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 1, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
      .run();
    sqlite
      .prepare("INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, requested_by, created_at, started_at) VALUES ('op-pub', 'site-a', 'tenant-a', 'publish', ?, ?, 'running', '[]', 'owner', '2026-12-14T11:54:00Z', '2026-12-14T11:54:00Z')")
      .run(source.id, stored.id);
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, kind, source, progress_step, progress_status, progress_at) VALUES ('rel-run', 'site-a', ?, 'owner/site', 'main', ?, 'running', 'owner', '2026-12-14T11:55:00Z', 'release', 'container', 'build', 'running', '2026-12-14T11:56:00Z')")
      .run(source.id, "1".repeat(40));
    // The press claimed the review and started the container publish: the proposal is released,
    // so the old workspace dropped its review frame and fell back to the pre-change live site.
    sqlite.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?").run(source.id);
    sqlite.prepare("UPDATE site_reviews SET status = 'publishing' WHERE id = ?").run(stored.id);
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ sandbox: { state: "starting", warm: false } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const running = await render("site-a");
    expect(previewUrls(running).frame).toBe("https://rcccccccccccccccc.weareheadless.site/");
    expect(running).not.toContain(older.id);
    expect(running).toContain("publishProgress");
    expect(running).toContain("Publishing · Build");
    expect(running).toContain('aria-valuenow="1"');
    expect(running).toContain("5m 00s");
    expect(running).not.toContain('src="https://a.example.com');
    expect(running).not.toContain("data-workspace-starting");
    sqlite.prepare("UPDATE site_agents SET conversation_id = NULL WHERE site_id = 'site-a'").run();

    sqlite.prepare("UPDATE code_proposals SET staged_tree = ? WHERE id = ?").run("c".repeat(40), source.id);
    const malformed = await render("site-a");
    expect(malformed).toContain("The staged review preview is unavailable while this publish is running.");
    expect(malformed).not.toContain("waaaaaaaaaaaaaaaa.weareheadless.site");
    expect(malformed).not.toContain("rcccccccccccccccc.weareheadless.site");
    expect(malformed).not.toContain("Open preview");
    sqlite.prepare("UPDATE code_proposals SET staged_tree = ? WHERE id = ?").run("b".repeat(40), source.id);

    sqlite
      .prepare("UPDATE site_releases SET state = 'succeeded', finished_at = '2026-12-14T12:01:00Z', published_url = 'https://a.example.com', progress_step = 'verify-live', progress_status = 'succeeded' WHERE id = 'rel-run'")
      .run();
    const doneWhileOperationActive = await render("site-a");
    expect(previewUrls(doneWhileOperationActive).frame).toBe("https://a.example.com/?v=rel-run");
    expect(doneWhileOperationActive).not.toContain("Working copy");
    sqlite
      .prepare("UPDATE publish_operations SET status = 'succeeded', finished_at = '2026-12-14T12:01:00Z' WHERE id = 'op-pub'")
      .run();
    const done = await render("site-a");
    expect(previewUrls(done).frame).toBe("https://a.example.com/?v=rel-run");
    expect(done).toContain("Live ✓");
    expect(done).toContain("Live now. Released by your site");

    const newer = await proposal(database, "site-a", "2026-12-14T12:01:30Z", "rev-newer0000000000");
    const newerEdit = await render("site-a");
    expect(previewUrls(newerEdit).frame).toBe("https://waaaaaaaaaaaaaaaa.weareheadless.site/");
    sqlite.prepare("DELETE FROM code_proposals WHERE id = ?").run(newer.id);

    sqlite
      .prepare("UPDATE site_releases SET state = 'failed', finished_at = '2026-12-14T12:02:00Z', detail = 'the front upload was refused', progress_step = 'upload', progress_status = 'failed' WHERE id = 'rel-run'")
      .run();
    sqlite
      .prepare("UPDATE publish_operations SET status = 'failed', error = 'the front upload was refused', finished_at = '2026-12-14T12:02:00Z' WHERE id = 'op-pub'")
      .run();
    sqlite.prepare("UPDATE site_reviews SET status = 'failed' WHERE id = ?").run(stored.id);
    const failed = await render("site-a");
    expect(previewUrls(failed).frame).toBe("https://a.example.com/?v=rel-previous");
    expect(failed).toContain("Showing the last verified live site; the attempted publish failed.");
    expect(failed).not.toContain("data-workspace-starting");
    expect(failed).not.toContain("Try publishing again");
    expect(failed).not.toContain("This publish failed. Its staged review preview is unavailable");
    expect(failed).toContain("Publish failed");
    expect(failed).toContain("the front upload was refused");
    expect(failed).toContain("Dismiss");

    const newerFailedEdit = await proposal(database, "site-a", "2026-12-14T12:03:00Z", "rev-afterfail000000");
    const afterFailure = await render("site-a");
    expect(afterFailure).toContain("Working copy");
    expect(previewUrls(afterFailure).frame).toContain("waaaaaaaaaaaaaaaa.weareheadless.site");
    expect(afterFailure).not.toContain("This publish failed. Its staged review preview is unavailable");
    expect(newerFailedEdit.id).not.toBe(source.id);
  });

  it("shows an honest terminal failure without inventing a retry or live site", async () => {
    const { database, sqlite } = world();
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const source = await proposal(database, "site-a", "2026-12-14T11:50:00Z", "rev-no-live0000000");
    const { recordReview } = await import("@/lib/site-reviews");
    const review = await recordReview(database, {
      id: "site-a",
      customer_id: "tenant-a",
      provider: "emdash",
      code_repo: "owner/site",
    } as never, {
      message: source.message,
      proposalId: source.id,
      identity: "rev-no-live0000000",
      baseCommit: "db6e951",
      author: "owner",
    });
    sqlite
      .prepare("INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, error, requested_by, created_at, finished_at) VALUES ('op-no-live', 'site-a', 'tenant-a', 'publish', ?, ?, 'failed', '[]', 'build failed', 'owner', '2026-12-14T11:54:00Z', '2026-12-14T12:02:00Z')")
      .run(source.id, review.id);
    sqlite.prepare("UPDATE site_reviews SET status = 'failed' WHERE id = ?").run(review.id);

    const html = await render("site-a");
    expect(previewUrls(html).frame).toBe("");
    expect(html).toContain("This publish failed. Its staged review preview is unavailable.");
    expect(html).not.toContain("Showing the last verified live site");
    expect(html).not.toContain("Try publishing again");
    expect(html).toContain("build failed");
  });
})
