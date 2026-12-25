#!/usr/bin/env node
/**
 * Cover resolver test for Atlas explore surfaces.
 *
 * Proves the one shared cover resolver used by homeSubjects, browse rail, latest rail and
 * compare resolves the ingested media shape (cover with meta.storageKey and no src, as the
 * platform stores on staging) and keeps legacy shapes (cover.src, legacy storageKey) working,
 * with the same semantics as the detail page. A listing with no addressable photo keeps the
 * honest no-photo states: no card in Latest homes and the hatched tile in Browse.
 *
 *   node scripts/test-atlas-cover-resolver.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const front = new URL("../front/", import.meta.url).pathname;
const require = createRequire(join(front, "package.json"));
const { build } = require("esbuild");
const work = mkdtempSync(join(tmpdir(), "atlas-cover-resolver-"));
const entry = join(work, "entry.ts");
const exportFrom = (file, names) => `export { ${names.join(", ")} } from ${JSON.stringify(join(front, file))};\n`;
writeFileSync(
	entry,
	exportFrom("src/designs/atlas/lib/model.ts", ["normalizeListing", "usableImage", "isPanorama", "mediaFocalPosition"]) +
		exportFrom("src/designs/atlas/lib/listing-detail.ts", ["detailPhotos", "listingCoverPhoto"]) +
		exportFrom("src/designs/atlas/lib/explore-page.ts", ["buildExploreView"]) +
		exportFrom("src/designs/atlas/lib/explore-rail.ts", ["railRowHtml"]),
);
const out = join(work, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { normalizeListing, detailPhotos, listingCoverPhoto, buildExploreView, railRowHtml, isPanorama, mediaFocalPosition } = await import(pathToFileURL(out).href);

const ORIGIN = "https://costa-atlas.test";
const MEDIA_PREFIX = "/_emdash/api/media/file/";
let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};

const baseRow = (slug, overrides = {}) => ({
	title: slug,
	town: "Tulum",
	town_slug: "tulum",
	neighbourhood: "Aldea Zama",
	lat: 20.2114,
	lng: -87.4298,
	location_precision: "place",
	price_from: 300000,
	price_to: 300000,
	currency: "USD",
	price_sheet_date: "2026-12-15",
	freshness: "fresh",
	freshness_as_of: "2026-12-15T00:00:00Z",
	updated_from_source_at: "2026-12-20T00:00:00Z",
	size_m2_min: 100,
	size_m2_max: 100,
	bedrooms_min: 2,
	bedrooms_max: 2,
	property_types: ["Condo"],
	delivery_status: "ready",
	delivery_date: "2026",
	...overrides,
});

// Ingested shape: contract row with cover = media value carrying meta.storageKey and no src.
const ingestedCover = {
	id: "01INGESTEDCOVER0000000000",
	provider: "local",
	filename: "photo-ingested.webp",
	mimeType: "image/webp",
	width: 1600,
	height: 900,
	alt: "Ingested cover",
	caption: "Ingested cover caption",
	meta: { storageKey: "01INGESTEDCOVERKEY.webp", caption: "Ingested cover caption" },
};
const rows = [
	baseRow("ingested-cover", {
		source: "srv-content-platform",
		source_id: "ingested-cover",
		updated_from_source_at: "2026-12-20T00:00:00Z",
		cover: ingestedCover,
		gallery: [{ image: ingestedCover, caption: "Ingested cover caption" }],
	}),
	// Legacy shape: no contract marker; cover carries a direct src URL.
	baseRow("legacy-src", {
		source_id: "legacy-src",
		updated_from_source_at: "2026-12-19T00:00:00Z",
		cover: {
			id: "legacy-src-id",
			provider: "local",
			src: "https://static.example.test/property-images/legacy-src.webp",
			alt: "Legacy direct source",
			width: 1200,
			height: 800,
		},
		gallery: [],
	}),
	// Legacy shape from staging: cover carries only meta.storageKey (engine-hydrated local media).
	baseRow("legacy-key", {
		source_id: "legacy-key",
		updated_from_source_at: "2026-12-18T00:00:00Z",
		cover: {
			id: "legacy-key-id",
			provider: "local",
			alt: "Legacy stored cover",
			width: 1600,
			height: 900,
			meta: { storageKey: "01LEGACYCoverKey.webp" },
		},
		gallery: [],
	}),
	// Legacy with no cover but a gallery photo: same detail-page fallback (cover then gallery).
	baseRow("gallery-only", {
		source_id: "gallery-only",
		updated_from_source_at: "2026-12-17T00:00:00Z",
		cover: null,
		gallery: [{ image: { id: "gallery-id", provider: "local", alt: "Gallery photo", meta: { storageKey: "01GALLERYONLY.webp" } }, caption: "Gallery photo" }],
	}),
	// Legacy with no cover and no gallery: no photo published.
	baseRow("no-cover", {
		source_id: "no-cover",
		updated_from_source_at: "2026-12-16T00:00:00Z",
		cover: null,
		gallery: [],
	}),
	// Bare id only is not an address: never invent /file/<id>.
	baseRow("bare-id", {
		source_id: "bare-id",
		updated_from_source_at: "2026-12-15T00:00:00Z",
		cover: { id: "01BAREIDONLY000000000000", provider: "local", alt: "Bare id" },
		gallery: [],
	}),
	// Wide renders: Magnolia 1600x498 (3.2:1), focus ratio not a rejection signal.
	baseRow("magnolia", {
		source_id: "magnolia",
		updated_from_source_at: "2026-12-14T10:24:11Z",
		cover_meta: { width: 1600, height: 498, category: "render", is_real_estate: true, alt: { en: "Top-down render", es: "Render de arriba" }, caption: { en: "A top-down render", es: "Un render desde arriba" }, content_hash: "magnolia-hash" },
		cover: { id: "01MAGNOLIACOVER0000000000", provider: "local", filename: "magnolia.webp", width: 1600, height: 498, alt: "Top-down render", caption: "A top-down render", meta: { storageKey: "01MAGNOLIAKEY.webp" } },
		gallery: [],
	}),
	// Icht: normal 16:9 render whose EN caption says "panoramic windows"; no source panorama tag.
	baseRow("icht", {
		source_id: "icht",
		updated_from_source_at: "2026-12-13T14:01:44Z",
		cover_meta: { width: 1600, height: 900, category: "render", is_real_estate: true, alt: { en: "Meeting room", es: "Sala de reuniones" }, caption: { en: "A meeting room with panoramic windows", es: "Una sala con ventanales panorámicos" }, content_hash: "icht-hash" },
		cover: { id: "01ICHTCOVER00000000000000", provider: "local", filename: "icht.webp", width: 1600, height: 900, alt: "Meeting room", caption: "A meeting room with panoramic windows", meta: { storageKey: "01ICHTKEY.webp" } },
		gallery: [],
	}),
	// Sands Tulum: old contract row, 1156x534 (2.16:1), no cover_meta, local storageKey.
	baseRow("sands-tulum", {
		source_id: "sands-tulum",
		updated_from_source_at: "2026-12-12T17:15:18Z",
		cover: { id: "01SANDSTULUMCOVER000000000", provider: "local", filename: "sands.webp", width: 1156, height: 534, alt: "Night view of pool area", caption: "Night view of pool area", meta: { storageKey: "01SANDSKEY.webp" } },
		gallery: [],
	}),
	// Explicit source tag: vision category panorama rejects even with render dimensions.
	baseRow("tagged-panorama-category", {
		source_id: "tagged-panorama-category",
		updated_from_source_at: "2026-12-11T00:00:00Z",
		cover_meta: { width: 1600, height: 900, category: "panorama", is_real_estate: true },
		cover: { id: "01PANOTAGCAT00000000000000", provider: "local", width: 1600, height: 900, meta: { storageKey: "01PANOTAGCAT.webp" } },
		gallery: [],
	}),
	// Explicit source role: role panorama rejects even when vision category is render.
	baseRow("tagged-panorama-role", {
		source_id: "tagged-panorama-role",
		updated_from_source_at: "2026-12-11T00:00:00Z",
		cover_meta: { width: 1600, height: 900, category: "render", role: "panorama", is_real_estate: true },
		cover: { id: "01PANOTAGROLE0000000000000", provider: "local", width: 1600, height: 900, meta: { storageKey: "01PANOTAGROLE.webp" } },
		gallery: [],
	}),
	// Focal point passes through to card, rail, compare and detail rendering.
	baseRow("focal-cover", {
		source_id: "focal-cover",
		updated_from_source_at: "2026-12-11T00:00:00Z",
		cover: { id: "01FOCALCOVER0000000000000", provider: "local", width: 1600, height: 900, focalX: 0.2, focalY: 0.3, meta: { storageKey: "01FOCALKEY.webp" } },
		gallery: [],
	}),
];
const listings = rows.map((raw) => normalizeListing(raw, raw.source_id, true, "en"));
const bySlug = new Map(listings.map((listing) => [listing.slug, listing]));
const bundle = { locale: "en", listings, places: [], signals: [], datasets: new Map(), translatedListings: listings.length, readAt: Date.now() };
const view = buildExploreView({
	bundle,
	locale: "en",
	units: "usd",
	params: new URLSearchParams("city=tulum&sort=newest"),
	pathname: "/explore",
	origin: ORIGIN,
	pageSize: 48,
});
const payload = view.payload;
const railRow = (slug) => [...payload.rail.ranked, ...payload.rail.unranked].find((row) => row.slug === slug);
const containsMedia = (url, key) => typeof url === "string" && decodeURIComponent(url).includes(`${MEDIA_PREFIX}${key}`);

// ---- ingested: storageKey resolves through /_image in every cover surface
{
	const slug = "ingested-cover";
	const listing = bySlug.get(slug);
	const cover = listingCoverPhoto(listing, ORIGIN);
	const detail = detailPhotos(listing, ORIGIN);
	const home = payload.homes[slug];
	const rail = railRow(slug);
	const compare = payload.compareHomes[slug];
	const latest = payload.latestHomes.find((entry) => entry.slug === slug);
	check(Boolean(cover?.src) && containsMedia(cover.src, "01INGESTEDCOVERKEY.webp") && decodeURIComponent(cover.src).startsWith("/_image?href="), `${slug}: shared resolver builds /_image from meta.storageKey (no src present)`, cover?.src);
	check(cover.src === detail[0]?.src, `${slug}: resolver href equals the detail page lead photo`, `${cover?.src} vs ${detail[0]?.src}`);
	check(home.photo === cover.src && rail.photo === cover.src, `${slug}: homeSubjects and browse rail carry the resolved cover URL`, JSON.stringify({ home: home.photo, rail: rail?.photo }));
	check(compare.photo === cover.src, `${slug}: compare home carries the resolved cover URL`, compare.photo);
	check(latest?.photo === cover.src, `${slug}: latest rail carries the resolved cover URL`, latest?.photo);
	check(railRowHtml(rail, "en", null).includes(`<img src="${cover.src.replace(/&/g, "&amp;")}"`), `${slug}: browse rail renders a real thumbnail, not the hatched tile`);
}

// ---- legacy direct src keeps working unchanged
{
	const slug = "legacy-src";
	const url = "https://static.example.test/property-images/legacy-src.webp";
	const cover = listingCoverPhoto(bySlug.get(slug), ORIGIN);
	check(cover?.src === url, `${slug}: legacy cover.src is preserved verbatim`, cover?.src);
	check(payload.homes[slug].photo === url && railRow(slug)?.photo === url && payload.compareHomes[slug].photo === url, `${slug}: homeSubjects, rail and compare use the legacy URL`);
	check(payload.latestHomes.find((entry) => entry.slug === slug)?.photo === url, `${slug}: latest rail carries the legacy cover URL`);
}

// ---- legacy storageKey (the real staging shape for older rows)
{
	const slug = "legacy-key";
	const cover = listingCoverPhoto(bySlug.get(slug), ORIGIN);
	check(Boolean(cover?.src) && containsMedia(cover.src, "01LEGACYCoverKey.webp"), `${slug}: legacy storageKey resolves like the detail page`, cover?.src);
	check(payload.homes[slug].photo === cover.src && railRow(slug)?.photo === cover.src && payload.compareHomes[slug].photo === cover.src, `${slug}: every cover surface carries the resolved legacy URL`);
	check(payload.latestHomes.find((entry) => entry.slug === slug)?.photo === cover.src, `${slug}: latest rail carries the resolved legacy cover URL`);
}

// ---- gallery-only legacy row: no list-view cover; the full detail view still has its gallery
{
	const slug = "gallery-only";
	const full = bySlug.get(slug);
	const detail = detailPhotos(full, ORIGIN);
	check(listingCoverPhoto(full, ORIGIN) === null, `${slug}: list cover resolver uses cover only, never a gallery fallback`, JSON.stringify(full?.gallery));
	check(detail.length === 1 && containsMedia(detail[0]?.src, "01GALLERYONLY.webp"), `${slug}: full listing detail still resolves its gallery photo`, detail[0]?.src);
	check(payload.homes[slug].photo === null && railRow(slug)?.photo === null && payload.compareHomes[slug].photo === null, `${slug}: home, browse rail and compare show the empty box, no gallery fallback`);
	check(!payload.latestHomes.some((entry) => entry.slug === slug), `${slug}: no cover means no Latest homes card even with a gallery photo`);
}

// ---- honest no-photo states are preserved
for (const [slug, label] of [
	["no-cover", "missing cover and gallery"],
	["bare-id", "bare media id only"],
]) {
	const home = payload.homes[slug];
	const rail = railRow(slug);
	check(home.photo === null && rail?.photo === null, `${slug}: ${label} has no photo URL anywhere`, JSON.stringify({ home: home.photo, rail: rail?.photo }));
	const html = railRowHtml(rail, "en", null);
	check(html.includes("thumb--hatch") && !html.includes("<img "), `${slug}: browse rail renders the hatched tile, never an invented photo`);
	check(payload.compareHomes[slug].photo === null, `${slug}: compare reports no photo`);
	check(!payload.latestHomes.some((entry) => entry.slug === slug), `${slug}: no Latest homes card without an addressable cover`);
	check(!JSON.stringify(payload).includes("01BAREIDONLY000000000000"), `${slug}: a bare media id never becomes a URL`);
}

// ---- Magnolia, Icht and Sands Tulum covers are accepted (no ratio/caption rejection)
for (const [slug, key, width] of [
	["magnolia", "01MAGNOLIAKEY.webp", 1600],
	["icht", "01ICHTKEY.webp", 1600],
	["sands-tulum", "01SANDSKEY.webp", 1156],
]) {
	const listing = bySlug.get(slug);
	const cover = listingCoverPhoto(listing, ORIGIN);
	const detail = detailPhotos(listing, ORIGIN);
	check(Boolean(cover?.src) && containsMedia(cover.src, key), `${slug}: shared cover resolver returns the real cover`, cover?.src);
	check(cover?.position === null, `${slug}: no focal point means centre crop`, String(cover?.position));
	check(detail.length > 0 && containsMedia(detail[0]?.src, key), `${slug}: detail lead photo is the real cover`, detail[0]?.src);
	check(payload.homes[slug]?.photo === cover.src && railRow(slug)?.photo === cover.src && payload.compareHomes[slug].photo === cover.src, `${slug}: card, rail and compare render the real cover`);
	check(railRowHtml(railRow(slug), "en", null).includes(`<img src="${cover.src.replace(/&/g, "&amp;")}"`), `${slug}: browse rail renders the real thumbnail`);
}

// ---- source-tag panorama rejection and no shape/caption backstop
{
	check(isPanorama({ category: "panorama" }), "category panorama is tagged as panorama");
	check(isPanorama({ role: "panorama" }), "role panorama is tagged as panorama");
	check(!isPanorama({ width: 4000, height: 500 }), "a wide render without a source tag is not a panorama");
	check(!isPanorama({ alt: "panoramic windows", caption: "360 view", filename: "equirect.jpg" }), "captions, alt and filenames never tag a panorama");
	for (const slug of ["tagged-panorama-category", "tagged-panorama-role"]) {
		const listing = bySlug.get(slug);
		check(listingCoverPhoto(listing, ORIGIN) === null, `${slug}: tagged panorama is rejected as a cover`);
		check(detailPhotos(listing, ORIGIN).length === 0, `${slug}: tagged panorama is rejected from the detail gallery`);
		check(payload.homes[slug].photo === null && railRow(slug)?.photo === null && payload.compareHomes[slug].photo === null, `${slug}: no cover surface shows a tagged panorama`);
	}
}

// ---- focal point crop and centre fallback on card/rail/detail
{
	const listing = bySlug.get("focal-cover");
	const cover = listingCoverPhoto(listing, ORIGIN);
	check(cover?.position === "20% 30%", "focal point derives CSS object-position from media focalX/focalY", String(cover?.position));
	check(mediaFocalPosition({ focalX: 0.25, focalY: 0.75 }) === "25% 75%", "mediaFocalPosition maps normalised coordinates");
	check(mediaFocalPosition({ focalX: 2, focalY: 0.5 }) === null, "out-of-range focal coordinates fall back to centre");
	const rail = railRow("focal-cover");
	check(railRowHtml(rail, "en", null).includes('style="object-position:20% 30%;"'), "browse rail carries the focal crop style");
	check(detailPhotos(listing, ORIGIN)[0]?.position === "20% 30%", "detail photo carries the focal crop style");
	const detailHtml = (await import("./fixtures/atlas-content-v2-published.mjs")); void detailHtml;
}

rmSync(work, { recursive: true, force: true });
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
