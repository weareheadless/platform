import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  auth: null as null | { ok: true; claims: { sub: string } } | { ok: false; status: number; message: string },
  calls: [] as { method: string; path: string; body: string | null }[],
  publishedOnly: true,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async (_request: Request, scope?: string) =>
    scope === "read" ? state.auth : { ok: false, status: 403, message: "Forbidden" },
}));
vi.mock("@/lib/env", () => ({ requireSetting: async () => "{}", setting: async () => undefined }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: {} }) }));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token-fixture",
}));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    if (!answered.ok) throw new SiteApiError(`${path} → ${answered.status}`, answered.status);
    return answered.json();
  },
}));

import { POST as contentPost } from "@/app/api/internal/site-content/route";
import { testDatabase } from "./fixtures/fake-d1";

const REPO = "weareheadless/site-1-site";

function seed() {
  const made = testDatabase();
  state.database = made.database;
  made.sqlite.prepare("INSERT INTO customers (id, name) VALUES ('cust-1', 'Customer 1')").run();
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://site-1.weareheadless.site', 'ready', 'emdash', 'platform', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(REPO);
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, code_repo, created_at, updated_at) VALUES ('site-2', 'cust-1', 'Other', 'https://site-2.weareheadless.site', 'ready', 'emdash', 'platform', 'weareheadless/other-site', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  return made;
}

const entries: Record<string, { id: string; slug?: string; published_at?: string; status: string; data?: Record<string, unknown>; liveData?: Record<string, unknown> }[]> = {
  pages: [
    { id: "pg_home", slug: "home", published_at: "2026-01-01T00:00:00.000Z", status: "published", data: { title: "Home", content: [] } },
    { id: "pg_draft", slug: "draft", status: "draft", data: { title: "Draft" } },
    { id: "pg_about", slug: "about", published_at: "2026-01-02T00:00:00.000Z", status: "published", data: { title: "About", content: [] } },
  ],
};

function serveLite() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      state.calls.push({ method: init?.method ?? "GET", path: url.pathname, body: init?.body ? String(init.body) : null });
      if (url.pathname.endsWith("/_emdash/api/mcp")) {
        const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
        const args = call.params?.arguments ?? {};
        const answer =
          call.params?.name === "menu_list"
            ? [{ name: "primary", label: "Primary" }]
            : call.params?.name === "menu_get"
              ? { name: args.name, label: "Primary", items: [{ id: "m1", label: "Home", type: "custom", customUrl: "/", parentId: null }] }
              : { title: "Fixture Site", tagline: "A fixture" };
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/_emdash/api/schema/collections") {
        return Response.json({ items: [{ slug: "pages", urlPattern: "/{slug}" }] });
      }
      const rest = url.pathname.split("/_emdash/api/content/")[1];
      if (rest) {
        const [collection, id] = rest.split("/");
        const list = entries[collection ?? ""] ?? [];
        return Response.json(
          id
            ? { item: list.find((entry) => entry.id === id) ?? null }
            : { items: list.map((entry) => ({ id: entry.id })), nextCursor: null },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    }),
  );
}

function post(body: unknown): Promise<Response> {
  return contentPost(
    new Request("https://platform.test/api/internal/site-content", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  seed();
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  state.calls = [];
  serveLite();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/site-content", () => {
  it("answers content-v1 for the tenant's own platform site from published content only", async () => {
    const site = await post({ siteId: "site-1", repository: REPO, fn: "site", args: { menus: "all" } });
    expect(site.status).toBe(200);
    expect(await site.json()).toEqual({
      settings: { title: "Fixture Site", tagline: "A fixture" },
      menus: { primary: { name: "primary", label: "Primary", items: [{ id: "m1", label: "Home", url: "/" }] } },
    });

    const list = await post({ siteId: "site-1", repository: REPO, fn: "entries", args: { collection: "pages", order: "asc" } });
    expect(list.status).toBe(200);
    expect((await list.json()).entries.map((entry: { id: string }) => entry.id)).toEqual(["home", "about"]);

    const entry = await post({ siteId: "site-1", repository: REPO, fn: "entry", args: { collection: "pages", slug: "home" } });
    expect(entry.status).toBe(200);
    expect(await entry.json()).toMatchObject({ entry: { id: "home", data: { title: "Home", slug: "home", published_at: "2026-01-01T00:00:00.000Z" } } });

    // Only read routes were called: the route never writes to the CMS.
    expect(state.calls.every((call) => !/\/(publish|save|update)$/.test(call.path) && call.method !== "PUT" && call.method !== "DELETE")).toBe(true);
  });

  it("refuses another tenant's site, another repository and a non-platform site before any EmDash read", async () => {
    const foreign = await post({ siteId: "site-1", repository: REPO, fn: "site", args: {} });
    expect(foreign.status).toBe(200);

    state.auth = { ok: true, claims: { sub: "cust-2" } };
    state.calls = [];
    const otherTenant = await post({ siteId: "site-1", repository: REPO, fn: "site", args: {} });
    expect(otherTenant.status).toBe(404);
    expect(state.calls).toEqual([]);

    state.auth = { ok: true, claims: { sub: "cust-1" } };
    for (const body of [
      { siteId: "site-2", repository: REPO, fn: "site", args: {} },
      { siteId: "site-1", repository: "weareheadless/other-site", fn: "site", args: {} },
      { siteId: "site-1", repository: REPO, fn: "publish", args: {} },
      { siteId: "site-1", repository: REPO, fn: "entry", args: { collection: "pages" } },
      { repository: REPO, fn: "site", args: {} },
    ]) {
      const refused = await post(body);
      expect([400, 404]).toContain(refused.status);
    }
    expect(state.calls).toEqual([]);
  });

  it("requires a read-scoped gateway caller and refuses before reading the site", async () => {
    state.auth = { ok: false, status: 401, message: "Unauthorized" };
    const answer = await post({ siteId: "site-1", repository: REPO, fn: "site", args: {} });
    expect(answer.status).toBe(401);
    expect(state.calls).toEqual([]);
  });
});
