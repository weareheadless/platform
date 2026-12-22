import { afterEach, describe, expect, it } from "vitest";

import { buildReplaceState, parseItem } from "@/lib/ingest/schema";
import { SiteWriteError, buildMediaFields, listingWriteWarnings, siteCaller, uploadMediaToSite, writeListingToSite } from "@/lib/ingest/site-writer";
import { FakeSiteMcp, baseFacts, baseItem, constructionEntry, mediaEntry } from "./fixtures/ingest-fixtures";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

const SOURCE = { source: "srv-content-platform", mediaAllowHosts: ["static.casamigo.net"] };

async function createLegacyRow(mcp: FakeSiteMcp, slug: string, locale: string, data: Record<string, unknown>, translationOf?: string) {
  const result = (await mcp.call("content_create", {
    collection: "listings",
    slug,
    locale,
    status: "published",
    ...(translationOf ? { translationOf } : {}),
    data: { title: `Legacy ${slug} ${locale}`, source_id: slug, town_slug: "tulum", withdrawn: false, ...data },
  })) as { item: { id: string } };
  return result.item.id;
}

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

  it("adopts matching legacy EN/ES rows in place on replace, keeping id/slug/translation_group and clearing legacy fields", async () => {
    const mcp = new FakeSiteMcp();
    const enId = await createLegacyRow(mcp, "legacy-jade", "en", { memo: "legacy memo", amenities: ["pool"], town: "Legacy Town" });
    const esId = await createLegacyRow(
      mcp,
      "legacy-jade",
      "es",
      { memo: "memo legado", town: "Legacy Town", town_slug: "tulum" },
      enId,
    );
    const enBefore = mcp.items.get(enId)!;
    const group = enBefore.translationGroup;
    const createsBefore = mcp.calls.filter((call) => call.name === "content_create").length;
    const state = buildReplaceState(
      parseItem(
        baseItem({
          externalId: "legacy-jade",
          copy: {
            en: { title: "New Jade", summary: "New EN", brief: null, notices: null },
            es: { title: "New Jade ES", summary: "New ES", brief: null, notices: null },
          },
        }),
        "replace",
      ),
    );
    const result = await writeListingToSite(mcp.call, state, { source: SOURCE, mediaRows: {}, previousRows: null });
    expect(result.rows).toEqual({ en: enId, es: esId });
    expect(result.listingId).toBe(enId);
    expect(mcp.listingsFor("legacy-jade")).toHaveLength(2);
    expect(mcp.calls.filter((call) => call.name === "content_create")).toHaveLength(createsBefore);
    const updates = mcp.calls.filter((call) => call.name === "content_update");
    expect(updates.map((call) => call.args.id)).toEqual([enId, esId]);
    expect(updates[0]!.args).toMatchObject({ id: enId, locale: "en", status: "published" });
    expect(updates[0]!.args).not.toHaveProperty("slug");
    expect(updates[0]!.args).not.toHaveProperty("translationOf");
    expect(updates[0]!.args.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-jade", memo: null, amenities: null, town: null });

    const en = mcp.items.get(enId)!;
    const es = mcp.items.get(esId)!;
    expect(en.slug).toBe("legacy-jade");
    expect(en.translationGroup).toBe(group);
    expect(es.id).toBe(esId);
    expect(es.slug).toBe("legacy-jade");
    expect(es.translationGroup).toBe(group);
    expect(en.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-jade", title: "New Jade", memo: null, amenities: null, town: null });
    expect(es.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-jade", title: "New Jade ES", memo: null, town: null });

    expect(result.adoptions).toBeDefined();
    expect(result.adoptions!.en).toMatchObject({
      mode: "replace",
      cleared_fields: expect.arrayContaining(["memo", "amenities", "town"]),
      before: {
        id: enId,
        slug: "legacy-jade",
        locale: "en",
        translation_group: group,
        source: null,
        source_id: "legacy-jade",
        data: expect.objectContaining({ memo: "legacy memo", amenities: ["pool"], town: "Legacy Town", source_id: "legacy-jade" }),
      },
    });
    expect(result.adoptions?.es?.before).toMatchObject({ id: esId, slug: "legacy-jade", locale: "es", translation_group: group, source: null });
    expect(result.adoptions?.es?.cleared_fields).toEqual(expect.arrayContaining(["memo", "town"]));
  });

  it("keeps legacy fields untouched when a legacy row is adopted on patch", async () => {
    const mcp = new FakeSiteMcp();
    const enId = await createLegacyRow(mcp, "legacy-patch", "en", { memo: "legacy memo", amenities: ["pool"], town: "Legacy Town" });
    const esId = await createLegacyRow(mcp, "legacy-patch", "es", { memo: "memo legado", town: "Legacy Town" }, enId);
    const group = mcp.items.get(enId)!.translationGroup;
    const state = buildReplaceState(
      parseItem(
        baseItem({
          externalId: "legacy-patch",
          copy: {
            en: { title: "Patched", summary: "EN", brief: null, notices: null },
            es: { title: "Patched ES", summary: "ES", brief: null, notices: null },
          },
        }),
        "patch",
      ),
    );
    const result = await writeListingToSite(mcp.call, state, { source: SOURCE, mediaRows: {}, previousRows: null, mode: "patch" });
    expect(result.rows).toEqual({ en: enId, es: esId });
    expect(result.adoptions!.en).toMatchObject({ mode: "patch", cleared_fields: [], before: { id: enId, translation_group: group } });
    expect(mcp.items.get(enId)!.data).toMatchObject({ source: "srv-content-platform", source_id: "legacy-patch", memo: "legacy memo", amenities: ["pool"], town: "Legacy Town" });
    expect(mcp.items.get(enId)!.translationGroup).toBe(group);
    expect(mcp.items.get(esId)!.translationGroup).toBe(group);
  });

  it("writes sourced shared facts to both locales and adopts them only when supplied", async () => {
    const mcp = new FakeSiteMcp();
    const legacyFields = {
      amenities: ["legacy amenity"],
      price_history: { history: [{ date: "2025-01-01", price_min: 1 }] },
      price_per_sqm: { indicative: true, currency: "USD", values: { old: 1 } },
      confidence: { level: "low", reasons: ["legacy"], reasonsEs: [], sourcesNewest: "2025-01-01T00:00:00Z" },
      sales_progress: { soldShare: 0.1, unitsPrinted: 10, sold: 1, asOf: "2025-01-01", stale: true, change: null, changeNullReason: "legacy" },
      price_position: { types: { old: { value: 1 } } },
      pois: [{ name: "Old POI" }],
    };
    const enId = await createLegacyRow(mcp, "facts-jade", "en", legacyFields);
    const esId = await createLegacyRow(mcp, "facts-jade", "es", legacyFields, enId);
    const facts = baseFacts({
      amenities: ["pool", "gym"],
      priceHistory: [
        { date: "2026-04-24", price: 240000, priceMax: null, currency: "USD" },
        { date: "2026-05-01", price: 250000, priceMax: 280000, currency: "USD" },
      ],
      pricePerSqm: { currency: "USD", indicative: true, values: { "1 bedroom": 2400 } },
      confidence: { level: "high", reasons: ["two sheets"], reasonsEs: ["dos hojas"], sourcesNewest: "2026-12-15T18:00:00Z" },
      salesProgress: {
        soldShare: 0.5,
        unitsPrinted: 42,
        sold: 21,
        asOf: "2026-12-15",
        stale: false,
        change: { fromShare: 0.357, soldDelta: 6, shareDeltaPts: 14.3, months: 3 },
        changeNullReason: null,
      },
      pricePosition: {
        types: {
          "1_bed": {
            value: 2400,
            currency: "USD",
            statedValue: 2400,
            statedCurrency: "USD",
            rateAsOf: "2026-12-15",
            townMedian: 2100,
            ratio: 1.143,
            cohortSize: 18,
            indicative: true,
          },
        },
      },
    });
    const state = buildReplaceState(parseItem(baseItem({ externalId: "facts-jade", facts }), "replace"));
    const result = await writeListingToSite(mcp.call, state, { source: SOURCE, mediaRows: {}, previousRows: null });
    expect(result.rows).toEqual({ en: enId, es: esId });
    expect(result.adoptions!.en!.cleared_fields).toEqual(["pois"]);
    expect(result.adoptions!.es!.cleared_fields).toEqual(["pois"]);
    expect(result.warnings).toEqual(["field_cleared_on_adopt:pois"]);
    for (const id of [enId, esId]) {
      expect(mcp.items.get(id)!.data).toMatchObject({
        amenities: ["pool", "gym"],
        price_history: facts.priceHistory,
        price_per_sqm: facts.pricePerSqm,
        confidence: facts.confidence,
        sales_progress: facts.salesProgress,
        price_position: facts.pricePosition,
        pois: null,
      });
    }

    const omitted = new FakeSiteMcp();
    const omittedEn = await createLegacyRow(omitted, "facts-cleared", "en", legacyFields);
    const omittedEs = await createLegacyRow(omitted, "facts-cleared", "es", legacyFields, omittedEn);
    const omittedState = buildReplaceState(parseItem(baseItem({ externalId: "facts-cleared" }), "replace"));
    const omittedResult = await writeListingToSite(omitted.call, omittedState, { source: SOURCE, mediaRows: {}, previousRows: null });
    expect(omittedResult.rows).toEqual({ en: omittedEn, es: omittedEs });
    expect(omittedResult.adoptions!.en!.cleared_fields).toEqual([
      "pois",
      "amenities",
      "price_history",
      "price_per_sqm",
      "confidence",
      "sales_progress",
      "price_position",
    ]);
    expect(omittedResult.warnings).toEqual([
      "field_cleared_on_adopt:amenities,confidence,pois,price_history,price_per_sqm,price_position,sales_progress",
    ]);
    for (const id of [omittedEn, omittedEs]) {
      expect(omitted.items.get(id)!.data).toMatchObject({
        amenities: null,
        price_history: null,
        price_per_sqm: null,
        confidence: null,
        sales_progress: null,
        price_position: null,
        pois: null,
      });
    }
  });

  it("keeps omitted sourced facts on patch adoption and clears explicit nulls", async () => {
    const legacyFields = {
      amenities: ["legacy amenity"],
      price_history: [{ date: "2025-01-01", price: 1, priceMax: null, currency: "USD" }],
      price_per_sqm: { indicative: true, currency: "USD", values: { old: 1 } },
      confidence: { level: "low", reasons: ["legacy"], reasonsEs: [], sourcesNewest: "2025-01-01T00:00:00Z" },
      sales_progress: { soldShare: 0.1, unitsPrinted: 10, sold: 1, asOf: "2025-01-01", stale: true, change: null, changeNullReason: "legacy" },
      price_position: { types: { old: { value: 1 } } },
    };
    const mcp = new FakeSiteMcp();
    const enId = await createLegacyRow(mcp, "facts-patch", "en", legacyFields);
    const esId = await createLegacyRow(mcp, "facts-patch", "es", legacyFields, enId);
    const parsed = parseItem(
      baseItem({
        externalId: "facts-patch",
        facts: baseFacts(),
        copy: {
          en: { title: "Patched", summary: "EN", brief: null, notices: null },
          es: { title: "Patched ES", summary: "ES", brief: null, notices: null },
        },
      }),
      "patch",
    );
    const state = buildReplaceState(parsed);
    const kept = await writeListingToSite(mcp.call, state, {
      source: SOURCE,
      mediaRows: {},
      previousRows: null,
      mode: "patch",
      presentFacts: parsed.facts?.value,
    });
    expect(kept.adoptions!.en!.cleared_fields).toEqual([]);
    expect(kept.warnings).toBeUndefined();
    for (const id of [enId, esId]) {
      expect(mcp.items.get(id)!.data).toMatchObject(legacyFields);
    }

    const clearedMcp = new FakeSiteMcp();
    const clearedEn = await createLegacyRow(clearedMcp, "facts-null", "en", legacyFields);
    const clearedEs = await createLegacyRow(clearedMcp, "facts-null", "es", legacyFields, clearedEn);
    const clearedParsed = parseItem(
      baseItem({
        externalId: "facts-null",
        facts: { amenities: null, priceHistory: null, pricePerSqm: null, confidence: null, salesProgress: null, pricePosition: null },
        copy: {
          en: { title: "Patched", summary: "EN", brief: null, notices: null },
          es: { title: "Patched ES", summary: "ES", brief: null, notices: null },
        },
      }),
      "patch",
    );
    const cleared = await writeListingToSite(clearedMcp.call, buildReplaceState(clearedParsed), {
      source: SOURCE,
      mediaRows: {},
      previousRows: null,
      mode: "patch",
      presentFacts: clearedParsed.facts?.value,
    });
    expect(cleared.adoptions!.en!.cleared_fields).toEqual([]);
    for (const id of [clearedEn, clearedEs]) {
      expect(clearedMcp.items.get(id)!.data).toMatchObject({
        amenities: null,
        price_history: null,
        price_per_sqm: null,
        confidence: null,
        sales_progress: null,
        price_position: null,
      });
    }
  });

  it("adopts a single legacy row and creates the missing locale in the same translation_group", async () => {
    for (const existingLocale of ["en", "es"] as const) {
      const mcp = new FakeSiteMcp();
      const slug = `solo-${existingLocale}`;
      const existingId = await createLegacyRow(mcp, slug, existingLocale, {});
      const legacy = mcp.items.get(existingId)!;
      const legacyGroup = legacy.translationGroup;
      const state = buildReplaceState(
        parseItem(
          baseItem({
            externalId: slug,
            copy: {
              en: { title: "Solo", summary: "EN", brief: null, notices: null },
              es: { title: "Solo ES", summary: "ES", brief: null, notices: null },
            },
          }),
          "replace",
        ),
      );
      const callsBeforeWrite = mcp.calls.length;
      const result = await writeListingToSite(mcp.call, state, { source: SOURCE, mediaRows: {}, previousRows: null });
      const otherLocale = existingLocale === "en" ? "es" : "en";
      expect(result.rows[existingLocale]).toBe(existingId);
      expect(result.rows[otherLocale]).toMatch(/^entry-/);
      // Existing row is adopted/updated before the missing locale is created, so EmDash's
      // translationOf inheritance picks up the ingested shared fields from the adopted row.
      const writeOps = mcp.calls
        .slice(callsBeforeWrite)
        .filter((call) => call.name === "content_update" || call.name === "content_create");
      expect(writeOps[0]!.name).toBe("content_update");
      expect(writeOps[0]!.args.id).toBe(existingId);
      expect(writeOps[1]!.name).toBe("content_create");
      expect(writeOps[1]!.args.translationOf).toBe(existingId);
      expect(mcp.listingsFor(slug)).toHaveLength(2);
      expect(mcp.items.get(result.rows[otherLocale]!)!.translationGroup).toBe(legacyGroup);
      expect(mcp.items.get(existingId)!.translationGroup).toBe(legacyGroup);
      expect(result.adoptions && Object.keys(result.adoptions)).toEqual([existingLocale]);
      expect(mcp.items.get(result.rows[otherLocale]!)!.data).toMatchObject({ source: "srv-content-platform", source_id: slug });
      expect(mcp.items.get(existingId)!.data).toMatchObject({ source: "srv-content-platform", source_id: slug });
    }
  });

  it("never takes over another source's row and reports ambiguous legacy candidates as conflicts", async () => {
    const other = new FakeSiteMcp();
    const ownedId = await createLegacyRow(other, "owned-elsewhere", "en", { source: "other-source" });
    const beforeOwned = JSON.parse(JSON.stringify(other.items.get(ownedId)!));
    const stateOwned = buildReplaceState(parseItem(baseItem({ externalId: "owned-elsewhere" }), "replace"));
    const updateCallsBefore = other.calls.filter((call) => call.name === "content_update").length;
    await expect(writeListingToSite(other.call, stateOwned, { source: SOURCE, mediaRows: {}, previousRows: null })).rejects.toMatchObject({
      name: "SiteWriteError",
      code: "OTHER_SOURCE_CONFLICT",
    });
    expect(other.calls.filter((call) => call.name === "content_update")).toHaveLength(updateCallsBefore);
    expect(other.items.get(ownedId)).toEqual(beforeOwned);
    expect(other.listingsFor("owned-elsewhere")).toHaveLength(1);

    const ambiguous = new FakeSiteMcp();
    // One candidate matches slug, a second legacy row matches legacy source_id -> two candidates.
    const a = await createLegacyRow(ambiguous, "ambig", "en", { source_id: "legacy-slug-other" });
    const b = await createLegacyRow(ambiguous, "ambig-other", "en", { source_id: "ambig" });
    const stateAmbig = buildReplaceState(parseItem(baseItem({ externalId: "ambig" }), "replace"));
    const updatesBefore = ambiguous.calls.filter((call) => call.name === "content_update").length;
    await expect(writeListingToSite(ambiguous.call, stateAmbig, { source: SOURCE, mediaRows: {}, previousRows: null })).rejects.toMatchObject({
      name: "SiteWriteError",
      code: "LEGACY_ROW_AMBIGUOUS",
    });
    expect(ambiguous.calls.filter((call) => call.name === "content_update")).toHaveLength(updatesBefore);
    expect(ambiguous.calls.filter((call) => call.name === "content_create").length).toBe(2);
    expect(ambiguous.items.get(a)!.data.source).toBeUndefined();
    expect(ambiguous.items.get(b)!.data.source).toBeUndefined();
  });

  it("computes location_downgrade and field_cleared_on_adopt warnings without blocking", () => {
    // Precision lowered with coordinates kept (exact -> place).
    expect(
      listingWriteWarnings(
        [{ kind: "update", before: { lat: 20.2, lng: -87.4, location_precision: "exact" }, after: { lat: 20.2, lng: -87.4, location_precision: "place" } }],
        "replace",
      ),
    ).toEqual(["location_downgrade"]);
    // Adoption clearing coordinates and legacy/contract values lists the non-null fields that became null.
    expect(
      listingWriteWarnings(
        [
          {
            kind: "adopt",
            before: {
              source_id: "legacy",
              title: "Old",
              lat: 20.2,
              lng: -87.4,
              location_precision: "place",
              rating: "A",
              summary: "Old summary",
              town: "Old Town",
            },
            after: {
              source_id: "legacy",
              title: "New",
              lat: null,
              lng: null,
              location_precision: "none",
              rating: null,
              summary: "New summary",
              town: null,
              amenities: null,
            },
          },
        ],
        "replace",
      ),
    ).toEqual(["location_downgrade", "field_cleared_on_adopt:lat,lng,rating,town"]);
    // Patch never clears fields and emits no warning; a write that keeps the row emits none.
    expect(
      listingWriteWarnings(
        [{ kind: "adopt", before: { lat: 20.2, lng: -87.4, town: "Old" }, after: { lat: null, lng: null, town: null } }],
        "patch",
      ),
    ).toEqual([]);
    expect(
      listingWriteWarnings(
        [{ kind: "update", before: { lat: 20.2, lng: -87.4, location_precision: "place" }, after: { lat: 20.2, lng: -87.4, location_precision: "place" } }],
        "replace",
      ),
    ).toEqual([]);
  });
});
