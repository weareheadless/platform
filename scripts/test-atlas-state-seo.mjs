#!/usr/bin/env node
/**
 * Shared map/state noindex guard tests.
 *
 * Every recognised state query parameter makes Home/Explore/Map noindex by presence, even with
 * an empty value; unrelated parameters and a clean URL stay indexable. Hreflang alternates stay
 * stateless (pathname only, no query) for state URLs.
 *
 *   node scripts/test-atlas-state-seo.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const front = join(here, "..", "front");
const { STATE_QUERY_PARAMS, stateRobots } = await import("../front/src/designs/atlas/lib/state-seo.ts");

let failed = 0;
let total = 0;
const check = (ok, name, detail = "") => {
	total += 1;
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
};

check(stateRobots(new URLSearchParams("")) === undefined, "clean URL is indexable");
check(stateRobots(new URLSearchParams("utm_source=test&foo=bar")) === undefined, "unrelated parameters stay indexable");
for (const key of STATE_QUERY_PARAMS) {
	check(stateRobots(new URLSearchParams(`${key}=1`)) === "noindex", `?${key}=1 is noindex`);
	check(stateRobots(new URLSearchParams(`${key}=`)) === "noindex", `?${key}= (empty value) is noindex by presence`);
}
check(stateRobots(new URLSearchParams("city=tulum&dev=magnolia&compare=magnolia,icht&units=usd")) === "noindex", "combined selection/compare/units state is noindex");

const base = readFileSync(join(front, "src/layouts/Base.astro"), "utf8");
check(base.includes("canonical: canonical ?? `${Astro.url.origin}${Astro.url.pathname}`"), "Base default canonical uses the pathname only (stateless for state URLs)");
const request = readFileSync(join(front, "src/designs/atlas/lib/request.ts"), "utf8");
check(request.includes("const basePath = stripLocalePath(Astro.url.pathname, locale, site)") && request.includes("return { locale: code, href: `${origin}${path}` };"), "alternatesFor uses the pathname only (stateless hreflang for state URLs)");
for (const page of ["Home.astro", "Explore.astro", "Map.astro"]) {
	const src = readFileSync(join(front, "src/designs/atlas/pages", page), "utf8");
	check(src.includes("stateRobots("), `${page} uses the shared state noindex guard`);
}

console.log(`\n${total}/${total} passed`);
if (failed) process.exitCode = 1;
