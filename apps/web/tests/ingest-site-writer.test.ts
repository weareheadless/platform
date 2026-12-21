import { afterEach, describe, expect, it } from "vitest";

import { buildReplaceState, parseItem } from "@/lib/ingest/schema";
import { SiteWriteError, buildMediaFields, siteCaller, uploadMediaToSite, writeListingToSite } from "@/lib/ingest/site-writer";
import { baseFacts, baseItem, constructionEntry, mediaEntry } from "./fixtures/ingest-fixtures";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

const open: Stub[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((stub) => stub.close()));
});

function sse(result: unknown): StubReply {
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    text: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`,
  };
}

function data(payload: unknown): StubReply {
  return sse({ content: [{ type: "text", text: JSON.stringify(payload) }] });
}

function error(code: string, message: string): StubReply {
  return sse({ isError: true, _meta: { code }, content: [{ type: "text", text: `[${code}] ${message}` }] });
}

type Item = { id: string; slug: string; locale: string; data: Record<string, unknown>; _rev: string; translationOf?: string };

describe("site MCP transport and write path", () => {
  it("writes both locales through the site's MCP endpoint with a sealed bearer and translationOf", async () => {
    const items = new Map<string, Item>();
    const calls: { name: string; args: Record<string, unknown>; authorization: string | undefined }[] = [];
    let seq = 0;
    const stub = await startStub((request) => {
      if (request.pathname !== "/_emdash/api/mcp") return { status: 404, json: { error: "not found" } };
      const body = request.body as { params?: { name?: string; arguments?: Record<string, unknown> } };
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
      const authorization = Array.isArray(request.headers.authorization)
        ? request.headers.authorization[0]
        : request.headers.authorization;
      calls.push({ name, args, authorization });
      if (name === "content_get") {
        const id = String(args.id);
        const locale = args.locale ? String(args.locale) : undefined;
        const found = [...items.values()].find((item) => item.id === id || (item.slug === id && (!locale || item.locale === locale)));
        if (!found) return error("NOT_FOUND", `Content item not found: ${id}`);
        return data({ item: found, _rev: found._rev });
      }
      if (name === "content_create") {
        seq += 1;
        const id = `entry-${seq}`;
        if (args.translationOf && !items.has(String(args.translationOf))) return error("NOT_FOUND", "translation source missing");
        const item: Item = {
          id,
          slug: String(args.slug ?? ""),
          locale: String(args.locale ?? "en"),
          data: { ...((args.data as Record<string, unknown>) ?? {}) },
          _rev: `rev-${seq}`,
          ...(typeof args.translationOf === "string" ? { translationOf: args.translationOf } : {}),
        };
        items.set(id, item);
        return data({ item, _rev: item._rev });
      }
      if (name === "content_update") {
        const found = [...items.values()].find((item) => item.id === String(args.id));
        if (!found) return error("NOT_FOUND", "Content item not found");
        if (args._rev !== found._rev) return error("CONFLICT", "revision changed");
        found.data = { ...found.data, ...((args.data as Record<string, unknown>) ?? {}) };
        seq += 1;
        found._rev = `rev-${seq}`;
        return data({ item: found, _rev: found._rev });
      }
      if (name === "media_upload") {
        seq += 1;
        const id = `media-${seq}`;
        return data({
          item: {
            id,
            storageKey: `${id}.webp`,
            filename: String(args.filename ?? "media.webp"),
            mimeType: String(args.contentType ?? "image/webp"),
            width: 1800,
            height: 1200,
          },
          deduplicated: false,
        });
      }
      return error("UNKNOWN_TOOL", name);
    });
    open.push(stub);

    const caller = siteCaller({ url: stub.url }, "mcp-token-fixture");
    const state = buildReplaceState(parseItem(baseItem(), "replace"));
    const created = await writeListingToSite(caller, state, { source: { source: "srv-content-platform", mediaAllowHosts: ["static.casamigo.net"] }, mediaRows: {}, previousRows: null });
    expect(created.rows).toEqual({ en: "entry-1", es: "entry-2" });
    expect(items.get("entry-1")!.data).toMatchObject({ title: "Jade", summary: "Condos in Aldea Zama", source_id: "jade", source: "srv-content-platform" });
    expect(items.get("entry-2")!.data).toMatchObject({ title: "Jade", summary: "Condos en Aldea Zama", source_id: "jade", source: "srv-content-platform" });
    expect(items.get("entry-2")!.translationOf).toBe("entry-1");
    expect(calls.every((call) => call.authorization === "Bearer mcp-token-fixture")).toBe(true);

    // Update through the stored row ids and fresh _rev tokens.
    const updated = await writeListingToSite(
      caller,
      { ...state, revision: 2, copy: { ...state.copy, en: { ...state.copy.en!, summary: "Updated" } } },
      { source: { source: "srv-content-platform", mediaAllowHosts: ["static.casamigo.net"] }, mediaRows: {}, previousRows: created.rows },
    );
    expect(updated.rows).toEqual({ en: "entry-1", es: "entry-2" });
    expect(items.get("entry-1")!.data.summary).toBe("Updated");
    const updates = calls.filter((call) => call.name === "content_update");
    expect(updates).toHaveLength(2);
    expect(updates[0]!.args).toMatchObject({ id: "entry-1", locale: "en", status: "published", _rev: "rev-1" });
    // The ingested-row marker is set on every update too, both locales.
    expect(updates[0]!.args.data).toMatchObject({ source: "srv-content-platform", source_id: "jade" });
    expect(updates[1]!.args.data).toMatchObject({ source: "srv-content-platform", source_id: "jade" });

    // Media upload posts base64 bytes with filename/contentType; returns the site media item.
    const bytes = new TextEncoder().encode("image-bytes");
    const uploaded = await uploadMediaToSite(caller, bytes, {
      sha256: "a".repeat(64),
      url: "https://static.casamigo.net/property-images/jade/fachada-jade.webp",
      mime: "image/webp",
    });
    expect(uploaded).toMatchObject({ mediaId: expect.stringMatching(/^media-/), storageKey: expect.stringMatching(/\.webp$/), filename: "fachada-jade.webp", mime: "image/webp" });
    const uploadCall = calls.find((call) => call.name === "media_upload")!;
    expect(uploadCall.args).toMatchObject({ filename: "fachada-jade.webp", contentType: "image/webp" });
    // Localized alt/caption belong on each listing row, never the shared media library record.
    expect(uploadCall.args).not.toHaveProperty("alt");
    expect(uploadCall.args).not.toHaveProperty("caption");
    expect(new TextDecoder().decode(new Uint8Array(Buffer.from(String(uploadCall.args.base64), "base64")))).toBe("image-bytes");

    // MCP errors carry the stable EmDash code.
    await expect(caller("content_get", { collection: "listings", id: "missing" })).rejects.toMatchObject({ name: "SiteWriteError", code: "NOT_FOUND" });
    const notFound = caller("content_get", { collection: "listings", id: "missing" });
    await expect(notFound).rejects.toBeInstanceOf(SiteWriteError);
  });

  it("writes place_id from facts.placeId and keeps per-locale construction update caption and alt", async () => {
    const sha = "a".repeat(64);
    const update = constructionEntry(sha, {
      caption: { en: "Construction, December 2026", es: null },
      alt: { en: "Jade under construction", es: "Jade en construcción" },
    });
    const state = buildReplaceState(
      parseItem(
        baseItem({ facts: baseFacts({ placeId: "place-tulum-01" }), constructionUpdates: [update] }),
        "replace",
      ),
    );
    const built = buildMediaFields(
      state,
      { mediaAllowHosts: ["static.casamigo.net"] },
      { [sha]: { mediaId: "media-1", storageKey: "media-1.jpg", mime: "image/jpeg", filename: "obra.jpg", width: 1600, height: 1200 } },
      "en",
    );
    expect(built.constructionUpdates).toEqual([
      expect.objectContaining({
        sha256: sha,
        mediaId: "media-1",
        storageKey: "media-1.jpg",
        caption: { en: "Construction, December 2026", es: null },
        alt: { en: "Jade under construction", es: "Jade en construcción" },
      }),
    ]);

    const items = new Map<string, { id: string; slug: string; locale: string; data: Record<string, unknown>; _rev: string }>();
    let seq = 0;
    const stub = await startStub((request) => {
      if (request.pathname !== "/_emdash/api/mcp") return { status: 404, json: { error: "not found" } };
      const body = request.body as { params?: { name?: string; arguments?: Record<string, unknown> } };
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
      if (name === "content_get") return error("NOT_FOUND", "missing");
      if (name === "content_create") {
        seq += 1;
        const id = `entry-${seq}`;
        const item = {
          id,
          slug: String(args.slug ?? ""),
          locale: String(args.locale ?? "en"),
          data: { ...((args.data as Record<string, unknown>) ?? {}) },
          _rev: `rev-${seq}`,
        };
        items.set(id, item);
        return data({ item, _rev: item._rev });
      }
      return error("UNKNOWN_TOOL", name);
    });
    open.push(stub);
    const caller = siteCaller({ url: stub.url }, "mcp-token-fixture");
    await writeListingToSite(caller, state, {
      source: { source: "srv-content-platform", mediaAllowHosts: ["static.casamigo.net"] },
      mediaRows: { [sha]: { mediaId: "media-1", storageKey: "media-1.jpg", mime: "image/jpeg", filename: "obra.jpg", width: 1600, height: 1200 } },
      previousRows: null,
    });
    expect(items.get("entry-1")!.data).toMatchObject({
      place_id: "place-tulum-01",
      construction_updates: [
        expect.objectContaining({
          caption: { en: "Construction, December 2026", es: null },
          alt: { en: "Jade under construction", es: "Jade en construcción" },
        }),
      ],
    });
  });

  it("localizes cover alt/caption per locale and keeps both values in cover_meta", () => {
    const sha = "b".repeat(64);
    const row = { mediaId: "media-1", storageKey: "media-1.webp", mime: "image/webp", filename: "fachada.webp", width: 1800, height: 1200 };
    const state = buildReplaceState(parseItem(baseItem({ media: [mediaEntry(sha)], coverIndex: 0 }), "replace"));
    const en = buildMediaFields(state, { mediaAllowHosts: ["static.casamigo.net"] }, { [sha]: row }, "en");
    const es = buildMediaFields(state, { mediaAllowHosts: ["static.casamigo.net"] }, { [sha]: row }, "es");
    expect(en.cover).toMatchObject({ alt: "Jade facade", caption: "Facade" });
    expect(es.cover).toMatchObject({ alt: "Fachada de Jade", caption: "Fachada" });
    expect(en.coverMeta).toMatchObject({
      alt: { en: "Jade facade", es: "Fachada de Jade" },
      caption: { en: "Facade", es: "Fachada" },
    });
    expect(es.coverMeta).toMatchObject({
      alt: { en: "Jade facade", es: "Fachada de Jade" },
      caption: { en: "Facade", es: "Fachada" },
    });

    const nullEs = buildReplaceState(
      parseItem(
        baseItem({
          media: [mediaEntry(sha, { alt: { en: "Jade facade", es: null }, caption: { en: "Facade", es: null } })],
          coverIndex: 0,
        }),
        "replace",
      ),
    );
    const esNull = buildMediaFields(nullEs, { mediaAllowHosts: ["static.casamigo.net"] }, { [sha]: row }, "es");
    expect(esNull.cover).toMatchObject({ alt: null, caption: null });
    expect(esNull.coverMeta).toMatchObject({
      alt: { en: "Jade facade", es: null },
      caption: { en: "Facade", es: null },
    });
  });
});
