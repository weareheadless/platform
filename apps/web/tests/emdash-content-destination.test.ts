import { afterEach, describe, expect, it } from "vitest";

import type { DestinationArtifact, DestinationTarget } from "@/lib/content-destinations";
import { contentDestinationFor } from "@/lib/content-destination-registry";
import { emdashContentDestination, emdashDestinationFor } from "@/lib/emdash-content-destination";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

/**
 * The EmDash platform-site destination, against a local MCP stub that answers the recorded
 * EmDash tool envelopes. No request leaves 127.0.0.1, and the stub records every tool call so a
 * test can prove that publishing is never called and that a retry does not create a second post.
 */

type StubMedia = { id: string; storageKey: string; filename: string; mimeType: string; alt?: string; caption?: string; width: number; height: number };
type StubItem = {
  id: string;
  collection: string;
  slug: string;
  locale: string;
  status: string;
  data: Record<string, unknown>;
  seo: Record<string, unknown>;
  translationOf?: string;
  _rev: string;
};

type McpBody = { params?: { name?: string; arguments?: Record<string, unknown> } };

function ok(data: unknown): StubReply {
  return {
    status: 200,
    json: {
      jsonrpc: "2.0",
      id: "1",
      result: { content: [{ type: "text", text: JSON.stringify(data) }] },
    },
  };
}

function fail(code: string, message = code): StubReply {
  return {
    status: 200,
    json: {
      jsonrpc: "2.0",
      id: "1",
      result: {
        isError: true,
        _meta: { code },
        content: [{ type: "text", text: `[${code}] ${message}` }],
      },
    },
  };
}

const open: Stub[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((stub) => stub.close()));
});

async function startMcdash() {
  const items = new Map<string, StubItem>();
  const media = new Map<string, StubMedia>();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let seq = 0;

  const findItem = (collection: string, id: string, locale?: string): StubItem | null => {
    for (const item of items.values()) {
      if (item.collection !== collection) continue;
      if (item.id === id) return item;
      if (item.slug === id && (!locale || item.locale === locale)) return item;
    }
    return null;
  };

  const stub = await startStub((request) => {
    if (request.pathname === "/cover.jpg") {
      return { status: 200, text: "fixture-jpeg-bytes", headers: { "content-type": "image/jpeg" } };
    }
    if (request.pathname !== "/_emdash/api/mcp") {
      return { status: 404, json: { error: "not found" } };
    }
    const body = request.body as McpBody;
    const name = body.params?.name ?? "";
    const args = body.params?.arguments ?? {};
    calls.push({ name, args });

    if (name === "schema_get_collection") {
      const slug = String(args.slug ?? "");
      if (slug !== "posts") return fail("COLLECTION_NOT_FOUND", `Collection '${slug}' not found`);
      return ok({
        slug,
        fields: [
          { slug: "title", type: "string", required: true },
          { slug: "excerpt", type: "text" },
          { slug: "cover", type: "image" },
          { slug: "body", type: "portableText" },
        ],
      });
    }

    if (name === "content_get") {
      const collection = String(args.collection ?? "");
      const id = String(args.id ?? "");
      const item = findItem(collection, id, typeof args.locale === "string" ? args.locale : undefined);
      if (!item) return fail("NOT_FOUND", `Content item not found: ${id}`);
      return ok({ item, _rev: item._rev });
    }

    if (name === "content_list") {
      const collection = String(args.collection ?? "");
      const list = [...items.values()].filter((item) => item.collection === collection);
      return ok({ items: list, nextCursor: null });
    }

    if (name === "media_upload") {
      seq += 1;
      const id = `media-${seq}`;
      const filename = String(args.filename ?? "cover.jpg");
      const item: StubMedia = {
        id,
        storageKey: `${id}.jpg`,
        filename,
        mimeType: String(args.contentType ?? "image/jpeg"),
        ...(typeof args.alt === "string" ? { alt: args.alt } : {}),
        ...(typeof args.caption === "string" ? { caption: args.caption } : {}),
        width: 1200,
        height: 800,
      };
      media.set(id, item);
      return ok({ item, deduplicated: false });
    }

    if (name === "content_create") {
      const collection = String(args.collection ?? "");
      const data = (args.data ?? {}) as Record<string, unknown>;
      const slug = String(args.slug ?? "");
      const locale = String(args.locale ?? "en");
      const title = typeof data.title === "string" ? data.title.trim() : "";
      if (!title) return fail("VALIDATION_ERROR", "title is required");
      if ([...items.values()].some((item) => item.collection === collection && item.slug === slug && item.locale === locale)) {
        return fail("SLUG_CONFLICT", `Slug '${slug}' already exists in ${locale}`);
      }
      seq += 1;
      const id = `entry-${seq}`;
      const item: StubItem = {
        id,
        collection,
        slug,
        locale,
        status: String(args.status ?? "draft"),
        data,
        seo: (args.seo as Record<string, unknown>) ?? {},
        ...(typeof args.translationOf === "string" ? { translationOf: args.translationOf } : {}),
        _rev: `rev-${seq}`,
      };
      items.set(`${collection}:${id}`, item);
      return ok({ item, _rev: item._rev });
    }

    if (name === "content_publish") {
      return fail("FORBIDDEN", "the destination adapter must never publish");
    }

    if (name === "content_update") {
      const item = findItem(String(args.collection ?? ""), String(args.id ?? ""));
      if (!item) return fail("NOT_FOUND", "Content item not found");
      if (typeof args._rev === "string" && args._rev !== item._rev) return fail("CONFLICT", "revision changed");
      seq += 1;
      item.data = { ...item.data, ...((args.data as Record<string, unknown>) ?? {}) };
      if (args.seo) item.seo = args.seo as Record<string, unknown>;
      item._rev = `rev-${seq}`;
      return ok({ item, _rev: item._rev });
    }

    return fail("UNKNOWN_TOOL", name);
  });
  open.push(stub);

  return {
    stub,
    items,
    media,
    calls,
    toolCalls: (name: string) => calls.filter((call) => call.name === name),
  };
}

function adapter(stub: Stub) {
  return emdashContentDestination({
    mapping: { siteId: "site-platform", url: stub.url, domain: "platform.example.test" },
    token: "fixture-mcp-token",
    baseUrl: stub.url,
  });
}

function target(overrides: Partial<DestinationTarget> = {}): DestinationTarget {
  return { reference: "site-platform", collection: "posts", entryId: null, baseRevision: null, ...overrides };
}

function article(overrides: Partial<DestinationArtifact> = {}): DestinationArtifact {
  return {
    title: "What changed this week",
    body: "## A heading\n\nSoup, and more soup.",
    locale: "en",
    locales: [
      {
        locale: "en",
        title: "What changed this week",
        body: "## A heading\n\nSoup, and more soup.",
        excerpt: "The week in one read.",
        seo: { title: "This week in the market", description: "What the change means for owners." },
      },
    ],
    hash: "sha256:artifact-en",
    ...overrides,
  };
}

describe("the EmDash platform destination", () => {
  it("resolves a draft-capable, non-publishing destination for an article", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);

    const resolved = await destination.resolve(target(), "article");
    expect(resolved.state).toBe("ready");
    if (resolved.state !== "ready") return;
    expect(resolved.capabilities).toMatchObject({ draft: true, readback: true, publish: false });
    expect(resolved.schema?.schemaId).toBe("posts");
    expect(resolved.entry).toBeNull();

    const other = await destination.resolve(target(), "collection_entry");
    expect(other).toMatchObject({ state: "schema_unsupported", code: "destination_kind_unsupported" });
  });

  it("writes a draft post with title, body, excerpt, SEO, locale and a featured image through media_upload", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const imageArtifact = article();
    imageArtifact.locales[0]!.image = { url: `${emdash.stub.url}/cover.jpg`, alt: "A bowl of soup", credit: "Photo by Fixture" };

    const written = await destination.write({
      target: target(),
      artifact: imageArtifact,
      kind: "article",
      operationKey: "delivery|gen-key|hash-en",
      expectedBaseRevision: null,
      action: "draft",
    });
    expect(written.state).toBe("written");
    if (written.state !== "written") return;
    expect(written.live).toBe(false);
    expect(written.entryId).toBeTruthy();

    const [item] = [...emdash.items.values()];
    expect(item!.status).toBe("draft");
    expect(item!.locale).toBe("en");
    expect(item!.data.title).toBe("What changed this week");
    expect(item!.data.body).toContain("Soup, and more soup.");
    expect(item!.data.excerpt).toBe("The week in one read.");
    expect((item!.data.cover as Record<string, unknown>).id).toBe("media-1");
    expect((item!.data.cover as Record<string, unknown>).provider).toBe("local");
    expect((item!.data.cover as Record<string, unknown>).alt).toBe("A bowl of soup");
    expect(item!.seo).toEqual({ title: "This week in the market", description: "What the change means for owners." });

    expect(emdash.toolCalls("media_upload")).toHaveLength(1);
    expect(emdash.toolCalls("media_upload")[0]!.args).toMatchObject({
      filename: "cover.jpg",
      contentType: "image/jpeg",
      alt: "A bowl of soup",
      caption: "Photo by Fixture",
    });
    expect(emdash.toolCalls("content_create")).toHaveLength(1);
    expect(emdash.toolCalls("content_create")[0]!.args).toMatchObject({ collection: "posts", status: "draft", locale: "en" });
    expect(emdash.toolCalls("content_publish")).toHaveLength(0);

    const readBack = await destination.read({ target: target(), entryId: written.entryId });
    expect(readBack).toMatchObject({ state: "ok", entryId: written.entryId, live: false });
    if (readBack.state !== "ok") return;
    expect(readBack.fields).toMatchObject({
      title: "What changed this week",
      excerpt: "The week in one read.",
      seo_title: "This week in the market",
      seo_description: "What the change means for owners.",
      locale: "en",
      status: "draft",
    });
    expect(readBack.url).toBe(`https://platform.example.test/blog/${item!.slug}`);
  });

  it("writes one draft per locale and links translations to the primary entry", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const multilingual = article({
      locales: [
        { locale: "en", title: "Winter menu", body: "Soup.", seo: { title: "Winter", description: "English" } },
        { locale: "es", title: "Menú de invierno", body: "Sopa.", seo: { title: "Invierno", description: "Español" } },
      ],
    });
    const written = await destination.write({
      target: target(),
      artifact: multilingual,
      kind: "article",
      operationKey: "delivery|gen-key|hash-multi",
      expectedBaseRevision: null,
      action: "draft",
    });
    expect(written.state).toBe("written");
    if (written.state !== "written") return;
    expect(emdash.items.size).toBe(2);
    const entries = [...emdash.items.values()];
    const primary = entries.find((entry) => entry.locale === "en")!;
    const translated = entries.find((entry) => entry.locale === "es")!;
    expect(written.entryId).toBe(primary.id);
    expect(translated.translationOf).toBe(primary.id);
    expect(translated.data.title).toBe("Menú de invierno");
    expect(translated.seo.title).toBe("Invierno");
    const creates = emdash.toolCalls("content_create").map((call) => call.args);
    expect(creates).toHaveLength(2);
    expect(creates[1]!.translationOf).toBe(primary.id);
    expect(emdash.toolCalls("content_publish")).toHaveLength(0);
  });

  it("is idempotent per operation: a repeated write finds the same draft and creates nothing new", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const input = {
      target: target(),
      artifact: article(),
      kind: "article" as const,
      operationKey: "delivery|gen-key|hash-idem",
      expectedBaseRevision: null,
      action: "draft" as const,
    };
    const first = await destination.write(input);
    const second = await destination.write(input);
    expect(first.state).toBe("written");
    expect(second.state).toBe("written");
    if (first.state !== "written" || second.state !== "written") return;
    expect(second.entryId).toBe(first.entryId);
    expect(emdash.items.size).toBe(1);
    expect(emdash.toolCalls("content_create")).toHaveLength(1);
  });

  it("refuses publish and non-article writes without touching the site", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const published = await destination.write({
      target: target(),
      artifact: article(),
      kind: "article",
      operationKey: "delivery|gen-key|publish",
      expectedBaseRevision: null,
      action: "publish",
    });
    expect(published).toMatchObject({ state: "unsupported", code: "destination_publish_unsupported" });
    const entry = await destination.write({
      target: target(),
      artifact: article(),
      kind: "collection_entry",
      operationKey: "delivery|gen-key|entry",
      expectedBaseRevision: null,
      action: "draft",
    });
    expect(entry).toMatchObject({ state: "unsupported", code: "destination_kind_unsupported" });
    expect(emdash.calls).toHaveLength(0);
  });

  it("refuses an update whose base revision changed instead of overwriting the entry", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const created = await destination.write({
      target: target(),
      artifact: article(),
      kind: "article",
      operationKey: "delivery|gen-key|update-seed",
      expectedBaseRevision: null,
      action: "draft",
    });
    if (created.state !== "written") throw new Error("fixture write failed");
    const conflict = await destination.write({
      target: target({ entryId: created.entryId }),
      artifact: article({ title: "Owner changed it" }),
      kind: "article",
      operationKey: "delivery|gen-key|update",
      expectedBaseRevision: "rev-wrong",
      action: "draft",
    });
    expect(conflict).toMatchObject({ state: "conflict", code: "destination_revision_conflict" });
    expect(emdash.toolCalls("content_update")).toHaveLength(0);
  });

  it("reports a missing entry as missing on read", async () => {
    const emdash = await startMcdash();
    const destination = adapter(emdash.stub);
    const missing = await destination.read({ target: target(), entryId: "missing" });
    expect(missing).toMatchObject({ state: "missing", code: "entry_missing" });
  });

  it("uses the site hosting to choose the destination adapter, never the provider or a tenant flag", async () => {
    const { database, sqlite } = testDatabase();
    seedCustomer(sqlite, "tenant-a");
    seedCustomer(sqlite, "tenant-b");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, url, status, provider, hosting, domain) VALUES ('site-platform', 'tenant-a', 'https://site-platform.weareheadless.site', 'ready', 'emdash', 'platform', 'example.test')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, url, status, provider, hosting) VALUES ('site-worker', 'tenant-a', 'https://worker.invalid', 'ready', 'worker', 'worker')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, url, status, provider, hosting) VALUES ('site-misdeclared', 'tenant-a', 'https://misdeclared.invalid', 'ready', 'emdash', 'wix')",
      )
      .run();

    const platform = await contentDestinationFor(database, "tenant-a", target({ reference: "site-platform" }));
    expect(platform?.name).toBe("emdash");
    expect(await emdashDestinationFor(database, "tenant-a", target({ reference: "site-platform" }))).not.toBeNull();
    expect(await emdashDestinationFor(database, "tenant-b", target({ reference: "site-platform" }))).toBeNull();
    expect(await contentDestinationFor(database, "tenant-a", target({ reference: "site-worker" }))).toBeNull();
    expect(await emdashDestinationFor(database, "tenant-a", target({ reference: "site-worker" }))).toBeNull();
    // Provider worker maps to worker hosting even when a legacy row still says platform.
    sqlite.prepare("UPDATE sites SET hosting = 'platform' WHERE id = 'site-worker'").run();
    expect(await contentDestinationFor(database, "tenant-a", target({ reference: "site-worker" }))).toBeNull();
    expect(await emdashDestinationFor(database, "tenant-a", target({ reference: "site-worker" }))).toBeNull();
    expect(await contentDestinationFor(database, "tenant-a", target({ reference: "site-misdeclared" }))).toBeNull();
    expect(await contentDestinationFor(database, "tenant-b", target({ reference: "site-platform" }))).toBeNull();
  });
});
