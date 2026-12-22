import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A review is code or content, never both: freezing (or recording a failed freeze of) a review that
 * names a code proposal and a content change together is refused before any row is written.
 */

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  workspace: [] as { method: string; path: string; body: string | null }[],
  prepare: null as Record<string, unknown> | null,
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
  state.prepare = { identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-workspace-1" };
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
      "INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('asked', 'site-a', 'user', 'Update the offer and spacing.', 'owner', '2026-12-13T10:00:00Z')",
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
    if (url.hostname === "site.test") {
      if (url.pathname === "/_emdash/api/mcp") {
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
        return new Response(JSON.stringify(state.prepare ?? {}), { status: 200, headers: json });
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

describe("code and content are frozen separately, never as one mixed review", () => {
  it("refuses to freeze a review that names both a code proposal and a content change", async () => {
    const { freezeReview, recordFailedReview } = await import("@/lib/site-reviews");
    const { readSiteById } = await import("@/lib/sites");
    const site = (await readSiteById(state.database, "site-a"))!;
    await expect(
      freezeReview(state.database, site, {
        message: "Mixed",
        proposalId: "proposal-1",
        changeId: "change-1",
        identity: IDENTITY,
        author: "owner",
      }),
    ).rejects.toThrow(/cannot combine/);
    await expect(
      recordFailedReview(state.database, site, {
        message: "Mixed",
        proposalId: "proposal-1",
        changeId: "change-1",
        identity: IDENTITY,
        author: "owner",
        error: "failed",
      }),
    ).rejects.toThrow(/cannot combine/);
    expect(state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toMatchObject({ n: 0 });
  });
});
