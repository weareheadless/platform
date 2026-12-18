#!/usr/bin/env node
/**
 * Atlas W1 published-content-v2 reader tests.
 *
 * Proves the Atlas front kit + `lib/data.ts` reader against a fixture that returns the exact
 * published content-v2 envelopes from platform docs/CONTENT-V2.md (no old draft fields):
 *  - envelope slug vs row ULID (links/keys use slug, never the ULID);
 *  - translationGroup pairing with locale-specific slugs, fallback rows marked untranslated;
 *  - entry locale-only lookup + translations-based fallback (no implicit entry fallback);
 *  - cursor pagination past 8 pages (807 rows = 9 pages) and explicit failure on broken pages;
 *  - dataset envelope slug resolution (`fx`, `poi-*`) without reading a separate `fx` collection;
 *  - released platform-kit surface (`getEmDashCollection`, `getEmDashEntry`, `getTranslations`,
 *    `site`/locales) and no unsupported `count` function.
 *
 *   node scripts/test-atlas-content-v2-reader.mjs
 */
import assert from "node:assert/strict";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const { createPublishedV2Fixture } = await import("./fixtures/atlas-content-v2-published.mjs");
const engine = await import("../front/src/kit/engine.ts");
const kit = await import("../front/src/kit/emdash.ts");
const cv2 = await import("../front/src/kit/content-v2.ts");
const data = await import("../front/src/designs/atlas/lib/data.ts");
const model = await import("../front/src/designs/atlas/lib/model.ts");
const projection = await import("../front/scripts/atlas-dev/projection-v2.mjs");

const ENGINE = Symbol.for("weareheadless:engine");
let assertions = 0;
const ok = (value, message) => {
	assert.ok(value, message);
	assertions += 1;
};
const eq = (actual, expected, message) => {
	assert.deepEqual(actual, expected, message);
	assertions += 1;
};
const ULID_RE = /^01[A-Z0-9]{24}$/;

// 1. Declared contract, kit surface, published site/entries/entry/translations shapes.
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;
	eq(engine.CONTENT_CONTRACT, "content-v2", "build contract resolves to content-v2");
	eq(engine.IS_CONTENT_V2, true, "kit v2 flag is active");
	ok(!("count" in cv2), "content-v2 adapter exposes no unsupported count function");

	const site = await cv2.site();
	eq(site.locales, ["en", "es"], "site returns configured locales");
	eq(site.defaultLocale, "en", "site returns defaultLocale");
	ok(!("locale" in site), "site has no old draft locale field");
	eq(site.settings.title, "Atlas Published Fixture", "site returns settings");
	ok(site.menus.primary, "site returns menus");

	const first = await kit.getEmDashCollection("listings", { locale: "en", limit: 100 });
	eq(first.entries.length, 100, "kit reads first 100-row page");
	eq(first.hasMore, true, "published hasMore is exposed");
	ok(typeof first.nextCursor === "string" && first.nextCursor.length > 0, "published nextCursor is exposed");
	eq(first.locale, "en", "page carries resolved locale");
	const row = first.entries[0];
	eq(row.id, "casa-en-slug", "kit entry id is the envelope slug");
	eq(row.slug, "casa-en-slug", "kit entry exposes slug");
	ok(ULID_RE.test(row.rowId), "kit entry exposes the row ULID separately as rowId");
	ok(row.id !== row.rowId, "slug is not the row ULID");
	eq(row.translationGroup, "grp-casa", "kit entry exposes translationGroup");
	eq(row.data.id, row.rowId, "kit merges row id into data");
	eq(row.data.locale, "en", "kit merges locale into data");

	const rawEntries = await cv2.entries("listings", { locale: "en", limit: 100 });
	eq(rawEntries.entries[0].slug, "casa-en-slug", "low-level entries returns envelope slug");
	ok(ULID_RE.test(rawEntries.entries[0].id), "low-level entries keeps ULID in id");
	eq(rawEntries.entries[0].data.slug, undefined, "envelope slug is not in data");
	eq(rawEntries.hasMore, true, "low-level page has hasMore");
	eq(rawEntries.locale, "en", "low-level page has locale");

	const esOnly = await cv2.entry("listings", "casa-es-slug", "es");
	eq(esOnly.locale, "es", "entry returns resolved locale");
	eq(esOnly.entry.slug, "casa-es-slug", "entry resolves slug in requested locale");
	ok(ULID_RE.test(esOnly.entry.id), "entry keeps ULID in id");
	const crossLocale = await cv2.entry("listings", "casa-en-slug", "es");
	eq(crossLocale, { entry: null, locale: "es" }, "entry never falls back to another locale");

	const variants = await kit.getTranslations("listings", esOnly.entry.id);
	eq(variants.translationGroup, "grp-casa", "translations returns translationGroup");
	eq(
		variants.translations.map((item) => [item.locale, item.slug]),
		[["en", "casa-en-slug"], ["es", "casa-es-slug"]],
		"translations lists published locale variants by row id",
	);
	const bySlug = await kit.getTranslations("listings", "casa-en-slug");
	eq(bySlug.translations, variants.translations, "translations resolves a slug to the same group");

	let unknownCollection = null;
	try {
		await kit.getEmDashCollection("fx", { locale: "en" });
	} catch (error) {
		unknownCollection = error;
	}
	ok(unknownCollection instanceof Error && /content-v2 entries: 400/.test(unknownCollection.message) && /unknown collection: fx/.test(unknownCollection.message), "fixture has no separate fx collection and returns published 400");
	let countError = null;
	try {
		await fixture.handle(new Request("https://engine.internal/wh-content-v2", { method: "POST", body: JSON.stringify({ fn: "count", args: { collection: "listings" } }) }));
	} catch (error) {
		countError = error;
	}
	ok(countError === null, "direct count request answered without throwing");
	const countResponse = await fixture.handle(new Request("https://engine.internal/wh-content-v2", { method: "POST", body: JSON.stringify({ fn: "count", args: { collection: "listings" } }) }));
	eq(countResponse.status, 400, "published engine rejects unsupported count with 400");
	assertions += 1;
}

// 2. Bundle read: pagination >8 pages, slug vs ULID, translationGroup pairing, datasets.
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;
	const en = await data.bundle("en");
	eq(en.listings.length, 807, "EN bundle contains all 807 listings across 9 cursor pages");
	ok(en.listings.every((item) => !ULID_RE.test(item.slug)), "no listing slug is a row ULID");
	ok(en.listings.every((item) => item.slug !== item.sourceId || !ULID_RE.test(item.sourceId)), "sourceId/slug separation remains");
	ok(en.listings.some((item) => item.slug === "casa-en-slug"), "EN bundle has envelope slug casa-en-slug");
	ok(en.listings.some((item) => item.slug === "bulk-en-804"), "EN bundle includes the final cursor page row");
	eq(new Set(en.listings.map((item) => item.slug)).size, 807, "EN bundle has no duplicate slugs");
	ok(en.listings.find((item) => item.slug === "casa-en-slug").translated === true, "EN row is marked as own-locale row");

	eq([...en.datasets.keys()].sort(), ["fx", "poi-tulum"], "datasets are keyed by envelope slug, not row ULID");
	const fx = model.fxOf(en.datasets.get("fx"));
	ok(fx && fx.rates.MXN === 19.8474 && fx.base === "USD", "fx dataset resolves through envelope slug fx");
	eq(en.datasets.get("fx").asOf, "2026-12-14T11:15:06Z", "fx dataset keeps its as_of date");
	ok(data.poiOf(en, "tulum")?.points?.length === 1, "poi dataset resolves through envelope slug poi-tulum");

	const listCalls = fixture.requests.filter((request) => request.fn === "entries" && request.args.collection === "listings" && request.args.locale === "en");
	eq(listCalls.length, 9, "reader walks 9 cursor pages for 807 EN listings");
	ok(listCalls.slice(1).every((request) => typeof request.args.cursor === "string" && request.args.cursor.length > 0), "pages after the first send nextCursor as cursor");
	ok(!fixture.requests.some((request) => request.args?.collection === "fx"), "reader never requests a separate fx collection");
	ok(!fixture.requests.some((request) => request.fn === "count"), "reader never calls unsupported count");

	const es = await data.bundle("es");
	eq(es.listings.length, 808, "ES bundle merges EN fallback + ES-only rows (807 EN groups + solo-es)");
	eq(es.translatedListings, 302, "ES own-locale rows count 302 (casa-es, solo-es, 300 bulk-es)");
	const casaEs = es.listings.find((item) => item.slug === "casa-es-slug");
	ok(casaEs && casaEs.title === "Casa ES" && casaEs.summary === "Prosa en español" && casaEs.translated === true, "translationGroup pairing selects the ES row with its locale slug");
	ok(!es.listings.some((item) => item.slug === "casa-en-slug"), "paired EN slug is not duplicated in the ES bundle when an ES variant exists");
	const soloEn = es.listings.find((item) => item.slug === "solo-en");
	ok(soloEn && soloEn.title === "Solo EN" && soloEn.translated === false, "EN-only row falls back in ES with translated=false");
	const soloEs = es.listings.find((item) => item.slug === "solo-es");
	ok(soloEs && soloEs.title === "Solo ES" && soloEs.translated === true, "ES-only row is kept in the ES bundle");
	const bulkEs = es.listings.find((item) => item.slug === "bulk-es-000");
	ok(bulkEs && bulkEs.title === "Bulk ES 000" && bulkEs.translated === true, "ES variant with different slug pairs by translationGroup");
	ok(!es.listings.some((item) => item.slug === "bulk-en-000"), "EN variant is replaced by its paired ES variant");
	const bulkEnFallback = es.listings.find((item) => item.slug === "bulk-en-700");
	ok(bulkEnFallback && bulkEnFallback.translated === false, "untranslated bulk row falls back to EN");
	ok(es.listings.every((item) => !ULID_RE.test(item.slug)), "ES bundle slugs are slugs, never ULIDs");

	eq(data.placeOf(en, "tulum")?.slug, "tulum", "EN place resolves by townSlug");
	const placeEs = data.placeOf(es, "tulum");
	ok(placeEs && placeEs.slug === "tulum-es" && placeEs.title === "Tulum ES" && placeEs.translated === true, "place translation pairs by translationGroup and uses ES slug");
	const signalEs = es.signals.find((item) => item.headline === "Signal ES");
	ok(signalEs && signalEs.translated === true, "signal translation uses ES row");
}

// 3. Single listing: locale-only entry, translations-based published fallback, no invented locale.
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;
	const own = await data.listing("casa-es-slug", "es");
	ok(own && own.listing.slug === "casa-es-slug" && own.listing.title === "Casa ES" && own.listing.translated === true, "own-locale listing resolves and is translated");
	eq(own.fallbackLocale, null, "own-locale listing has null fallbackLocale");
	eq(own.translationGroup, "grp-casa", "listing returns translationGroup");
	eq(own.translations.map((item) => [item.locale, item.slug]), [["en", "casa-en-slug"], ["es", "casa-es-slug"]], "listing returns published translations");

	const crossSlug = await data.listing("casa-en-slug", "es");
	ok(crossSlug && crossSlug.listing.slug === "casa-en-slug" && crossSlug.listing.title === "Casa EN" && crossSlug.listing.translated === false, "missing ES slug falls back through translations to the EN variant, marked untranslated");
	eq(crossSlug.fallbackLocale, "en", "fallbackLocale names the published EN variant");

	const fallback = await data.listing("solo-en", "es");
	ok(fallback && fallback.listing.slug === "solo-en" && fallback.listing.translated === false, "EN-only listing resolves on ES detail through translations");
	eq(fallback.fallbackLocale, "en", "EN-only ES fallback names EN");
	eq(fallback.translations.map((item) => item.locale), ["en"], "EN-only listing translations list only its published variant");

	eq(await data.listing("solo-es", "en"), null, "ES-only listing does not invent an EN fallback");
	eq(await data.listing("casa-es-slug", "en"), null, "slug lookup stays locale-only when requesting EN");
	eq(await data.listing("missing", "es"), null, "missing listing returns null");
}

// 4. Broken pagination fails loudly instead of silently truncating.
{
	const fixture = createPublishedV2Fixture();
	const baseHandle = fixture.handle;
	const broken = async (request) => {
		const copy = request.clone();
		const response = await baseHandle(request);
		const call = await copy.json();
		if (call.fn === "entries" && call.args?.collection === "listings" && call.args?.locale === "en") {
			const body = await response.json();
			if (body.hasMore) {
				return new Response(JSON.stringify({ ...body, nextCursor: null }), { status: 200, headers: { "content-type": "application/json" } });
			}
			return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
		}
		return response;
	};
	globalThis[ENGINE] = broken;
	await assert.rejects(() => data.bundle("en"), /hasMore=true without nextCursor/);
	assertions += 1;
}

// 5. Projection-only helpers stay explicit and emit published envelopes.
{
	const raw = { id: "raw-id-ulid", slug: "casa-slug", locale: "es", data: { title: "Casa", source_id: "src" } };
	const envelope = projection.toPublishedEnvelope("listings", raw, "es");
	eq(envelope.id, "raw-id-ulid", "projection conversion keeps the row id separate");
	eq(envelope.slug, "casa-slug", "projection conversion keeps the envelope slug");
	eq(envelope.locale, "es", "projection conversion keeps locale");
	ok(typeof envelope.translationGroup === "string" && envelope.translationGroup.startsWith("projection:listings:"), "missing projection translation_group is isolated to a projection-only group");
	ok(!("slug" in envelope.data), "projection conversion does not move slug into data");
	const datasets = projection.projectionDatasets({ fxRows: [{ id: "fx-row", locale: "en", data: { title: "fx", as_of: "2026-12-14T11:15:06Z", data: { base: "USD", rates: { MXN: 19.8474 } } } }] }, "en");
	eq(datasets.length, 1, "projection publishes fx as one dataset row");
	eq(datasets[0].slug, "fx", "projection fx row uses the datasets envelope slug");
	eq(datasets[0].id, "fx-row", "projection fx row keeps its upstream id");
}

console.log(`test-atlas-content-v2-reader: ${assertions} assertions passed`);
