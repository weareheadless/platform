#!/usr/bin/env node
/**
 * Thin-listing rule tests: a listing with no usable cover, no price or no coordinates is
 * noindex on its page and excluded from the sitemap (front-routes require + front fallback).
 *
 *   node scripts/test-atlas-thin-listings.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const { isThinListing, isPanorama } = await import("../front/src/designs/atlas/lib/model.ts");

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};
const base = {
	cover: { id: "m", src: "https://example.test/a.jpg", alt: "photo" },
	priceFrom: 100000,
	lat: 20.2,
	lng: -87.4,
	gallery: [],
};
check(isThinListing(base) === false, "cover + price + coordinates is not thin");
check(isThinListing({ ...base, cover: null }) === true, "no cover is thin");
check(isThinListing({ ...base, cover: { id: "m" } }) === true, "unaddressable cover is thin");
check(isThinListing({ ...base, cover: { ...base.cover, category: "panorama" } }) === true, "panorama-tagged cover is thin");
check(isThinListing({ ...base, cover: { ...base.cover, role: "equirectangular" } }) === true, "equirectangular role cover is thin");
check(isThinListing({ ...base, priceFrom: null }) === true, "no price is thin");
check(isThinListing({ ...base, lat: null }) === true, "no latitude is thin");
check(isThinListing({ ...base, lng: null }) === true, "no longitude is thin");
check(isPanorama({ id: "m", category: "360panorama" }) === true, "explicit panorama tag still rejected");
check(isPanorama({ id: "m", role: "image" }) === false, "non-panorama tag accepted");

const view = readFileSync(join(root, "front/src/designs/atlas/components/ListingView.astro"), "utf8");
check(view.includes('const robots = isThinListing(item) ? "noindex" : undefined;'), "ListingView emits page-level noindex for thin listings");
check(view.includes("\trobots={robots}"), "ListingView passes the thin robots value to Base");
check(!view.includes('robots="noindex, nofollow"'), "thin robots is noindex, not nofollow");
const sitemap = readFileSync(join(root, "front/src/utils/sitemap.ts"), "utf8");
check(sitemap.includes("normalized.withdrawn || normalized.held || isThinListing(normalized)"), "front sitemap excludes withdrawn, held and thin listings");
const routes = JSON.parse(readFileSync(join(root, "front/front-routes.json"), "utf8"));
const require = routes.collections?.listings?.require || [];
check(["cover", "price_from", "lat", "lng"].every((field) => require.includes(field)), "front-routes require matches the thin-listing rule", JSON.stringify(require));
check(!routes.routes.some((route) => route.path === "/map" || route.path === "/es/map"), "front-routes does not submit /map or /es/map to sitemaps");

console.log(`\n${total}/${total} passed`);
if (failed) process.exitCode = 1;
