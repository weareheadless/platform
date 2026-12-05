#!/usr/bin/env node
/**
 * Upload the current release to every hosted site (or the ids given).
 *
 *   node packages/sites/scripts/update-sites.mjs [siteId ...]
 *
 * The fleet mechanism: a template change reaches every site the same way. Sites are the
 * Workers named wh-site-*. Each upload keeps the site's own database and bucket.
 * Needs CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN) and CLOUDFLARE_ACCOUNT_ID.
 */
import { cloudflare } from "../src/cloudflare.ts";
import { findDatabase, siteNames, uploadSiteScript } from "../src/provision.ts";
import { openRelease, r2RestStore } from "../src/release.ts";

const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN };
const cf = cloudflare(account);
const release = await openRelease(r2RestStore(account));
let ids = process.argv.slice(2);
if (!ids.length) {
	const scripts = await cf.call("GET", "/workers/scripts");
	ids = scripts.map((s) => s.id).filter((id) => id.startsWith("wh-site-")).map((id) => id.slice("wh-site-".length));
}
console.log(`release ${release.manifest.version} → ${ids.length} sites`);
let failed = 0;
for (const siteId of ids) {
	const started = Date.now();
	try {
		const databaseId = await findDatabase(cf, siteNames(siteId).database);
		if (!databaseId) throw new Error("no database");
		await uploadSiteScript(cf, release, { siteId, databaseId });
		console.log(`  ${siteId}: updated in ${((Date.now() - started) / 1000).toFixed(1)} s`);
	} catch (error) {
		failed += 1;
		console.log(`  ${siteId}: FAILED ${error instanceof Error ? error.message : error}`);
	}
}
process.exit(failed ? 1 : 0);
