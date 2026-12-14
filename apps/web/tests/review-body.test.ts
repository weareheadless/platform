import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildBody, canonicalJson } from "@/lib/review-body";
import { buildReviewContent, writeReviewContent } from "@/lib/review-content";
import type { SiteRow } from "@/lib/sites";

import { testDatabase } from "./fixtures/fake-d1";

/**
 * The body a review is frozen with, as one pure builder.
 *
 * `lib/review-body.ts` is the assembly and the canonical encoding a review digests, and it imports
 * no framework so `packages/sites/scripts/proof-parity.mjs` can build the same bytes under plain
 * Node. These tests hold three things the duplication used to hide: the encoding is byte for byte
 * what the runtime re-encodes (`json.dumps(..., sort_keys=True, separators=(",", ":"),
 * ensure_ascii=False)`), the entries carry the slug and publication time the frozen front resolves
 * by in the order the API listed them, and a real review and the parity capture name one digest
 * for one site — because they call one function.
 */

const fixedInput = {
  settings: { title: "Parity", tagline: "Über" },
  entries: [
    { collection: "products", id: "pr_2", slug: "beta", publishedAt: "2026-03-02T00:00:00.000Z", data: { title: "Beta", price: 20 } },
    { collection: "products", id: "pr_1", slug: "alpha", publishedAt: "2026-03-01T00:00:00.000Z", data: { title: "Café", price: 10 } },
    { collection: "pages", id: "pg_home", slug: "home", publishedAt: "2026-01-01T00:00:00.000Z", data: { title: "Home" } },
  ],
  menus: [
    {
      name: "primary",
      label: "Primary",
      items: [
        { id: "m1", label: "Home", type: "custom", customUrl: "/" },
        { id: "m2", label: "Beta", type: "page", referenceCollection: "products", referenceId: "pr_2" },
        { id: "m3", label: "Missing", type: "page", referenceCollection: "pages", referenceId: "pg_draft" },
      ],
    },
  ],
  patterns: new Map([
    ["products", "/products/{slug}"],
    ["pages", "/{slug}"],
  ]),
};

/* What `revisions.review_json` produces for `fixedInput`: keys sorted by code point at every level,
   no whitespace between tokens, a raw non-ASCII character, integers with no fractional part, a
   reference resolved through its collection's pattern and one with no published target left out. */
const PINNED_BODY =
  '{"entries":{"pages":[{"data":{"published_at":"2026-01-01T00:00:00.000Z","slug":"home","title":"Home"},"id":"home"}],"products":[{"data":{"price":20,"published_at":"2026-03-02T00:00:00.000Z","slug":"beta","title":"Beta"},"id":"beta"},{"data":{"price":10,"published_at":"2026-03-01T00:00:00.000Z","slug":"alpha","title":"Café"},"id":"alpha"}]},"menus":{"primary":{"items":[{"id":"m1","label":"Home","url":"/"},{"id":"m2","label":"Beta","url":"/products/beta"}],"label":"Primary","name":"primary"}},"settings":{"tagline":"Über","title":"Parity"}}';
const PINNED_DIGEST = "503c780886496a062bd989525c299196fc5b7071928ad155cb71cfc6409abcf4";

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("the body a review is frozen with", () => {
  it("encodes the body exactly as the runtime does, byte for byte", () => {
    /* The workspace verifies the digest against its own canonical encoding. If this encoder
       changes, the runtime refuses every review, so the bytes are pinned here — a different
       encoder is a different digest, and this test is what says so before production does. */
    const fixture = {
      settings: { title: "Zed", subtitle: "Über", thing: "a" },
      menus: {},
      entries: { pages: [{ id: "pg_1", data: { title: "Café", price: 45 } }] },
    };
    const expected = '{"entries":{"pages":[{"data":{"price":45,"title":"Café"},"id":"pg_1"}]},"menus":{},"settings":{"subtitle":"Über","thing":"a","title":"Zed"}}';

    expect(canonicalJson(fixture)).toBe(expected);
    expect(canonicalJson(buildBody(fixedInput))).toBe(PINNED_BODY);
  });

  it("carries the item's own slug and published_at into data, and invents neither", () => {
    const { entries } = buildBody(fixedInput);

    // EmDash states both at the top level of the item; the frozen front only reads them in `data`.
    // The contract's `id` is the entry's slug, because that is what the front draws and canonicalises
    // (`${base}/${entry.id}`): production answers `/products/beta`, so a review must too.
    expect(entries.products?.[0]).toEqual({
      id: "beta",
      data: { title: "Beta", price: 20, slug: "beta", published_at: "2026-03-02T00:00:00.000Z" },
    });

    // A value already in `data` is kept when the item states none, and one with neither stays
    // without one: a missing slug is a fact about that entry, never a value made up here.
    const legacy = buildBody({
      settings: {},
      menus: [],
      entries: [
        { collection: "pages", id: "pg_legacy", slug: null, data: { slug: "legacy-about", title: "Legacy" } },
        { collection: "pages", id: "pg_bare", data: { title: "Bare" } },
      ],
    });
    expect(legacy.entries.pages?.[0]?.data).toEqual({ slug: "legacy-about", title: "Legacy" });
    expect(legacy.entries.pages?.[1]?.data).toEqual({ title: "Bare" });

    // The id follows the slug when there is one, so a legacy entry whose slug only lives in `data`
    // is addressable too; an entry with no slug at all keeps the item's own id rather than nothing.
    expect(legacy.entries.pages?.map((entry) => entry.id)).toEqual(["legacy-about", "pg_bare"]);
  });

  it("keeps the API's own order, and sorts only the collections", () => {
    const { entries } = buildBody(fixedInput);

    // Collections by name; within one, the API's listing order (published_at desc). Sorting by id
    // would put pr_1 first and draw a list production does not.
    expect(Object.keys(entries)).toEqual(["pages", "products"]);
    expect(entries.products?.map((entry) => entry.id)).toEqual(["beta", "alpha"]);

    // The menu's own item order is the site's, not sorted here, and only a reference with a
    // published target and a known pattern becomes a link.
    const menu = buildBody(fixedInput).menus.primary!;
    expect(menu.items.map((item) => item.id)).toEqual(["m1", "m2"]);
    expect(menu.items[1]?.url).toBe("/products/beta");
    expect(Object.keys(buildBody(fixedInput).menus)).toEqual(["primary"]);
  });

  it("has no status logic: the caller decides what is published", () => {
    /* The reader has already chosen the published version of every entry; the builder never sees
       a status. An entry handed to it is emitted — which is why `review-content.ts` and the parity
       script filter first, and why a body that carried a draft would be a reader's bug. */
    const fromReader = { collection: "posts", id: "bl_draft", status: "draft", data: { title: "A draft" } };
    const { entries } = buildBody({ settings: {}, menus: [], entries: [fromReader] });

    expect(entries.posts).toEqual([{ id: "bl_draft", data: { title: "A draft" } }]);
  });

  it("names the pinned digest for the pinned body", async () => {
    expect(await sha256(PINNED_BODY)).toBe(PINNED_DIGEST);
    // The digest is over the emitted bytes: read the body again and the same digest comes back.
    expect(await sha256(canonicalJson(buildBody(fixedInput)))).toBe(PINNED_DIGEST);
  });

  it("builds an honest empty body for a site with no content", () => {
    expect(buildBody({ settings: { title: "Empty" }, menus: [], entries: [] })).toEqual({
      settings: { title: "Empty" },
      menus: {},
      entries: {},
    });
  });
});

/**
 * The canonical bytes against the runtime's own encoder.
 *
 * The workspace refuses a review whose digest does not describe the bytes it re-encodes
 * (`revisions.review_json`, in `/srv/headless-platform/apps/platform-workspace/platform_workspace/`):
 *
 *   json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
 *
 * so `canonicalJson` has to agree with Python's `json` byte for byte. Numbers are the known risk:
 * the same number is printed differently by the two languages, and only one of those strings is
 * the one the runtime hashes.
 *
 * `RUNTIME_BYTES` was generated by that function, not written by hand:
 *
 *   python3 - <<'PY'
 *   import sys; sys.path.insert(0, "/srv/headless-platform/apps/platform-workspace")
 *   from platform_workspace.revisions import review_json
 *   body = {
 *       "settings": {"title": "Numbers", "tiny": 0.0000001, "huge": 1e21, "big": 123456789012345678,
 *                    "sum": 0.1 + 0.2, "zero": -0.0},
 *       "menus": {"primary": {"name": "primary", "items": [{"id": "m1", "label": "Home", "url": "/"}]}},
 *       "entries": {"pages": [{"id": "pg", "data": {"slug": "home",
 *                    "published_at": "2026-01-01T00:00:00.000Z", "tiny": 0.0000001, "zero": -0.0}}]},
 *   }
 *   print(review_json(body).decode())
 *   PY
 *
 * This is the record of where the two encoders stand, not a wish: the fix, if SOL wants one, is a
 * number formatter in `canonicalJson` (and, for the large integer, a decision about how the
 * dashboard sends a number JavaScript cannot hold).
 */
const BODY = {
  settings: { title: "Numbers", tiny: 0.0000001, huge: 1e21, big: 123456789012345678, sum: 0.1 + 0.2, zero: -0 },
  menus: { primary: { name: "primary", items: [{ id: "m1", label: "Home", url: "/" }] } },
  entries: { pages: [{ id: "pg", data: { slug: "home", published_at: "2026-01-01T00:00:00.000Z", tiny: 0.0000001, zero: -0 } }] },
};

/** The runtime's bytes for `BODY`, as `review_json` produced them (see the command above). */
const RUNTIME_BYTES =
  '{"entries":{"pages":[{"data":{"published_at":"2026-01-01T00:00:00.000Z","slug":"home","tiny":1e-07,"zero":-0.0},"id":"pg"}]},"menus":{"primary":{"items":[{"id":"m1","label":"Home","url":"/"}],"name":"primary"}},"settings":{"big":123456789012345678,"huge":1e+21,"sum":0.30000000000000004,"tiny":1e-07,"title":"Numbers","zero":-0.0}}';

/** What `canonicalJson` produces for the same body today. */
const ENCODER_BYTES =
  '{"entries":{"pages":[{"data":{"published_at":"2026-01-01T00:00:00.000Z","slug":"home","tiny":1e-7,"zero":0},"id":"pg"}]},"menus":{"primary":{"items":[{"id":"m1","label":"Home","url":"/"}],"name":"primary"}},"settings":{"big":123456789012345680,"huge":1e+21,"sum":0.30000000000000004,"tiny":1e-7,"title":"Numbers","zero":0}}';

describe("the canonical bytes against the runtime's encoder", () => {
  it("agrees with the runtime everywhere except the three numbers the two languages print differently", () => {
    const encoder = canonicalJson(BODY);
    expect(encoder).toBe(ENCODER_BYTES);

    /* Replacing exactly those three values in the encoder's string, and nothing else, has to give
       the runtime's string: that is what proves the key order at every level, the absence of
       whitespace, the strings, `1e+21`, `0.1 + 0.2` and the integer in range all agree. */
    const asRuntime = encoder
      .replaceAll('"tiny":1e-7', '"tiny":1e-07')
      .replaceAll('"big":123456789012345680', '"big":123456789012345678')
      .replaceAll('"zero":0', '"zero":-0.0');
    expect(asRuntime).toBe(RUNTIME_BYTES);
  });

  it("prints a small exponent the runtime does not, which is a review the runtime refuses", async () => {
    /* `1e-7` against `1e-07`: a padding difference in the exponent, and the digests it produces
       are two different digests over the same content, so the workspace says the content does not
       describe its own digest. This is the one difference here that is a refusal, not cosmetics. */
    expect(canonicalJson(0.0000001)).toBe("1e-7");
    expect(await sha256(canonicalJson(BODY))).toBe("07d3331f0d5e76a14637081a7214db089eb6439d9bc9837434664dd036c1d749");
    expect(await sha256(RUNTIME_BYTES)).toBe("104c4527f807e7c95f2864a48adea540447fe56036dd672029970513be84c30e");
    expect(await sha256(canonicalJson(BODY))).not.toBe(await sha256(RUNTIME_BYTES));

    /* Not one unlucky value: the formats diverge wherever Python switches to an exponent (below
       1e-4 and from 1e16 up) and JavaScript does not. A formatter, not a special case. */
    expect(canonicalJson(0.000001)).toBe("0.000001"); // the runtime writes 1e-06
    expect(canonicalJson(0.00001)).toBe("0.00001"); // the runtime writes 1e-05
    expect(canonicalJson(1e16)).toBe("10000000000000000"); // the runtime writes 1e+16
    expect(canonicalJson(1e21)).toBe("1e+21"); // and here the two agree
  });

  it("prints -0 as 0, and the runtime re-encodes the 0 it parses, so the digest still holds", () => {
    // A Python float `-0.0` prints `-0.0`; JavaScript has no such string. Since this encoder writes
    // `0`, the runtime parses an int and re-encodes `0` — the round trip agrees, so no refusal.
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson({ a: -0, b: [-0] })).toBe('{"a":0,"b":[0]}');
  });

  it("prints an integer beyond float precision as the number JavaScript holds, and the runtime agrees", () => {
    /* `123456789012345678` is already `123456789012345680` when the literal is read, so that is the
       number the dashboard has and sends; the runtime parses that text as an int and re-encodes the
       same digits. Not a refused digest — a question about how a number this large is sent. */
    expect(canonicalJson(123456789012345678)).toBe("123456789012345680");
  });
});

/**
 * The same bytes from both paths.
 *
 * A real review reaches this builder through `review-content.ts`, which also reads the site; the
 * parity capture calls it directly with the same published data. If those two ever name different
 * digests for one site, a review is compared against content it does not show — so the check is
 * that the digest the workspace is handed equals the digest the builder names for that fixture.
 */

const state = vi.hoisted(() => ({
  calls: [] as { url: string; init?: RequestInit }[],
}));

const world = {
  entries: {
    pages: [
      { id: "pg_about", slug: "about", published_at: "2026-01-02T00:00:00.000Z", status: "published", data: { title: "About" } },
      { id: "pg_home", slug: "home", published_at: "2026-01-01T00:00:00.000Z", status: "published", data: { title: "Home" } },
      { id: "pg_draft", slug: "hidden", status: "draft", data: { title: "Hidden" } },
    ],
    // Newest first, as the API lists a collection: the ids run the other way, so an id sort would
    // show a different order than the one this test pins.
    products: [
      { id: "pr_2", slug: "beta", published_at: "2026-03-02T00:00:00.000Z", status: "published", data: { title: "Beta" } },
      { id: "pr_1", slug: "alpha", published_at: "2026-03-01T00:00:00.000Z", status: "published", data: { title: "Alpha" } },
    ],
  } as Record<string, Record<string, unknown>[]>,
  menus: {
    primary: {
      name: "primary",
      label: "Primary",
      items: [
        { id: "m1", label: "Home", type: "custom", customUrl: "/", parentId: null },
        { id: "m2", label: "About", type: "page", referenceCollection: "pages", referenceId: "pg_about", parentId: null },
        { id: "m3", label: "Hidden", type: "page", referenceCollection: "pages", referenceId: "pg_draft", parentId: null },
      ],
    },
  },
  settings: { title: "Fixture Site", tagline: "A fixture" },
};

const site: SiteRow = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Fixture Site",
  url: "https://a.example.com",
  status: "ready",
  step: null,
  error: null,
  release: null,
  brief: null,
  brief_used_at: null,
  design: null,
  direction: null,
  domain: null,
  domain_id: null,
  domain_status: null,
  provider: "emdash",
  external_ref: null,
  code_repo: "owner/site",
  updated_at: "2026-01-01T00:00:00.000Z",
};

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));
vi.mock("@/lib/env", () => ({ requireSetting: async () => "{}", setting: async () => undefined }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: {} }) }));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    if (!answered.ok) throw new Error(`${path} → ${answered.status}`);
    return answered.json();
  },
}));

let database: import("@/lib/d1").D1Database;
let sqlite: Database.Database;

beforeEach(() => {
  const fixture = testDatabase();
  database = fixture.database;
  sqlite = fixture.sqlite;
  state.calls.length = 0;
  sqlite
    .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)")
    .run(site.id, "https://agent.test/api", "workspace-token", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    state.calls.push({ url: url.toString(), init });

    if (url.pathname.endsWith("/_emdash/api/mcp")) {
      const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
      const args = call.params?.arguments ?? {};
      const answer =
        call.params?.name === "menu_list"
          ? Object.keys(world.menus).map((name) => ({ name, label: world.menus[name as keyof typeof world.menus]?.label }))
          : call.params?.name === "menu_get"
            ? {
                name: args.name,
                label: world.menus[args.name as keyof typeof world.menus]?.label,
                items: world.menus[args.name as keyof typeof world.menus]?.items ?? [],
              }
            : world.settings;
      return new Response(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }

    if (url.pathname === "/_emdash/api/schema/collections") {
      return new Response(
        JSON.stringify({
          items: [
            { slug: "pages", urlPattern: "/{slug}" },
            { slug: "products", urlPattern: "/products/{slug}" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    const content = url.pathname.split("/_emdash/api/content/")[1];
    if (content) {
      const [collection, id] = content.split("/");
      const entries = world.entries[collection!] ?? [];
      const body = id
        ? { item: entries.find((entry) => entry.id === decodeURIComponent(id)) ?? null }
        : { items: entries.map((entry) => ({ id: entry.id })), nextCursor: null };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }

    if (url.pathname.endsWith("/review-content")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("one body, from the review and from the parity capture", () => {
  it("freezes the digest the builder names for the same published data", async () => {
    const written = await writeReviewContent(database, site, "rev-abc123");

    const request = state.calls.find((call) => call.url.includes("/review-content"))!;
    const posted = JSON.parse(String(request.init?.body)) as { digest: string; content: unknown };

    /* What `proof-parity.mjs` hands the builder for this site: the published entries with the
       item's own top-level slug and publication time, the menus as the site stores them, and the
       schema's patterns. It calls the same `buildBody`; the review calls it through
       `review-content.ts`. */
    const capture = buildBody({
      settings: world.settings,
      menus: [world.menus.primary!],
      entries: [
        { collection: "pages", id: "pg_about", slug: "about", publishedAt: "2026-01-02T00:00:00.000Z", data: { title: "About" } },
        { collection: "pages", id: "pg_home", slug: "home", publishedAt: "2026-01-01T00:00:00.000Z", data: { title: "Home" } },
        { collection: "products", id: "pr_2", slug: "beta", publishedAt: "2026-03-02T00:00:00.000Z", data: { title: "Beta" } },
        { collection: "products", id: "pr_1", slug: "alpha", publishedAt: "2026-03-01T00:00:00.000Z", data: { title: "Alpha" } },
      ],
      patterns: new Map([
        ["pages", "/{slug}"],
        ["products", "/products/{slug}"],
      ]),
    });
    const captureDigest = await sha256(canonicalJson(capture));

    expect(captureDigest).toBe(await sha256(canonicalJson(posted.content)));
    expect(captureDigest).toBe(posted.digest);
    expect(written.digest).toBe(posted.digest);
    // A draft is not in either body, and a menu point at one has no link.
    expect(JSON.stringify(capture)).not.toContain("Hidden");
    expect((await buildReviewContent(database, site)).body).toEqual(posted.content);
  });
});
