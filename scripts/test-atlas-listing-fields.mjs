#!/usr/bin/env node
/**
 * E-1 list-view field projection tests.
 *
 *  - LISTING_LIST_FIELDS is checked against the front kit collections manifest
 *    (`front/src/kit/collection-fields.json`): every entry is a declared listings slug, all
 *    entries are unique, there are at most 200, and the heavy/detail-only fields are absent.
 *  - A static scan of the list-path modules fails if any of them reads a listing field that is
 *    outside LISTING_LIST_FIELDS (normalized property reads such as `listing.gallery`). It
 *    catches a new normalized-field read in list/explore/dashboard/town/map code; it cannot
 *    catch arbitrary dynamic key access, raw-row reads inside the shared normalizer/model, or
 *    client-only payload reads, which the row-shape and manifest checks cover separately.
 *  - `normalizeListing` accepts full and projected rows: absent heavy fields become empty/null,
 *    while scalar values stay intact.
 *  - A projected bundle has the same scalar listings as the full bundle and no heavy fields.
 *  - A detail read uses one full `entry` call, plus the projected list bundle.
 *
 *   node scripts/test-atlas-listing-fields.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const { LISTING_LIST_FIELDS } = await import("../front/src/designs/atlas/lib/listing-fields.ts");
const model = await import("../front/src/designs/atlas/lib/model.ts");
const data = await import("../front/src/designs/atlas/lib/data.ts");
const detail = await import("../front/src/designs/atlas/lib/listing-detail.ts");
const { createW6IngestionFixture } = await import("./fixtures/atlas-w6-ingestion.mjs");
const { createPublishedV2Fixture } = await import("./fixtures/atlas-content-v2-published.mjs");

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const front = join(repo, "front");
const atlas = join(front, "src/designs/atlas");
const manifestPath = join(front, "src/kit/collection-fields.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const declared = new Set(manifest.collections.listings);
// Declared on platform `feat/content-v2-fields` (commit 924ffbb0) and included in edc5ef78;
// they are in LISTING_LIST_FIELDS because staging rows carry visible list values for them.
// The checked-in kit manifest gains them with the pending kit sync; once every entry is in
// `collection-fields.json` this allowance is a no-op and strict declaration holds.
const PENDING_KIT_SYNC_FIELDS = ["confidence", "sales_progress", "price_position"];
const declaredOrPending = new Set([...declared, ...PENDING_KIT_SYNC_FIELDS]);

let failed = 0;
let total = 0;
const check = (ok, name, detailText = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detailText}`}`);
};

// ---------------------------------------------------------------------------
// 1. Manifest: declared slugs, unique, <= 200, no heavy fields
// ---------------------------------------------------------------------------
check(Array.isArray(LISTING_LIST_FIELDS) && LISTING_LIST_FIELDS.length > 0, "LISTING_LIST_FIELDS is a non-empty array", String(LISTING_LIST_FIELDS.length));
check(LISTING_LIST_FIELDS.length <= 200, "LISTING_LIST_FIELDS has at most 200 entries", String(LISTING_LIST_FIELDS.length));
check(new Set(LISTING_LIST_FIELDS).size === LISTING_LIST_FIELDS.length, "LISTING_LIST_FIELDS has unique entries");
const notDeclared = LISTING_LIST_FIELDS.filter((field) => !declaredOrPending.has(field));
check(notDeclared.length === 0, "every LISTING_LIST_FIELDS entry is declared on the listings collection (including pending kit-sync declarations)", notDeclared.join(", "));
const pendingKinds = PENDING_KIT_SYNC_FIELDS.filter((field) => LISTING_LIST_FIELDS.includes(field));
check(pendingKinds.length === PENDING_KIT_SYNC_FIELDS.length, "LISTING_LIST_FIELDS includes the fields declared by the pending platform kit sync", pendingKinds.join(", "));
for (const heavy of ["gallery", "construction", "construction_updates", "unit_inventory", "memo", "sold_pct", "withdrawn_at", "replacement_source_id"]) {
	check(!LISTING_LIST_FIELDS.includes(heavy), `LISTING_LIST_FIELDS excludes ${heavy}`);
}
const omittedDeclared = [...declared].filter((field) => !LISTING_LIST_FIELDS.includes(field)).sort();
check(
	omittedDeclared.join(",") === "construction,construction_updates,gallery,memo,replacement_source_id,sold_pct,unit_inventory,withdrawn_at",
	"the omitted declared fields are exactly the heavy/detail-only set",
	omittedDeclared.join(","),
);
check(data.listingListPageOptions("en").fields.join(",") === LISTING_LIST_FIELDS.join(","), "the listing collection call site sends LISTING_LIST_FIELDS");
check(data.listingListPageOptions("es", "cursor-1").fields.join(",") === LISTING_LIST_FIELDS.join(","), "the listing collection cursor call site sends LISTING_LIST_FIELDS");

// ---------------------------------------------------------------------------
// 2. Static scan: list-path modules must not read omitted fields
// ---------------------------------------------------------------------------
function walk(dir, out = []) {
	for (const entry of readdirSync(dir)) {
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			if (entry === "world" || entry === "world-shared") continue;
			walk(path, out);
		} else if (entry.endsWith(".ts") || entry.endsWith(".astro")) out.push(path);
	}
	return out;
}

const files = walk(atlas).filter((path) => {
	const rel = relative(atlas, path);
	if (rel === "lib/model.ts" || rel === "components/ListingView.astro" || rel === "lib/listing-fields.ts") return false;
	if (rel.startsWith("client/")) return false;
	return true;
});

function stripComments(source) {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
		.replace(/(^|[^:])\/\/.*$/gm, (match, prefix) => `${prefix}${" ".repeat(Math.max(0, match.length - prefix.length))}`);
}

const omittedAliases = {
	construction_updates: ["construction", "constructionUpdates"],
	construction: ["construction"],
	gallery: ["gallery"],
	unit_inventory: ["unitInventory"],
	memo: ["memo"],
	sold_pct: ["soldPct"],
	withdrawn_at: ["withdrawnAt"],
	replacement_source_id: ["replacementSourceId"],
};
const forbiddenProps = new Map();
for (const field of omittedDeclared) {
	const alias = omittedAliases[field] ?? [];
	const camel = field.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
	for (const prop of new Set([camel, ...alias])) forbiddenProps.set(prop, field);
}
const propPattern = [...forbiddenProps.keys()].sort((a, b) => b.length - a.length).join("|");
const propRe = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*\\.\\s*(${propPattern})\\b`, "g");
const COPY_RECEIVERS = new Set(["t", "copy", "s", "strings", "labels", "detailStrings", "payload", "str"]);

function scanSource(source, file = "<synthetic>") {
	const code = stripComments(source);
	const hits = [];
	for (const match of code.matchAll(propRe)) {
		const receiver = match[1];
		const prop = match[2];
		const before = code.slice(0, match.index);
		const chainBefore = (before.match(/(?:[\w$]+\.)*$/) ?? [""])[0];
		const chain = `${chainBefore}${receiver}.`;
		// Copy labels live on `t.listing.*`, `s.*`, `payload.detailStrings.*`; those are not
		// listing rows.
		if (/^(?:t|copy|labels|strings)\.listing\.$/.test(chain)) continue;
		if (COPY_RECEIVERS.has(receiver)) continue;
		const line = code.slice(0, match.index).split("\n").length;
		hits.push({ file, line, receiver, prop, field: forbiddenProps.get(prop) });
	}
	return hits;
}

const scanHits = files.flatMap((path) => scanSource(readFileSync(path, "utf8"), relative(repo, path)));
check(scanHits.length === 0, "no list-path module reads a listing field outside LISTING_LIST_FIELDS", JSON.stringify(scanHits.slice(0, 6)));
const syntheticHits = scanSource("const x = listing.gallery;\nconst y = row.unitInventory;\nconst z = t.listing.gallery;\n", "negative-check.ts");
check(
	syntheticHits.length === 2 && syntheticHits.every((hit) => hit.field === "gallery" || hit.field === "unit_inventory"),
	"negative check: the scan catches a forbidden listing read (and ignores copy labels)",
	JSON.stringify(syntheticHits),
);

// ---------------------------------------------------------------------------
// 3. normalizeListing accepts full and projected rows
// ---------------------------------------------------------------------------
const w6 = createW6IngestionFixture();
const jadeRaw = w6.collections.listings.find((row) => row.locale === "en" && row.data.source_id === "jade");
assert.ok(jadeRaw, "fixture jade row");
const NOW = Date.parse("2026-12-21T12:00:00Z");
const fullListing = model.normalizeListing(jadeRaw.data, jadeRaw.slug, true, "en", NOW);
const projectedData = Object.fromEntries(
	Object.entries(jadeRaw.data).filter(([key]) => LISTING_LIST_FIELDS.includes(key)),
);
const projectedListing = model.normalizeListing(projectedData, jadeRaw.slug, true, "en", NOW);
check(fullListing.gallery.length > 0 && fullListing.construction.length > 0 && fullListing.unitInventory?.length === 2, "full row normalizes heavy fields");
check(Array.isArray(projectedListing.gallery) && projectedListing.gallery.length === 0, "projected row: absent gallery becomes empty");
check(Array.isArray(projectedListing.construction) && projectedListing.construction.length === 0, "projected row: absent construction_updates becomes empty");
check(projectedListing.unitInventory === null, "projected row: absent unit_inventory becomes null");
check(
	fullListing.confidence?.level === "high" && fullListing.salesProgress?.sold === 21 && fullListing.pricePosition?.types?.["1_bed"]?.value === 2400,
	"full row normalizes confidence, sales progress and price position",
);
for (const prop of ["priceFrom", "priceTo", "currency", "unitTypes", "pricePerSqm", "bathrooms", "totalUnits", "lastActivityAt", "freshness", "confidence", "salesProgress", "pricePosition"]) {
	assert.deepEqual(projectedListing[prop], fullListing[prop], `projected scalar ${prop}`);
}
check(
	projectedListing.confidence !== null && projectedListing.salesProgress !== null && projectedListing.pricePosition !== null,
	"projected row keeps non-null confidence, sales progress and price position",
);
check(
	JSON.stringify(projectedListing.types) === JSON.stringify(fullListing.types) &&
		JSON.stringify(projectedListing.priceHistory) === JSON.stringify(fullListing.priceHistory) &&
		JSON.stringify(projectedListing.amenities) === JSON.stringify(fullListing.amenities),
	"projected row preserves types, price history and amenities",
);
check(projectedListing.cover?.meta?.storageKey === fullListing.cover?.meta?.storageKey, "projected row preserves the cover image");
check(model.listingPhotos(projectedListing).length === 1 && model.listingPhotos(fullListing).length > 1, "list photo resolver sees cover only on projected rows; detail full row keeps gallery");
check(
	detail.listingCoverPhoto(projectedListing, "https://atlas.test")?.src === detail.listingCoverPhoto(fullListing, "https://atlas.test")?.src,
	"single cover resolver returns the cover for list and full rows",
);

// A gallery-only listing (legacy full row) gets no list cover; its detail gallery remains.
const galleryOnlyRaw = {
	title: "Gallery only",
	town: "Tulum",
	town_slug: "tulum",
	price_from: 100,
	price_to: 100,
	currency: "USD",
	price_sheet_date: "2026-12-15",
	freshness: "fresh",
	cover: null,
	gallery: [{ image: { id: "gallery-id", provider: "local", alt: "Gallery photo", meta: { storageKey: "gallery-only.webp" } }, caption: "Gallery photo" }],
};
const galleryOnlyFull = model.normalizeListing(galleryOnlyRaw, "gallery-only", true, "en", NOW);
const galleryOnlyProjected = model.normalizeListing(Object.fromEntries(Object.entries(galleryOnlyRaw).filter(([key]) => LISTING_LIST_FIELDS.includes(key))), "gallery-only", true, "en", NOW);
check(detail.listingCoverPhoto(galleryOnlyFull, "https://atlas.test") === null && detail.listingCoverPhoto(galleryOnlyProjected, "https://atlas.test") === null, "a listing without a cover has no list cover, even if a full row has a gallery");
check(detail.detailPhotos(galleryOnlyFull, "https://atlas.test").length === 1, "the full detail view still shows the gallery photo");

// ---------------------------------------------------------------------------
// 4. Bundle full vs projected + detail call count
// ---------------------------------------------------------------------------
const ENGINE = Symbol.for("weareheadless:engine");
{
	const fixture = createPublishedV2Fixture();
	const first = fixture.collections.listings[0];
	first.data.gallery = [{ image: { id: "g1", provider: "local", meta: { storageKey: "g1.webp" } }, caption: "G1" }];
	first.data.construction_updates = [{ captured_at: "2026-12-15T00:00:00Z", captured_at_basis: "source_modified", storageKey: "c1.webp" }];
	first.data.unit_inventory = [{ unitType: "2BR", price: 100, currency: "USD" }];
	first.data.memo = { private: true };
	globalThis[ENGINE] = fixture.handle;
	const fullBundle = await data.bundle("en");
	const fullRow = fullBundle.listings.find((row) => row.slug === "casa-en-slug");
	check(Boolean(fullRow && fullRow.gallery.length === 1 && fullRow.construction.length === 1 && fullRow.unitInventory?.length === 1), "full bundle keeps heavy listing fields when the engine returns full rows");

	const projectedHandle = async (request) => {
		const text = await request.clone().text();
		let call = null;
		try {
			call = JSON.parse(text);
		} catch {}
		const response = await fixture.handle(request);
		if (call?.fn !== "entries" || call.args?.collection !== "listings") return response;
		const body = await response.json();
		for (const entry of body.entries ?? []) {
			const full = entry.data ?? {};
			const projected = {};
			for (const key of LISTING_LIST_FIELDS) if (Object.prototype.hasOwnProperty.call(full, key)) projected[key] = full[key];
			entry.data = projected;
		}
		return new Response(JSON.stringify(body), { status: response.status, headers: { "content-type": "application/json" } });
	};
	globalThis[ENGINE] = projectedHandle;
	const projectedBundle = await data.bundle("en");
	const projectedRow = projectedBundle.listings.find((row) => row.slug === "casa-en-slug");
	check(Boolean(projectedRow), "projected bundle contains the listing");
	check(!!projectedRow && projectedRow.gallery.length === 0 && projectedRow.construction.length === 0 && projectedRow.unitInventory === null, "projected bundle rows have no heavy fields");
	check(!!projectedRow && projectedRow.priceFrom === fullRow.priceFrom && projectedRow.currency === fullRow.currency && projectedRow.title === fullRow.title, "projected and full bundles carry the same scalar listing values");
	check(!!projectedRow && projectedRow.pricePerSqm?.values?.price_1_bed === fullRow.pricePerSqm?.values?.price_1_bed, "projected row keeps price_per_sqm scalar");
	check(!!projectedRow && projectedRow.unitTypes === fullRow.unitTypes, "projected row keeps unit_types scalar");
	check(!!projectedRow && projectedRow.priceFrom === fullRow.priceFrom && projectedRow.priceTo === fullRow.priceTo, "projected row keeps the project From range scalars");
}
{
	const fixture = createPublishedV2Fixture();
	globalThis[ENGINE] = fixture.handle;
	await data.listing("casa-en-slug", "en");
	const detailEntryCalls = fixture.requests.filter((request) => request.fn === "entry" && request.args.collection === "listings");
	check(detailEntryCalls.length === 1, "detail listing() reads exactly one full entry for the requested locale", String(detailEntryCalls.length));
	await data.bundle("en");
	const afterBundleEntryCalls = fixture.requests.filter((request) => request.fn === "entry" && request.args.collection === "listings");
	const listingEntryPages = fixture.requests.filter((request) => request.fn === "entries" && request.args.collection === "listings");
	check(afterBundleEntryCalls.length === 1, "detail render adds no extra full entry calls when the bundle runs", String(afterBundleEntryCalls.length));
	check(listingEntryPages.length > 0 && listingEntryPages.every((request) => request.args.limit === 100), "bundle listing reads are paged collection calls, not single full entries");
}

{
	const fixture = createPublishedV2Fixture();
	const listingsCalls = [];
	const rejectingHandle = async (request) => {
		const call = await request.clone().json();
		if (call.fn === "entries" && call.args?.collection === "listings") {
			listingsCalls.push(call);
			return new Response(JSON.stringify({ success: false, error: { code: "INVALID_INPUT", message: "fields must be a non-empty array of unique declared field slugs (maximum 200)" } }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}
		return fixture.handle(request);
	};
	globalThis[ENGINE] = rejectingHandle;
	await assert.rejects(() => data.bundle("en"), /400/);
	check(listingsCalls.length === 1, "a 400 from the engine surfaces and is not retried with an unprojected request", String(listingsCalls.length));
}

if (existsSync(manifestPath)) {
	const pendingLocally = PENDING_KIT_SYNC_FIELDS.filter((field) => !declared.has(field));
	console.log(`\nManifest: ${relative(repo, manifestPath)} (${declared.size} listings slugs${pendingLocally.length ? `; pending kit sync declares ${pendingLocally.join(", ")}` : ""})`);
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
