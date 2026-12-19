// Cross-check: the engine's own parser (site/src/lib/front-routes.ts) accepts the emitted manifest.
import { readFileSync } from "node:fs";
import { parseFrontRoutes, declaredCollection, declaredPattern } from "./platform-clone/site/src/lib/front-routes.ts";

const emitted = JSON.parse(readFileSync(process.argv[2], "utf8"));
const parsed = parseFrontRoutes(emitted);
if (!parsed) throw new Error("engine refused the emitted manifest");
console.log("parsed version", parsed.version, "routes", parsed.routes.length, "collections", Object.keys(parsed.collections ?? {}).join(","));
for (const name of ["listings", "places"]) {
	const patterns = declaredCollection(parsed, name);
	console.log(name, "declared", JSON.stringify(patterns), "en->", declaredPattern(patterns, "en", "en"), "es->", declaredPattern(patterns, "es", "en"));
}
// A prefixed or slug-less pattern must be refused, proving the check is not a no-op.
for (const bad of [{ listings: { en: "/es/listings/{slug}" } }, { listings: { en: "/listings" } }, { listings: { en: "listings/{slug}" } }]) {
	console.log("bad refused:", JSON.stringify(bad), parseFrontRoutes({ version: 1, routes: [{ path: "/" }], collections: bad }) === null);
}
