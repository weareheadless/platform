#!/usr/bin/env node
/**
 * Upload the current release to every hosted site (or the ids given).
 *
 *   node packages/sites/scripts/update-sites.mjs [siteId ...]
 *
 * The fleet mechanism: a template change reaches every site the same way. Sites are the
 * Workers named wh-site-*. Each upload keeps the site's own database and bucket.
 * After each upload, the site adds what the new template declares and it lacks (new
 * content types, fields, section types and their starting entries), keeping everything
 * that exists. Needs CLOUDFLARE_API_TOKEN (or CLOUDFLARE_SITES_TOKEN), CLOUDFLARE_ACCOUNT_ID
 * and PLATFORM_SIGNING_KEY_FILE.
 */
import { cloudflare } from "../src/cloudflare.ts";
import { readFileSync } from "node:fs";

import { findDatabase, siteNames, syncSiteSchema, uploadSiteScript } from "../src/provision.ts";
import { openRelease, r2RestStore } from "../src/release.ts";

const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN };
const cf = cloudflare(account);
const release = await openRelease(r2RestStore(account));
const signingJwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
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
		const sync = await syncSiteSchema(siteId, signingJwk);
		const added = [
			...sync.createdCollections.map((slug) => `collection ${slug}`),
			sync.schema.fields.created && `${sync.schema.fields.created} fields in new collections`,
			...(sync.addedFields ?? []).map((field) => `field ${field}`),
			sync.schema.blockTypes.created && `${sync.schema.blockTypes.created} section types`,
			...sync.widened,
		].filter(Boolean);
		console.log(`  ${siteId}: updated in ${((Date.now() - started) / 1000).toFixed(1)} s; added: ${added.join("; ") || "nothing"}`);
	} catch (error) {
		failed += 1;
		console.log(`  ${siteId}: FAILED ${error instanceof Error ? error.message : error}`);
	}
}
process.exit(failed ? 1 : 0);
