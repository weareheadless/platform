import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  auth: null as null | { ok: true; claims: { sub: string } } | { ok: false; status: number; message: string },
  calls: [] as { method: string; path: string; query: string; body: string | null }[],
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

type MockEntry = {
  id: string;
  slug: string;
  locale?: string;
  translationGroup?: string;
  status: string;
  data: Record<string, unknown>;
  publishedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

const entries: Record<string, MockEntry[]> = {
  pages: [
    { id: "pg_home", slug: "home", status: "published", locale: "en", publishedAt: "2026-01-01T00:00:00.000Z", data: { title: "Home", content: [] } },
    { id: "pg_draft", slug: "draft", status: "draft", locale: "en", data: { title: "Draft" } },
    { id: "pg_about", slug: "about", status: "published", locale: "en", publishedAt: "2026-01-02T00:00:00.000Z", data: { title: "About", content: [] } },
  ],
  products: [
    {
      id: "prod_lamp",
      slug: "lamp",
      status: "published",
      locale: "en",
      translationGroup: "tg_lamp",
      publishedAt: "2026-01-01T00:00:00.000Z",
      data: { title: "Lamp", availability: "ready", price_minor: 100, withdrawn: false },
    },
    {
      id: "prod_sofa",
      slug: "sofa",
      status: "published",
      locale: "en",
      translationGroup: "tg_sofa",
      publishedAt: "2026-01-03T00:00:00.000Z",
      data: { title: "Sofa", availability: "sold", price_minor: 500, withdrawn: false },
    },
    {
      id: "prod_old",
      slug: "old",
      status: "published",
      locale: "en",
      translationGroup: "tg_old",
      publishedAt: "2026-01-04T00:00:00.000Z",
      data: { title: "Old", availability: "ready", price_minor: 50, withdrawn: true },
    },
    {
      id: "prod_draft",
      slug: "draft-product",
      status: "draft",
      locale: "en",
      translationGroup: "tg_draft",
      data: { title: "Draft product", availability: "ready", price_minor: 10, withdrawn: false },
    },
    {
      id: "prod_lampara",
      slug: "lampara",
      status: "published",
      locale: "es",
      translationGroup: "tg_lamp",
      publishedAt: "2026-01-01T00:00:00.000Z",
      data: { title: "Lámpara", availability: "ready", price_minor: 120, withdrawn: false },
    },
    {
      id: "prod_draft_es",
      slug: "borrador",
      status: "draft",
      locale: "es",
      translationGroup: "tg_lamp",
      data: { title: "Borrador", availability: "ready", price_minor: 100, withdrawn: false },
    },
    {
      id: "prod_retirada",
      slug: "retirada",
      status: "published",
      locale: "es",
      translationGroup: "tg_lamp",
      data: { title: "Retirada", availability: "ready", price_minor: 100, withdrawn: true },
    },
  ],
  site_settings: [
    {
      id: "set_old",
      slug: "settings",
      status: "published",
      locale: "en",
      updatedAt: "2026-01-01T00:00:00.000Z",
      data: { locales: ["fr"], default_locale: "fr" },
    },
    {
      id: "set_current",
      slug: "settings",
      status: "published",
      locale: "en",
      updatedAt: "2026-02-01T00:00:00.000Z",
      data: { locales: ["en", "es"], default_locale: "es" },
    },
    {
      id: "set_draft",
      slug: "settings",
      status: "draft",
      locale: "en",
      updatedAt: "2026-03-01T00:00:00.000Z",
      data: { locales: ["de"], default_locale: "de" },
    },
  ],
};

const schemas: Record<string, { fields: { slug: string; indexed?: boolean }[]; urlPattern?: string }> = {
  pages: { fields: [{ slug: "title" }, { slug: "content" }], urlPattern: "/{slug}" },
  products: {
    fields: [
      { slug: "title" },
      { slug: "availability", indexed: true },
      { slug: "price_minor", indexed: true },
      { slug: "withdrawn", indexed: true },
    ],
    urlPattern: "/products/{slug}",
  },
  site_settings: { fields: [{ slug: "locales" }, { slug: "default_locale" }] },
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function localeOf(entry: MockEntry): string {
  return entry.locale ?? "en";
}

function publicItem(entry: MockEntry): Record<string, unknown> {
  const locale = localeOf(entry);
  return {
    id: entry.id,
    slug: entry.slug,
    status: entry.status,
    data: JSON.parse(JSON.stringify(entry.data)) as Record<string, unknown>,
    locale,
    translationGroup: entry.translationGroup ?? entry.id,
    publishedAt: entry.publishedAt ?? null,
    published_at: entry.publishedAt ?? null,
    createdAt: entry.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: entry.updatedAt ?? entry.publishedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

function matchesFilter(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== "object" || condition === null) return value === condition;
  if (Array.isArray(condition)) return condition.includes(value);
  const range = condition as Record<string, string | number>;
  if (Array.isArray(range.in)) return (range.in as unknown[]).includes(value);
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    (typeof range.gt !== "number" && typeof range.gt !== "string" && typeof range.gte !== "number" && typeof range.gte !== "string" && typeof range.lt !== "number" && typeof range.lt !== "string" && typeof range.lte !== "number" && typeof range.lte !== "string")
  ) {
    return false;
  }
  const compare = (bound: string | number): number =>
    typeof value === "number" && typeof bound === "number" ? value - bound : String(value).localeCompare(String(bound));
  if (range.gt !== undefined && !(compare(range.gt) > 0)) return false;
  if (range.gte !== undefined && !(compare(range.gte) >= 0)) return false;
  if (range.lt !== undefined && !(compare(range.lt) < 0)) return false;
  if (range.lte !== undefined && !(compare(range.lte) <= 0)) return false;
  return true;
}

function sortValue(entry: MockEntry, field: string): string | number | null {
  switch (field) {
    case "createdAt":
      return entry.createdAt ?? "2026-01-01T00:00:00.000Z";
    case "updatedAt":
      return entry.updatedAt ?? entry.publishedAt ?? "2026-01-01T00:00:00.000Z";
    case "publishedAt":
      return entry.publishedAt ?? null;
    case "slug":
      return entry.slug;
    case "locale":
      return localeOf(entry);
    default: {
      const value = entry.data[field];
      return typeof value === "string" || typeof value === "number" ? value : null;
    }
  }
}

function listCollection(collection: string, url: URL): Response {
  const list = entries[collection];
  if (!list) return json({ success: false, error: { code: "COLLECTION_NOT_FOUND", message: `Collection '${collection}' not found` } }, 404);
  const query = url.searchParams;
  const status = query.get("status");
  let rows = list.filter((entry) => (status ? entry.status === status : true));
  const locale = query.get("locale");
  if (locale) rows = rows.filter((entry) => localeOf(entry) === locale);
  const filtersRaw = query.get("fieldFilters");
  if (filtersRaw) {
    const filters = JSON.parse(filtersRaw) as Record<string, unknown>;
    rows = rows.filter((entry) =>
      Object.entries(filters).every(([field, condition]) =>
        matchesFilter(field === "withdrawn" ? (entry.data.withdrawn ?? false) : entry.data[field], condition),
      ),
    );
  }
  const orderBy = query.get("orderBy") ?? "createdAt";
  const direction = query.get("order") === "asc" ? 1 : -1;
  rows = rows.slice().sort((left, right) => {
    const a = sortValue(left, orderBy);
    const b = sortValue(right, orderBy);
    if (a === b) return left.id.localeCompare(right.id) * direction;
    if (a === null) return 1;
    if (b === null) return -1;
    const compared = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    return compared === 0 ? left.id.localeCompare(right.id) * direction : compared * direction;
  });
  const limit = Number(query.get("limit") ?? "50");
  const offset = query.get("cursor") ? Number(Buffer.from(query.get("cursor")!, "base64url").toString("utf8")) || 0 : 0;
  const page = rows.slice(offset, offset + limit);
  const nextOffset = offset + limit;
  const nextCursor = nextOffset < rows.length ? Buffer.from(String(nextOffset)).toString("base64url") : null;
  return json({ items: page.map(publicItem), nextCursor, total: rows.length });
}

function findItem(collection: string, identifier: string, locale?: string): MockEntry | null {
  const list = entries[collection];
  if (!list) return null;
  if (locale) {
    return list.find((entry) => entry.slug === identifier && localeOf(entry) === locale) ?? null;
  }
  return list.find((entry) => entry.id === identifier) ?? list.find((entry) => entry.slug === identifier) ?? null;
}

function serveLite() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      state.calls.push({ method: init?.method ?? "GET", path: url.pathname, query: url.search, body: init?.body ? String(init.body) : null });
      if (url.pathname.endsWith("/_emdash/api/mcp")) {
        const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
        const args = call.params?.arguments ?? {};
        const answer =
          call.params?.name === "menu_list"
            ? [{ id: "menu-primary", name: "primary", label: "Primary", locale: args.locale ?? "en" }]
            : call.params?.name === "menu_get"
              ? {
                  id: "menu-primary",
                  name: args.name,
                  label: "Primary",
                  locale: args.locale ?? "en",
                  items: [{ id: "m1", label: "Home", type: "custom", customUrl: "/", parentId: null }],
                }
              : { title: "Fixture Site", tagline: "A fixture" };
        return new Response(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/_emdash/api/schema/collections") {
        return json({
          items: Object.entries(schemas)
            .filter(([, schema]) => schema.urlPattern)
            .map(([slug, schema]) => ({ slug, urlPattern: schema.urlPattern })),
        });
      }
      const fieldsMatch = /^\/_emdash\/api\/schema\/collections\/([^/]+)\/fields$/.exec(url.pathname);
      if (fieldsMatch) {
        const schema = schemas[decodeURIComponent(fieldsMatch[1]!)];
        if (!schema) return json({ success: false, error: { code: "NOT_FOUND", message: "Collection not found" } }, 404);
        return json({ items: schema.fields });
      }
      const rest = url.pathname.split("/_emdash/api/content/")[1];
      if (rest) {
        const [collection, identifier, suffix] = rest.split("/");
        if (!collection) return json({ error: "unexpected" }, 500);
        if (!identifier) return listCollection(collection, url);
        const list = entries[collection] ?? [];
        if (suffix === "translations") {
          const source = findItem(collection, identifier);
          if (!source) return json({ success: false, error: { code: "NOT_FOUND", message: "Content item not found" } }, 404);
          const group = source.translationGroup ?? source.id;
          return json({
            translationGroup: group,
            translations: list
              .filter((entry) => (entry.translationGroup ?? entry.id) === group)
              .map((entry) => ({ id: entry.id, locale: localeOf(entry), slug: entry.slug, status: entry.status, updatedAt: entry.updatedAt ?? null })),
          });
        }
        const locale = url.searchParams.get("locale") ?? undefined;
        const item = findItem(collection, identifier, locale);
        if (!item) return json({ success: false, error: { code: "NOT_FOUND", message: "Content item not found" } }, 404);
        return json({ item: publicItem(item) });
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

  it("answers content-v2 site from published settings and the site locales entry", async () => {
    const answer = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "site", args: {} });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      settings: { title: "Fixture Site", tagline: "A fixture" },
      menus: {},
      locales: ["en", "es"],
      defaultLocale: "es",
    });
    // The draft settings row is never the locale source and the older published row loses to the newer one.
    const settingsRead = state.calls.find((call) => call.path.endsWith("/content/site_settings") && call.query.includes("status=published"));
    expect(settingsRead).toBeTruthy();
  });

  it("answers content-v2 entries with locale, indexed filters, ordering, cursor and withdrawn rules", async () => {
    const filtered = await post({
      siteId: "site-1",
      repository: REPO,
      contract: "content-v2",
      fn: "entries",
      args: {
        collection: "products",
        locale: "en",
        where: { availability: "ready", price_minor: { gte: 60, lte: 200 } },
        orderBy: { price_minor: "asc" },
        limit: 10,
      },
    });
    expect(filtered.status).toBe(200);
    expect(await filtered.json()).toEqual({
      entries: [
        {
          id: "prod_lamp",
          slug: "lamp",
          locale: "en",
          translationGroup: "tg_lamp",
          data: { title: "Lamp", availability: "ready", price_minor: 100, withdrawn: false },
        },
      ],
      nextCursor: null,
      hasMore: false,
      locale: "en",
    });

    // Omitted locale resolves to the site's published default (es); the withdrawn and draft rows are absent.
    const defaults = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products" } });
    expect(defaults.status).toBe(200);
    const defaultBody = (await defaults.json()) as { locale: string; entries: { id: string }[]; hasMore: boolean };
    expect(defaultBody.locale).toBe("es");
    expect(defaultBody.entries.map((entry) => entry.id)).toEqual(["prod_lampara"]);
    expect(defaultBody.hasMore).toBe(false);

    // Cursor paging returns one row per page and the engine forwards the cursor unchanged.
    const first = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", locale: "en", limit: 1, orderBy: { price_minor: "asc" } } });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { entries: { id: string }[]; nextCursor: string | null; hasMore: boolean };
    expect(firstBody.entries.map((entry) => entry.id)).toEqual(["prod_lamp"]);
    expect(firstBody.nextCursor).toBeTruthy();
    expect(firstBody.hasMore).toBe(true);
    const second = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", locale: "en", limit: 1, orderBy: { price_minor: "asc" }, cursor: firstBody.nextCursor } });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { entries: { id: string }[]; nextCursor: string | null };
    expect(secondBody.entries.map((entry) => entry.id)).toEqual(["prod_sofa"]);
  });

  it("answers content-v2 entry in the resolved locale only, keeping a withdrawn row resolvable", async () => {
    const published = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entry", args: { collection: "products", slug: "lampara" } });
    expect(published.status).toBe(200);
    expect(await published.json()).toMatchObject({
      locale: "es",
      entry: { id: "prod_lampara", slug: "lampara", locale: "es", translationGroup: "tg_lamp" },
    });

    const withdrawn = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entry", args: { collection: "products", slug: "retirada", locale: "es" } });
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({ entry: { id: "prod_retirada", slug: "retirada" } });

    const otherLocale = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entry", args: { collection: "products", slug: "lamp", locale: "es" } });
    expect(otherLocale.status).toBe(200);
    expect(await otherLocale.json()).toEqual({ entry: null, locale: "es" });

    const draft = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entry", args: { collection: "products", slug: "draft-product", locale: "en" } });
    expect(draft.status).toBe(200);
    expect(await draft.json()).toEqual({ entry: null, locale: "en" });
  });

  it("answers content-v2 translations with published variants sorted by locale then id", async () => {
    const answer = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "translations", args: { collection: "products", id: "prod_lamp" } });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      translationGroup: "tg_lamp",
      translations: [
        { id: "prod_lamp", locale: "en", slug: "lamp" },
        { id: "prod_lampara", locale: "es", slug: "lampara" },
      ],
    });

    // A slug resolves to its group; a draft-only id is not a source.
    const bySlug = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "translations", args: { collection: "products", id: "lamp" } });
    expect(bySlug.status).toBe(200);
    expect(await bySlug.json()).toMatchObject({ translationGroup: "tg_lamp" });

    const draft = await post({ siteId: "site-1", repository: REPO, contract: "content-v2", fn: "translations", args: { collection: "products", id: "prod_draft" } });
    expect(draft.status).toBe(200);
    expect(await draft.json()).toEqual({ translationGroup: null, translations: [] });
  });

  it("refuses unknown contract, unindexed filters and ordering before writing anything", async () => {
    for (const body of [
      { siteId: "site-1", repository: REPO, contract: "content-v3", fn: "site", args: {} },
      { siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", where: { title: "Lamp" } } },
      { siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", orderBy: { title: "asc" } } },
      { siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", limit: 101 } },
      { siteId: "site-1", repository: REPO, contract: "content-v2", fn: "entries", args: { collection: "products", cursor: "a", offset: 1 } },
    ]) {
      const refused = await post(body);
      expect(refused.status).toBe(400);
    }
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
