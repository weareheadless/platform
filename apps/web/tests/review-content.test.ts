import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

import { buildReviewContent, canonicalJson } from "@/lib/review-content";
import type { SiteRow } from "@/lib/sites";

import { testDatabase } from "./fixtures/fake-d1";

/**
 * The content a review renders.
 *
 * The workspace runtime has no engine and no database, so a prepared revision renders from a JSON
 * snapshot the dashboard freezes beside it — the shape `front/src/kit/dev-content.ts` reads. These
 * tests hold that shape, that only published content is in it, that its digest names the same
 * content twice, and that a workspace which refuses the write is a failure rather than a success.
 */

const state = vi.hoisted(() => ({
  token: "mcp-token" as string | null,
  calls: [] as { url: string; init?: RequestInit }[],
  workspace: null as null | ((pathname: string, method: string) => Response),
  /** Collections whose list read answers this status instead of 200, for the failure tests. */
  failed: {} as Record<string, number>,
}));

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  // A sealed token in a test proves nothing about the content; the refusal is the point.
  siteMcpToken: async () => state.token,
}));
vi.mock("@/lib/env", () => ({ requireSetting: async () => "{}", setting: async () => undefined }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: {} }) }));
// The site's authenticated content reads, without a signing key: the path is what matters here,
// and the fetch below answers it in the shapes the deployed API returns.
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => {
    const answered = await fetch(`https://site.test${path}`);
    // The real reader throws a status-carrying refusal; the tests below rely on that status to
    // tell an absent collection (404) from a failed read (anything else).
    if (!answered.ok) throw new SiteApiError(`${path} → ${answered.status}`, answered.status);
    return answered.json();
  },
}));

type Entry = {
  id: string;
  /** EmDash states these at the top level of the item, not inside `data`; the fixture does too. */
  slug?: string | null;
  published_at?: string | null;
  status: string;
  data?: Record<string, unknown>;
  liveData?: Record<string, unknown> | null;
  liveRevisionId?: string | null;
  draftRevisionId?: string | null;
};

const page = {
  title: "Home",
  content: [{ _type: "marketing_hero", _version: 1, _key: "k1", headline: "Welcome", subheadline: "Served from the review's own content." }],
};

const world = {
  entries: {} as Record<string, Entry[]>,
  menuOrder: ["primary", "footer"],
  // The site's own stored item shape: a custom link, a reference to an entry, one that is nested.
  menus: {
    primary: {
      name: "primary",
      label: "Primary",
      items: [
        { id: "m2", label: "Blog", type: "custom", customUrl: "/blog", parentId: null },
        { id: "m5", label: "Archive", type: "custom", customUrl: "/blog/archive", parentId: "m2" },
        { id: "m1", label: "Home", type: "custom", customUrl: "/", parentId: null },
        { id: "m3", label: "About", type: "page", referenceCollection: "pages", referenceId: "pg_about", parentId: null },
        { id: "m4", label: "Not published", type: "page", referenceCollection: "pages", referenceId: "pg_draft", parentId: null },
      ],
    },
    footer: {
      name: "footer",
      label: "Footer",
      items: [{ id: "f1", label: "Contact", type: "custom", customUrl: "/contact", parentId: null }],
    },
  },
  settings: { title: "Fixture Site", tagline: "A fixture", seo: { titleSeparator: "·" }, theme: "studio" },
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

let database: import("@/lib/d1").D1Database;
let sqlite: Database.Database;

/** The three reads `readLive` makes: the content API, the MCP tools, and the runtime route. */
function serve(): void {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    state.calls.push({ url: url.toString(), init });

    if (url.pathname.endsWith("/_emdash/api/mcp")) {
      const call = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string; arguments?: Record<string, unknown> } };
      const args = call.params?.arguments ?? {};
      const answer =
        call.params?.name === "menu_list"
          ? world.menuOrder.map((name) => ({ name, label: world.menus[name as keyof typeof world.menus]?.label }))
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
            { slug: "posts", urlPattern: "/blog/{slug}" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    const content = url.pathname.split("/_emdash/api/content/")[1];
    if (content) {
      const [collection, id] = content.split("/");
      const failed = state.failed[collection!];
      if (failed) return new Response(JSON.stringify({ error: "this read did not answer" }), { status: failed, headers: { "content-type": "application/json" } });
      const entries = world.entries[collection!] ?? [];
      const body = id
        ? { item: entries.find((entry) => entry.id === decodeURIComponent(id)) ?? null }
        : { items: entries.map((entry) => ({ id: entry.id })), nextCursor: null };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }

    if (state.workspace) return state.workspace(url.pathname, init?.method ?? "GET");
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
}

beforeEach(() => {
  const fixture = testDatabase();
  database = fixture.database;
  sqlite = fixture.sqlite;
  world.entries = {
    pages: [
      { id: "pg_about", slug: "about", published_at: "2026-01-02T00:00:00.000Z", status: "published", data: { title: "About" } },
      { id: "pg_home", slug: "home", published_at: "2026-01-01T00:00:00.000Z", status: "published", data: page },
      { id: "pg_draft", slug: "not-published", status: "draft", data: { title: "Not published" } },
    ],
    // Newest first, as the API lists a collection (published_at desc). The ids run the other way,
    // so these two test orders are not the same thing.
    posts: [
      { id: "bl_2", slug: "second-post", published_at: "2026-02-02T00:00:00.000Z", status: "published", data: { title: "Second post" } },
      { id: "bl_1", slug: "first-post", published_at: "2026-02-01T00:00:00.000Z", status: "published", data: { title: "First post" } },
    ],
    products: [
      {
        id: "pr_2",
        slug: "parity-alpha",
        published_at: "2026-03-02T00:00:00.000Z",
        status: "published",
        data: { title: "Parity Alpha", body: "The product the parity run opens.", price: 45 },
      },
      {
        id: "pr_1",
        slug: "polish",
        published_at: "2026-03-01T00:00:00.000Z",
        status: "published",
        data: { title: "An edit nobody approved" },
        liveData: { title: "Polish" },
        draftRevisionId: "rev-draft",
      },
    ],
    faqs: [{ id: "fq_1", slug: "hours", status: "draft", data: { title: "Draft title" } }],
  };
  state.token = "mcp-token";
  state.calls.length = 0;
  state.workspace = null;
  state.failed = {};
  sqlite
    .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)")
    .run(site.id, "https://agent.test/api", "workspace-token", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  serve();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("the content a review is frozen with", () => {
  it("emits the shape the front's development reader consumes", async () => {
    const content = await buildReviewContent(database, site);

    expect(content.contract).toBe("content-v1");
    expect(Object.keys(content.body).sort()).toEqual(["entries", "menus", "settings"]);
    expect(content.body.settings).toEqual(world.settings);
    // Menus are keyed by name, the way the front asks for one, and each item is a link with a URL
    // (a custom link's own, a reference's resolved through its collection's url pattern), nested as
    // the site stores it and in that order.
    expect(content.body.menus.primary).toEqual({
      name: "primary",
      label: "Primary",
      items: [
        { id: "m2", label: "Blog", url: "/blog", children: [{ id: "m5", label: "Archive", url: "/blog/archive" }] },
        { id: "m1", label: "Home", url: "/" },
        { id: "m3", label: "About", url: "/about" },
      ],
    });
    expect(content.body.menus.footer).toEqual({ name: "footer", label: "Footer", items: [{ id: "f1", label: "Contact", url: "/contact" }] });
    // An entry is its id and its data — with the item's own top-level slug and publication time
    // inside `data`, where the frozen front looks for them; a section block arrives unchanged.
    expect(content.body.entries.pages?.find((entry) => entry.id === "home")).toEqual({
      id: "home",
      data: { ...page, slug: "home", published_at: "2026-01-01T00:00:00.000Z" },
    });
    expect((content.body.entries.pages?.find((entry) => entry.id === "home")?.data.content as { _type: string }[])[0]!._type).toBe("marketing_hero");
    expect(content.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never carries a draft or a held edit, only what is published", async () => {
    const content = await buildReviewContent(database, site);
    const text = JSON.stringify(content.body);

    // A draft entry is not published content at all.
    expect(content.body.entries.faqs).toBeUndefined();
    // A menu point at a draft entry has no live route, so it is not drawn.
    expect(JSON.stringify(content.body.menus)).not.toContain("Not published");
    expect(text).not.toContain("Draft title");
    // An entry with a pending draft revision carries its live version, not the unapproved edit.
    expect(content.body.entries.products).toEqual([
      {
        id: "parity-alpha",
        data: { title: "Parity Alpha", body: "The product the parity run opens.", price: 45, slug: "parity-alpha", published_at: "2026-03-02T00:00:00.000Z" },
      },
      { id: "polish", data: { title: "Polish", slug: "polish", published_at: "2026-03-01T00:00:00.000Z" } },
    ]);
    expect(text).not.toContain("An edit nobody approved");
  });

  it("merges a held publish_draft's draft data for that entry and leaves other published entries alone", async () => {
    const draftPage = {
      ...page,
      content: [{ ...page.content[0]!, headline: "Welcome to the draft" }],
    };
    const home = world.entries.pages!.find((entry) => entry.id === "pg_home")!;
    Object.assign(home, { data: draftPage, liveData: page, liveRevisionId: "live-1", draftRevisionId: "draft-1" });

    const publishedOnly = await buildReviewContent(database, site);
    const held = await buildReviewContent(database, site, {
      calls: [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
    });

    // Published-only still carries the live version, untouched.
    expect(JSON.stringify(publishedOnly.body)).not.toContain("Welcome to the draft");
    expect(publishedOnly.body.entries.pages?.find((entry) => entry.id === "home")?.data).toMatchObject(page);
    // The held build carries the draft for that entry, keeping the live slug and publication time.
    const merged = held.body.entries.pages?.find((entry) => entry.id === "home");
    expect(merged?.data).toMatchObject(draftPage);
    expect(merged?.data.slug).toBe("home");
    expect(merged?.data.published_at).toBe("2026-01-01T00:00:00.000Z");
    expect(held.digest).not.toBe(publishedOnly.digest);
    expect(await sha256(canonicalJson(held.body))).toBe(held.digest);
    // Every other collection and entry is what was published.
    expect(held.body.entries.products).toEqual(publishedOnly.body.entries.products);
    expect(held.body.entries.pages?.find((entry) => entry.data.title === "About")).toEqual(
      publishedOnly.body.entries.pages?.find((entry) => entry.data.title === "About"),
    );
    expect(held.body.menus).toEqual(publishedOnly.body.menus);
  });

  it("includes a never-published held draft when its slug or title is determinable, and refuses a blind one", async () => {
    world.entries.pages!.push(
      { id: "pg_new", slug: "new", status: "draft", data: { title: "New page", slug: "new-page" } },
      { id: "pg_blind", status: "draft", data: {} },
    );
    const content = await buildReviewContent(database, site, {
      calls: [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_new", title: "New page" },
          swaps: [],
          expect: { live_revision: null, draft_revision: "draft-new" },
        },
      ],
    });

    expect(content.body.entries.pages?.find((entry) => entry.id === "new-page")?.data).toMatchObject({
      title: "New page",
      slug: "new-page",
    });
    // No slug and no title in the draft view: refused, never silently skipped or invented.
    await expect(
      buildReviewContent(database, site, {
        calls: [
          {
            tool: "publish_draft",
            args: { collection: "pages", id: "pg_blind", title: "pg_blind" },
            swaps: [],
            expect: { live_revision: null, draft_revision: "draft-blind" },
          },
        ],
      }),
    ).rejects.toThrow(/no determinable slug or title/);
  });

  it("applies a held menu_set_items or menu_update to that menu only", async () => {
    const publishedOnly = await buildReviewContent(database, site);
    const content = await buildReviewContent(database, site, {
      calls: [
        {
          tool: "menu_set_items",
          args: {
            name: "primary",
            items: [
              { id: "m1", label: "Home", type: "custom", customUrl: "/", parentId: null },
              { id: "m9", label: "Shop", type: "custom", customUrl: "/shop", parentId: null },
              { id: "m10", label: "Blog", type: "custom", customUrl: "/blog", parentId: null },
            ],
          },
          swaps: [],
          expect: {},
        },
        { tool: "menu_update", args: { name: "footer", label: "Footer links" }, swaps: [], expect: {} },
      ],
    });

    expect(content.body.menus.primary).toEqual({
      name: "primary",
      label: "Primary",
      items: [
        { id: "m1", label: "Home", url: "/" },
        { id: "m9", label: "Shop", url: "/shop" },
        { id: "m10", label: "Blog", url: "/blog" },
      ],
    });
    expect(content.body.menus.footer).toEqual({
      name: "footer",
      label: "Footer links",
      items: [{ id: "f1", label: "Contact", url: "/contact" }],
    });
    // Nothing else in the body moved.
    expect(content.body.entries).toEqual(publishedOnly.body.entries);
    expect(content.body.settings).toEqual(publishedOnly.body.settings);
  });

  it("refuses unreadable drafts, unknown or malformed menus, unsupported tools and non-hosted held calls", async () => {
    const failingGateway = {
      view: async () => {
        throw new Error("draft store unavailable");
      },
      publish: async () => undefined,
      discard: async () => undefined,
      delete: async () => undefined,
    };
    const emptyGateway = {
      view: async () => ({ live: null, draft: null, liveRevision: null, draftRevision: null, rev: null, title: null }),
      publish: async () => undefined,
      discard: async () => undefined,
      delete: async () => undefined,
    };
    // The draft cannot be read.
    await expect(
      buildReviewContent(database, site, {
        calls: [
          {
            tool: "publish_draft",
            args: { collection: "pages", id: "pg_about", title: "About" },
            swaps: [],
            expect: { live_revision: "live-about", draft_revision: "draft-about" },
          },
        ],
        gateway: failingGateway,
      }),
    ).rejects.toThrow(/could not be read for this preview/);
    // A draft view with no draft content.
    await expect(
      buildReviewContent(database, site, {
        calls: [
          {
            tool: "publish_draft",
            args: { collection: "pages", id: "pg_about", title: "About" },
            swaps: [],
            expect: { live_revision: "live-about", draft_revision: "draft-about" },
          },
        ],
        gateway: emptyGateway,
      }),
    ).rejects.toThrow(/has no content to show/);
    // Unknown menu.
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "menu_set_items", args: { name: "missing", items: [] }, swaps: [], expect: {} }],
      }),
    ).rejects.toThrow(/not on the site/);
    // Malformed menu write.
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "menu_update", args: { name: "primary", label: 42 }, swaps: [], expect: {} }],
      }),
    ).rejects.toThrow(/no label/);
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "menu_set_items", args: { name: "primary", items: "nope" }, swaps: [], expect: {} }],
      }),
    ).rejects.toThrow(/no item list/);
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "menu_set_items", args: { name: "primary", items: [null] }, swaps: [], expect: {} }],
      }),
    ).rejects.toThrow(/malformed item/);
    // Tools this builder cannot represent are refused rather than silently omitted.
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "content_update", args: { collection: "pages", id: "pg_home", data: { title: "ignored" } }, swaps: [] }],
      }),
    ).rejects.toThrow(/cannot show/);
    await expect(
      buildReviewContent(database, site, {
        calls: [{ tool: "unknown_tool", args: {}, swaps: [] } as never],
      }),
    ).rejects.toThrow(/cannot show/);
    // A connected non-hosted site renders source only; held content operations are refused.
    await expect(
      buildReviewContent(database, { ...site, provider: "wix" }, {
        calls: [
          {
            tool: "publish_draft",
            args: { collection: "pages", id: "pg_about", title: "About" },
            swaps: [],
            expect: { live_revision: "live-about", draft_revision: "draft-about" },
          },
        ],
      }),
    ).rejects.toThrow(/source-only/);
  });

  it("encodes the body exactly as the runtime does, byte for byte", async () => {
    /* The workspace verifies the digest against its own canonical encoding
       (json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False)). If this
       encoder changes, the runtime refuses every review, so the bytes are pinned here: sorted keys
       at the top level and inside an array of objects, no whitespace, a raw non-ASCII character,
       and an integer with no fractional part. */
    const fixture = {
      settings: { title: "Zed", subtitle: "Über", thing: "a" },
      menus: {},
      entries: { pages: [{ id: "pg_1", data: { title: "Café", price: 45 } }] },
    };
    const expected = '{"entries":{"pages":[{"data":{"price":45,"title":"Café"},"id":"pg_1"}]},"menus":{},"settings":{"subtitle":"Über","thing":"a","title":"Zed"}}';
    expect(canonicalJson(fixture)).toBe(expected);
    expect(await sha256(expected)).toBe("d5ebbad552e67eac789662d8a1389411dc05f60fc823b4ed9cd9ddc35d6aa410");
  });

  it("names the same digest for the same content, and a different one when a field moves", async () => {
    const first = await buildReviewContent(database, site);
    const second = await buildReviewContent(database, site);
    expect(second.digest).toBe(first.digest);
    expect(second.body).toEqual(first.body);

    world.entries.pages![0]!.data = {
      ...page,
      content: [{ ...page.content[0]!, subheadline: "A different review." }],
    };
    const changed = await buildReviewContent(database, site);
    expect(changed.digest).not.toBe(first.digest);
  });

  it("keeps each collection in the API's order, and the same order names the same digest", async () => {
    const first = await buildReviewContent(database, site);
    const second = await buildReviewContent(database, site);

    expect(Object.keys(first.body.entries)).toEqual(["pages", "posts", "products"]);
    // Newest first, as the API lists them; sorting by id would put pr_1/bl_1 first and show the
    // list production does not. Two reads of the same content are the same bytes and digest.
    expect(first.body.entries.products?.map((entry) => entry.id)).toEqual(["parity-alpha", "polish"]);
    expect(first.body.entries.posts?.map((entry) => entry.id)).toEqual(["second-post", "first-post"]);
    expect(second.body.entries).toEqual(first.body.entries);
    expect(second.digest).toBe(first.digest);
    expect(Object.keys(first.body.menus)).toEqual(["footer", "primary"]);
    // The menu's own order is the site's, not sorted here.
    expect(first.body.menus.primary?.items.map((item) => item.id)).toEqual(["m2", "m1", "m3"]);
  });

  it("carries the item's top-level slug and published_at into data, and digests the emitted bytes", async () => {
    const content = await buildReviewContent(database, site);
    const entry = content.body.entries.products?.find((one) => one.id === "parity-alpha")!;

    // EmDash states both on the item; the frozen front only ever reads them inside `data`.
    expect(entry.data.slug).toBe("parity-alpha");
    expect(entry.data.published_at).toBe("2026-03-02T00:00:00.000Z");
    // The digest describes what was emitted, not an earlier shape of it.
    expect(content.digest).toBe(await sha256(canonicalJson(content.body)));
  });

  it("keeps a slug already in data when the item states none at the top level", async () => {
    world.entries.pages!.push({
      id: "pg_legacy",
      slug: null,
      status: "published",
      data: { slug: "legacy-about", title: "Legacy about" },
    });

    const content = await buildReviewContent(database, site);

    expect(content.body.entries.pages?.find((entry) => entry.data.slug === "legacy-about")?.data).toEqual({
      slug: "legacy-about",
      title: "Legacy about",
    });
  });

  it("is what the front's detail route resolves by: data.slug finds the entry in the emitted body", async () => {
    const content = await buildReviewContent(database, site);

    // front/src/kit/dev-content.ts: entries.find((entry) => entry?.data?.slug === slug)
    const found = content.body.entries.products?.find((entry) => entry.data.slug === "parity-alpha");

    expect(found?.id).toBe("parity-alpha");
    expect(found?.data.published_at).toBe("2026-03-02T00:00:00.000Z");
    /* This pins only the two facts the frozen reader needs on the emitted body. Whether the route
       actually answers — and matches production URL by URL — is the parity run's check, not this
       unit test's. */
  });

  it("refuses a site with no webmaster token, in one sentence", async () => {
    state.token = null;
    await expect(buildReviewContent(database, site)).rejects.toThrow(
      "This site has no webmaster token, so its content cannot be frozen for a review.",
    );
  });

  it("gives a connected site with no CMS token a valid empty snapshot instead of a refusal", async () => {
    /* A connected repository has no EmDash to read. It still renders source, so its review has
       content — none — not a refusal that would leave the frame with no document at all. */
    state.token = null;
    const connected: SiteRow = { ...site, provider: "wix", name: "Connected Site", code_repo: "owner/connected" };

    const content = await buildReviewContent(database, connected);

    expect(content.body).toEqual({ settings: { title: "Connected Site" }, menus: {}, entries: {} });
    // Valid by the runtime's own rule, so the freeze it is written with verifies.
    expect(await sha256(canonicalJson(content.body))).toBe(content.digest);
    // Nothing was asked of the site's API: there is no EmDash behind this connector.
    expect(state.calls.filter((call) => call.url.includes("/_emdash/"))).toEqual([]);
  });

  it("refuses a site with no repository, in one sentence", async () => {
    await expect(buildReviewContent(database, { ...site, code_repo: null })).rejects.toThrow(
      "This site has no repository, so its content cannot be frozen for a review.",
    );
    await expect(buildReviewContent(database, { ...site, provider: "wix", code_repo: null })).rejects.toThrow(
      "This site has no repository, so its content cannot be frozen for a review.",
    );
  });

  it("treats a collection the site does not have (404) as absent, and other fields still read", async () => {
    state.failed.posts = 404;

    const content = await buildReviewContent(database, site);

    expect(content.body.entries.posts).toBeUndefined();
    expect(content.body.entries.pages?.map((entry) => entry.id)).toEqual(["about", "home"]);
    expect(content.body.menus.primary?.items.length).toBeGreaterThan(0);
  });

  it("propagates a failed collection read instead of freezing an empty collection", async () => {
    state.failed.products = 500;
    state.workspace = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });

    // The read fails, so there is no body that could claim products are empty…
    await expect(buildReviewContent(database, site)).rejects.toThrow(/products.*500|500/);
    // …and nothing is posted to the workspace under this revision's name.
    expect(state.calls.filter((call) => call.url.endsWith("/review-content"))).toEqual([]);
  });
});

