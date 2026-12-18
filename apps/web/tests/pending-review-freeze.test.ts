import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { finishTurn } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A held content change is rendered by the workspace as its own durable review.
 *
 * When an ordinary hosted turn holds a draft or menu change, the pending row is the change the
 * owner approves. The workspace already has a source revision (a content-only edit does not move
 * it), so the proposed content is built once with the held calls, frozen into one site_reviews row
 * tied to that pending change, and restored to the workspace. A freezes that fails is logged only:
 * the pending change survives and the turn's reply is exactly what it would have been, leaving the
 * existing HTML-sketch path in place.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  workspace: [] as { method: string; path: string; body: string | null }[],
  preparedIdentity: "rev-1a2b3c4d5e6f7a8b" as string | null,
  failBuild: false,
  logged: [] as string[],
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: {}, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
}));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));
vi.mock("@/lib/snapshots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/snapshots")>()),
  takeSnapshot: async () => ({ snapshotId: null }),
}));
vi.mock("@/lib/dashboard-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboard-context")>()),
  readDashboardFacts: async () => ({}),
  dashboardSnapshot: () => "",
}));
vi.mock("@/lib/turn-briefing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/turn-briefing")>()),
  readBriefing: async () => "",
}));
// The site's authenticated content reads without a signing key: the fetch below answers the paths.
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    if (!answered.ok) throw new Error(`${path} → ${answered.status}`);
    return answered.json();
  },
}));

const json = { "content-type": "application/json" };

beforeEach(() => {
  state.workspace = [];
  state.preparedIdentity = "rev-1a2b3c4d5e6f7a8b";
  state.failBuild = false;
  state.logged = [];
  const fixture = testDatabase();
  state.database = fixture.database;
  state.sqlite = fixture.sqlite;
  seedTenant(fixture.sqlite, "tenant-a");
  fixture.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture Site', 'https://site.test', 'ready', 'emdash', 'owner/site')",
    )
    .run();
  fixture.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  fixture.sqlite
    .prepare(
      "INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('asked', 'site-a', 'user', 'Make the spring offer longer.', 'owner', '2026-12-13T10:00:00Z')",
    )
    .run();

  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map((arg) => String(arg)).join(" "));
  });
  vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
    state.logged.push(args.map((arg) => String(arg)).join(" "));
  });

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "site.test") {
      if (url.pathname === "/_emdash/api/mcp") {
        if (state.failBuild) return new Response("site unavailable", { status: 500 });
        const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
        const args = call.params?.arguments ?? {};
        const answer =
          call.params?.name === "menu_list"
            ? [{ name: "primary", label: "Primary" }]
            : call.params?.name === "menu_get"
              ? { name: args.name, label: "Primary", items: [{ id: "m1", label: "Home", type: "custom", customUrl: "/" }] }
              : { title: "Fixture Site" };
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/_emdash/api/schema/collections") {
        return new Response(JSON.stringify({ items: [{ slug: "pages", urlPattern: "/{slug}" }] }), { status: 200, headers: json });
      }
      const content = url.pathname.split("/_emdash/api/content/")[1];
      if (content === "pages") {
        return new Response(JSON.stringify({ items: [{ id: "pg_home" }], nextCursor: null }), { status: 200, headers: json });
      }
      if (content === "pages/pg_home") {
        return new Response(
          JSON.stringify({
            item: {
              id: "pg_home",
              slug: "home",
              status: "published",
              published_at: "2026-03-01T00:00:00Z",
              data: { title: "Spring offers, extended" },
              liveData: { title: "Spring offers" },
              liveRevisionId: "live-1",
              draftRevisionId: "draft-1",
            },
          }),
          { status: 200, headers: json },
        );
      }
      if (content && !content.includes("/")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200, headers: json });
      }
      return new Response(JSON.stringify({ item: null }), { status: 200, headers: json });
    }

    if (url.hostname === "workspace.test") {
      state.workspace.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        body: typeof init?.body === "string" ? init.body : null,
      });
      if (url.pathname.endsWith("/prepare")) {
        return new Response(JSON.stringify(state.preparedIdentity ? { identity: state.preparedIdentity } : {}), {
          status: 200,
          headers: json,
        });
      }
      if (url.pathname.endsWith("/review-content")) {
        if ((init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ error: "this revision has no review content yet" }), { status: 404, headers: json });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { digest?: string };
        return new Response(JSON.stringify({ ok: true, digest: body.digest, bytes: 16 }), { status: 200, headers: json });
      }
      return new Response(JSON.stringify({ error: "unexpected workspace route" }), { status: 404, headers: json });
    }

    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Fixture Site",
  url: "https://site.test",
  status: "ready",
  provider: "emdash",
  code_repo: "owner/site",
} as never;

function turn(database: import("@/lib/d1").D1Database) {
  return {
    database,
    site,
    token: "",
    complete: null,
    runPhoto: null,
    deadline: Date.now() + 60_000,
    usedPhotos: new Set<string>(),
    touched: new Map([["pages:pg_home", { collection: "pages", id: "pg_home" }]]),
    live: new Set<string>(),
    connector: { provider: "emdash" },
    proposals: new Set<string>(),
    writes: new Set<string>(),
    holds: [],
  } as never;
}

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

type ReviewRow = {
  id: string;
  change_id: string | null;
  proposal_id: string | null;
  message: string;
  source_json: string | null;
  content_contract: string | null;
  content_digest: string | null;
  content_text: string | null;
  calls_json: string;
  bases_json: string;
  author: string | null;
  frozen_at: string | null;
};

function answer(): { body: string; cards_json: string | null } | undefined {
  return state.sqlite!
    .prepare("SELECT body, cards_json FROM chat_messages WHERE role = 'assistant' ORDER BY rowid DESC LIMIT 1")
    .get() as { body: string; cards_json: string | null } | undefined;
}

describe("freezing a held change's review at hold time", () => {
  it("creates one durable review linked to the pending change, with the proposed draft content", async () => {
    const reply = "I extended the spring offer.";
    await finishTurn(state.database, site, {} as never, turn(state.database), reply, "owner", Promise.resolve(null), "asked");

    const pending = state.sqlite!.prepare("SELECT id, message, calls_json FROM pending_changes").get() as {
      id: string;
      message: string;
      calls_json: string;
    };
    const calls = JSON.parse(pending.calls_json) as { tool: string; expect?: unknown }[];
    expect(calls).toMatchObject([{ tool: "publish_draft", expect: { live_revision: "live-1", draft_revision: "draft-1" } }]);

    const rows = state.sqlite!.prepare("SELECT * FROM site_reviews").all() as ReviewRow[];
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.change_id).toBe(pending.id);
    expect(row.proposal_id).toBeNull();
    expect(row.message).toBe(pending.message);
    expect(row.author).toBe("owner");
    expect(JSON.parse(row.source_json!)).toEqual({ identity: "rev-1a2b3c4d5e6f7a8b" });
    expect(row.frozen_at).not.toBeNull();
    expect(row.content_contract).toBe("content-v1");
    expect(row.content_digest).toBe(sha(row.content_text!));
    // The body carries the held draft's words, not the live page's.
    const body = JSON.parse(row.content_text!) as { entries: { pages?: { id: string; data: { title: string } }[] } };
    expect(body.entries.pages?.find((entry) => entry.id === "home")?.data.title).toBe("Spring offers, extended");
    expect(JSON.parse(row.calls_json)).toEqual(calls);
    expect(JSON.parse(row.bases_json)).toEqual({ calls: calls.map((call) => call.expect ?? null) });

    // The workspace was asked to prepare once and was handed the exact stored bytes.
    const prepare = state.workspace.filter((call) => call.path.endsWith("/prepare"));
    expect(prepare).toHaveLength(1);
    expect(prepare[0]!.method).toBe("POST");
    const posts = state.workspace.filter((call) => call.path.endsWith("/review-content") && call.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]!.body!)).toEqual({ digest: row.content_digest, content_text: row.content_text });
    // The turn's own answer is unchanged and the card still offers the pending change.
    expect(answer()?.body).toBe(reply);
    expect(JSON.parse(answer()?.cards_json ?? "[]")).toMatchObject([{ kind: "pending", id: pending.id }]);
  });

  it("returns the same row when the same change and identity freeze again", async () => {
    await finishTurn(state.database, site, {} as never, turn(state.database), "Done.", "owner", Promise.resolve(null), "asked");
    const row = state.sqlite!.prepare("SELECT * FROM site_reviews").get() as ReviewRow;
    const pending = state.sqlite!.prepare("SELECT id, message, calls_json FROM pending_changes").get() as {
      id: string;
      message: string;
      calls_json: string;
    };
    const calls = JSON.parse(pending.calls_json) as { expect?: unknown }[];
    const { freezeReview } = await import("@/lib/site-reviews");

    const again = await freezeReview(state.database, site, {
      message: pending.message,
      changeId: pending.id,
      identity: "rev-1a2b3c4d5e6f7a8b",
      calls,
      bases: { calls: calls.map((call) => call.expect ?? null) },
      author: "owner",
      content: {
        contract: "content-v1",
        digest: row.content_digest!,
        body: JSON.parse(row.content_text!),
      },
    });

    expect(again.id).toBe(row.id);
    expect((state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_reviews").get() as { n: number }).n).toBe(1);
  });

  it("records a failed review linked to the pending change when freezing fails, leaving the reply and pending row intact", async () => {
    state.failBuild = true;
    const reply = "I extended the spring offer.";
    await finishTurn(state.database, site, {} as never, turn(state.database), reply, "owner", Promise.resolve(null), "asked");

    // The pending change still exists and the turn's reply is unchanged.
    const pending = state.sqlite!.prepare("SELECT id, status FROM pending_changes").get() as { id: string; status: string };
    expect(pending.status).toBe("pending");
    const rows = state.sqlite!.prepare("SELECT * FROM site_reviews").all() as (ReviewRow & {
      status: string;
      error: string | null;
      content_digest: string | null;
      content_text: string | null;
      content_contract: string | null;
    })[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.change_id).toBe(pending.id);
    expect(rows[0]!.error).toBeTruthy();
    expect(rows[0]!.error).toContain("site unavailable");
    expect(rows[0]!.content_digest).toBeNull();
    expect(rows[0]!.content_text).toBeNull();
    expect(rows[0]!.content_contract).toBeNull();
    expect(answer()?.body).toBe(reply);
    expect(JSON.parse(answer()?.cards_json ?? "[]")).toMatchObject([
      { kind: "pending", id: pending.id, href: expect.stringContaining(`?r=${rows[0]!.id}`) },
    ]);
    expect(state.logged.join("\n")).toContain("could not freeze the held change's review");
  });

  it("records a failed review when the workspace is unavailable, and does nothing when the site has no repository", async () => {
    state.sqlite!.prepare("DELETE FROM site_agents").run();
    await finishTurn(state.database, site, {} as never, turn(state.database), "Done.", "owner", Promise.resolve(null), "asked");

    const pending = state.sqlite!.prepare("SELECT id FROM pending_changes").get() as { id: string };
    const rows = state.sqlite!.prepare("SELECT id, change_id, status, error FROM site_reviews").all() as {
      id: string;
      change_id: string | null;
      status: string;
      error: string | null;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ change_id: pending.id, status: "failed" });
    expect(rows[0]!.error).toContain("workspace is not available");
    expect(state.workspace).toEqual([]);
    expect(state.sqlite!.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 1 });

    // A fresh world with a workspace but no repository: legacy sketch path, no freeze and no workspace call.
    state.sqlite!.prepare("DELETE FROM pending_changes").run();
    state.sqlite!.prepare("DELETE FROM site_reviews").run();
    state.sqlite!
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
      )
      .run();
    await finishTurn(
      state.database,
      { ...(site as Record<string, unknown>), code_repo: null } as never,
      {} as never,
      turn(state.database),
      "Done again.",
      "owner",
      Promise.resolve(null),
      "asked",
    );
    expect(state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toMatchObject({ n: 0 });
    expect(state.workspace).toEqual([]);
  });

  it("keeps a held content change and the turn's code proposal in SEPARATE reviews and cards", async () => {
    const { createProposal } = await import("@/lib/code-proposals");
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Also tighten the header spacing",
      branch: "webmaster/tighten-header-1",
      url: "https://github.com/owner/site/pull/3",
      pull_request: true,
      files: [{ path: "src/Header.astro", find: "gap: 14px", replace: "gap: 12px" }],
      preview: null,
      author: "owner",
    });
    const splitTurn = turn(state.database) as unknown as { proposals: Set<string> };
    splitTurn.proposals.add(proposal.id);

    await finishTurn(state.database, site, {} as never, splitTurn as never, "Updated the offer and the spacing.", "owner", Promise.resolve(null), "asked");

    const pending = state.sqlite!.prepare("SELECT id, status FROM pending_changes").get() as { id: string; status: string };
    expect(pending.status).toBe("pending");
    const rows = state.sqlite!.prepare("SELECT * FROM site_reviews").all() as ReviewRow[];
    // Only the content change has a frozen review; the code proposal is its own separate review/card.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ change_id: pending.id, proposal_id: null });
    expect(rows[0]!.content_digest).toBe(sha(rows[0]!.content_text!));
    const cards = JSON.parse(answer()?.cards_json ?? "[]") as { kind?: string; id?: string; href?: string }[];
    expect(cards).toHaveLength(2);
    const pendingCard = cards.find((card) => card.kind === "pending");
    const proposalCard = cards.find((card) => card.kind === "proposal");
    expect(pendingCard).toMatchObject({ id: pending.id, href: expect.stringContaining(`?r=${rows[0]!.id}`) });
    expect(proposalCard).toMatchObject({ id: proposal.id });
    expect(cards.every((card) => !(card.kind === "pending" && card.id === proposal.id))).toBe(true);
  });

  it("keeps every code proposal separate when a turn also held content", async () => {
    const { createProposal } = await import("@/lib/code-proposals");
    const base = {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Spacing change",
      url: "https://github.com/owner/site/pull/3",
      pull_request: true,
      files: [{ path: "src/Header.astro", find: "gap: 14px", replace: "gap: 12px" }],
      preview: null,
      author: "owner",
    };
    const first = await createProposal(state.database, { ...base, message: "First spacing change", branch: "webmaster/first-1", url: "https://github.com/owner/site/pull/3" });
    const second = await createProposal(state.database, { ...base, message: "Second spacing change", branch: "webmaster/second-1", url: "https://github.com/owner/site/pull/4" });
    const splitTurn = turn(state.database) as unknown as { proposals: Set<string> };
    splitTurn.proposals.add(first.id);
    splitTurn.proposals.add(second.id);

    await finishTurn(state.database, site, {} as never, splitTurn as never, "Updated the offer and the spacing.", "owner", Promise.resolve(null), "asked");

    const pending = state.sqlite!.prepare("SELECT id FROM pending_changes").get() as { id: string };
    const rows = state.sqlite!.prepare("SELECT * FROM site_reviews").all() as ReviewRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ change_id: pending.id, proposal_id: null });
    const cards = JSON.parse(answer()?.cards_json ?? "[]") as { kind?: string; id?: string; href?: string }[];
    expect(cards).toHaveLength(3);
    expect(cards.find((card) => card.kind === "pending")).toMatchObject({ id: pending.id, href: expect.stringContaining(`/preview/${pending.id}?r=`) });
    expect(cards.find((card) => card.kind === "proposal" && card.id === first.id)).toBeTruthy();
    expect(cards.find((card) => card.kind === "proposal" && card.id === second.id)).toBeTruthy();
  });
});
