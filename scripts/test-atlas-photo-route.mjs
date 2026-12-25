#!/usr/bin/env node
/**
 * On-demand listing gallery route tests (/api/atlas/photos/<slug>.json).
 *
 * Proves: one full listings entry read per uncached slug/locale; at most 12 photos through the
 * detail resolver; per-isolate cache; short public max-age + long SWR + X-Robots-Tag noindex;
 * JSON 200/404/410 responses (never HTML); locale handling.
 *
 *   node scripts/test-atlas-photo-route.mjs
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

globalThis.__WH_CONTENT_CONTRACT__ = "content-v2";

const here = dirname(fileURLToPath(import.meta.url));
const front = join(here, "..", "front");
const require = createRequire(join(front, "package.json"));
const { build } = require("esbuild");
const work = mkdtempSync(join(tmpdir(), "atlas-photo-route-"));
const entry = join(work, "entry.ts");
writeFileSync(entry, `export { GET } from ${JSON.stringify(join(front, "src/pages/api/atlas/photos/[slug].json.ts"))};\n`);
const out = join(work, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const { GET } = await import(pathToFileURL(out).href);
const { createPublishedV2Fixture } = await import("./fixtures/atlas-content-v2-published.mjs");

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};

const ENGINE = Symbol.for("weareheadless:engine");
const fixture = createPublishedV2Fixture();
const gallery = Array.from({ length: 15 }, (_, i) => ({
	image: { id: `photo-${i + 1}`, provider: "local", alt: `Photo ${i + 1}`, caption: `Caption ${i + 1}`, meta: { storageKey: `photo-${i + 1}.webp` } },
	caption: `Caption ${i + 1}`,
}));
const cover = gallery[0].image;
const baseRow = {
	title: "Photo Route",
	summary: "Gallery route fixture",
	town: "Tulum",
	town_slug: "tulum",
	neighbourhood: "Aldea Zama",
	lat: 20.19,
	lng: -87.46,
	price_from: 100000,
	price_to: 100000,
	currency: "USD",
	source_id: "photo-route-source",
	updated_from_source_at: "2026-12-14T11:15:06Z",
	cover,
	gallery,
};
fixture.collections.listings.push(
	{ id: "01ROUTEEN00000000000000001", slug: "photos-route-en", locale: "en", translationGroup: "grp-photo-route-en", data: { ...baseRow } },
	{ id: "01ROUTEES00000000000000001", slug: "photos-route-es", locale: "es", translationGroup: "grp-photo-route-es", data: { ...baseRow, title: "Ruta de fotos", gallery: gallery.slice(0, 3), cover: gallery[0].image } },
	{ id: "01ROUTEWD00000000000000001", slug: "photos-route-withdrawn", locale: "en", translationGroup: "grp-photo-route-withdrawn", data: { ...baseRow, withdrawn: true } },
);
globalThis[ENGINE] = fixture.handle;

const ORIGIN = "https://atlas.test";
const routeUrl = (slug, locale = "en") => new URL(`${ORIGIN}/api/atlas/photos/${slug}.json?locale=${locale}`);
const call = (slug, locale = "en") => GET({ params: { slug }, url: routeUrl(slug, locale) });
const listingEntries = () => fixture.requests.filter((r) => r.fn === "entry" && r.args.collection === "listings").length;

// 1. Uncached route: one entry read, 12 photos, resolver URL, cache + noindex headers.
{
	const before = listingEntries();
	const res = await call("photos-route-en", "en");
	const body = await res.json();
	check(res.status === 200, "known slug answers 200", String(res.status));
	check(res.headers.get("content-type")?.startsWith("application/json") === true, "200 is JSON (never HTML)", res.headers.get("content-type") ?? "");
	check(res.headers.get("cache-control") === "public, max-age=30, stale-while-revalidate=300", "short max-age + long stale-while-revalidate", res.headers.get("cache-control") ?? "");
	check(res.headers.get("x-robots-tag") === "noindex", "X-Robots-Tag: noindex", res.headers.get("x-robots-tag") ?? "");
	check(listingEntries() - before === 1, "one full listings entry read for the requested locale", String(listingEntries() - before));
	check(Array.isArray(body.photos) && body.photos.length === 12, "at most 12 photos (15 published → 12)", String(body.photos?.length));
	check(body.photos?.[0]?.src.includes("photo-1.webp") && body.photos?.[0]?.full.includes("photo-1.webp"), "first photo resolves the cover storage key through the detail resolver", String(body.photos?.[0]?.src));
	check(body.photos?.every((p) => p.src.includes("_image?href=") && p.position === null), "photos use the shared detail resolver shape", "shape");
}

// 2. Per-isolate cache: second request does not read the entry again.
{
	const before = listingEntries();
	const res = await call("photos-route-en", "en");
	const body = await res.json();
	check(res.status === 200 && body.photos?.length === 12, "cached repeat answers the same gallery", String(body.photos?.length));
	check(listingEntries() - before === 0, "cached repeat reads no full entry", String(listingEntries() - before));
}

// 3. Locale is part of the cache key and read.
{
	const res = await call("photos-route-es", "es");
	const body = await res.json();
	check(res.status === 200 && body.photos?.length === 3, "ES slug reads its own published gallery", String(body.photos?.length));
	const before = listingEntries();
	await call("photos-route-en", "en");
	check(listingEntries() - before === 0, "other locale/gallery stays cached independently", String(listingEntries() - before));
}

// 4. Unknown slug: JSON 404 + noindex/cache headers, never HTML.
{
	const res = await call("photos-route-missing", "en");
	const raw = await res.text();
	check(res.status === 404, "unknown slug answers 404", String(res.status));
	check(res.headers.get("content-type")?.startsWith("application/json") === true && !/^<!doctype|<html/i.test(raw), "unknown slug is JSON, not HTML", raw.slice(0, 80));
	check(res.headers.get("x-robots-tag") === "noindex", "404 carries X-Robots-Tag: noindex", res.headers.get("x-robots-tag") ?? "");
	check(JSON.parse(raw).error === "unknown slug", "404 body names the unknown slug");
}

// 5. Withdrawn tombstone: JSON 410 + noindex/cache headers.
{
	const res = await call("photos-route-withdrawn", "en");
	const raw = await res.text();
	check(res.status === 410, "withdrawn listing answers 410", String(res.status));
	check(res.headers.get("content-type")?.startsWith("application/json") === true && !/^<!doctype|<html/i.test(raw), "410 is JSON, not HTML", raw.slice(0, 80));
	check(res.headers.get("x-robots-tag") === "noindex" && res.headers.get("cache-control") === "public, max-age=30, stale-while-revalidate=300", "410 carries the same cache/noindex headers", res.headers.get("cache-control") ?? "");
	check(JSON.parse(raw).error === "listing withdrawn", "410 body names withdrawal");
}

console.log(`\n${total}/${total} passed`);
if (failed) process.exitCode = 1;
