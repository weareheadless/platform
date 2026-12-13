import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteApiError } from "@platform/sites";

import { buildReviewContent, canonicalJson, ensureReviewContent, writeReviewContent } from "@/lib/review-content";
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
    await expect(writeReviewContent(database, site, "rev-abc123")).rejects.toThrow();
    expect(state.calls.filter((call) => call.url.endsWith("/review-content"))).toEqual([]);
  });

  it("posts the content against the revision identity and answers with its digest and size", async () => {
    state.workspace = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });

    const result = await writeReviewContent(database, site, "rev-abc123");

    const request = state.calls.find((call) => call.url.includes("/review-content"))!;
    expect(request.url).toBe("https://agent.test/api/revision/rev-abc123/review-content");
    expect(request.init?.method).toBe("POST");
    expect(new Headers(request.init?.headers).get("authorization")).toBe("Bearer workspace-token");
    const body = JSON.parse(String(request.init?.body)) as { digest: string; content: unknown };
    expect(body).toEqual({ digest: result.digest, content: expect.any(Object) });
    // What was posted describes itself by the runtime's rule, which is what it will check.
    expect(await sha256(canonicalJson(body.content))).toBe(body.digest);
    expect(result.bytes).toBe(new TextEncoder().encode(String(request.init?.body)).length);
  });

  it("a workspace that refuses the write is a failure, not a silent success", async () => {
    state.workspace = () => new Response(JSON.stringify({ error: "no room for this revision" }), { status: 500 });
    await expect(writeReviewContent(database, site, "rev-abc123")).rejects.toThrow(
      /would not take this review's content \(500\)/,
    );
  });
});

/**
 * Freezing only what is not frozen.
 *
 * Every draw of a revision asks for its content, and a freeze reads the whole live site, so the
 * question comes before the work: a revision that already has content costs one small GET and
 * nothing else.
 */
describe("the content a revision is ensured to have", () => {
  const json = { "content-type": "application/json" };

  it("asks the workspace once and builds nothing when the revision already has content", async () => {
    state.workspace = (pathname, method) =>
      pathname.endsWith("/revision/rev-abc123/review-content") && method === "GET"
        ? new Response(JSON.stringify({ identity: "rev-abc123", digest: "a".repeat(64), bytes: 4_096, prepared_at: "2026-12-13T00:00:00Z" }), {
            status: 200,
            headers: json,
          })
        : new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });

    await expect(ensureReviewContent(database, site, "rev-abc123")).resolves.toEqual({ digest: "a".repeat(64), bytes: 4_096 });

    // One question, on the revision's own route, and the answer is the digest that was already there.
    const asked = state.calls.filter((call) => call.url.startsWith("https://agent.test/"));
    expect(asked.map((call) => call.url)).toEqual(["https://agent.test/api/revision/rev-abc123/review-content"]);
    expect(asked[0]!.init?.method).toBe("GET");
    // No write, and — the point of asking — no read of the live site at all.
    expect(state.calls.filter((call) => call.url.includes("/_emdash/"))).toEqual([]);
  });

  it("builds and writes the content when the revision has none", async () => {
    state.workspace = (pathname, method) =>
      pathname.endsWith("/review-content") && method === "GET"
        ? new Response(JSON.stringify({ error: "this revision has no review content yet" }), { status: 404, headers: json })
        : new Response(JSON.stringify({ ok: true }), { status: 200, headers: json });

    const result = await ensureReviewContent(database, site, "rev-abc123");

    expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    // The live site was read, and the content was posted against the revision whose content was missing.
    expect(state.calls.some((call) => call.url.includes("/_emdash/api/mcp"))).toBe(true);
    const posted = state.calls.find((call) => call.url.endsWith("/review-content") && call.init?.method === "POST");
    expect(posted?.url).toBe("https://agent.test/api/revision/rev-abc123/review-content");
    expect(result.bytes).toBe(new TextEncoder().encode(String(posted!.init!.body)).length);
  });

  it("rewrites the content when the digest it is asked for is not the one frozen", async () => {
    /* Same source identity, different content: a content-only change. The frozen snapshot is
       another review's content, so it must not be drawn as this one's. */
    const frozenDigest = "a".repeat(64);
    state.workspace = (pathname, method) =>
      pathname.endsWith("/review-content") && method === "GET"
        ? new Response(JSON.stringify({ identity: "rev-abc123", digest: frozenDigest, bytes: 4_096 }), { status: 200, headers: json })
        : new Response(JSON.stringify({ ok: true }), { status: 200, headers: json });

    const result = await ensureReviewContent(database, site, "rev-abc123", "b".repeat(64));

    expect(result.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.digest).not.toBe(frozenDigest);
    // The live site was read and the new content posted, instead of trusting the old digest.
    expect(state.calls.some((call) => call.url.includes("/_emdash/api/mcp"))).toBe(true);
    expect(state.calls.find((call) => call.url.endsWith("/review-content") && call.init?.method === "POST")).toBeTruthy();
  });

  it("trusts the frozen content when it is the digest this review is about", async () => {
    const expected = "a".repeat(64);
    state.workspace = (pathname) =>
      pathname.endsWith("/review-content")
        ? new Response(JSON.stringify({ identity: "rev-abc123", digest: expected, bytes: 4_096 }), { status: 200, headers: json })
        : new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });

    await expect(ensureReviewContent(database, site, "rev-abc123", expected)).resolves.toEqual({ digest: expected, bytes: 4_096 });
    expect(state.calls.filter((call) => call.url.includes("/_emdash/"))).toEqual([]);
  });
});
