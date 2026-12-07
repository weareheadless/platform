#!/usr/bin/env node
/**
 * Make a site indexable, or not.
 *
 *   node packages/sites/scripts/set-indexable.mjs <siteId ...> [--off]
 *
 * A site starts in staging (`noindex, nofollow`) and its first build clears that; this is the
 * same site-settings call, for ops. --off puts a site back in staging (a site not ready to be
 * found). Needs PLATFORM_SIGNING_KEY_FILE.
 */
import { readFileSync } from "node:fs";

import { siteApi, siteNames } from "../src/provision.ts";

const args = process.argv.slice(2);
const off = args.includes("--off");
const ids = args.filter((arg) => !arg.startsWith("-"));
if (!ids.length) {
	console.error("usage: set-indexable.mjs <siteId ...> [--off]");
	process.exit(1);
}
const signingJwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
let failed = 0;
for (const siteId of ids) {
	try {
		const settings = await siteApi(siteId, signingJwk, "/_emdash/api/settings", {
			method: "POST",
			body: JSON.stringify({ staging: off }),
		});
		console.log(`${siteId}: ${settings.staging ? "noindex (staging)" : "indexable"} — ${siteNames(siteId).url}`);
	} catch (error) {
		failed += 1;
		console.error(`${siteId}: FAILED ${error instanceof Error ? error.message : error}`);
	}
}
process.exit(failed ? 1 : 0);
