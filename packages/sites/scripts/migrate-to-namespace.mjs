#!/usr/bin/env node
/**
 * Move sites from account Workers (wh-site-<id>.weareheadless.workers.dev) into the
 * Workers for Platforms namespace, where the dispatch Worker serves them at their platform
 * address (https://<id>.<SITES_DOMAIN>).
 *
 *   node packages/sites/scripts/migrate-to-namespace.mjs [--release <engine>] [siteId ...]
 *
 * Per site: its database, bucket and front are read; the account Worker is deleted first
 * (Durable Object namespaces are named after the script, so the two cannot exist side by side;
 * the site is offline ~20 s, on the workers.dev address being retired); the same database,
 * bucket and front go into the namespace with the given engine (default the current one), and
 * the platform address must answer with that engine and front. If that fails, the account
 * Worker is put back. Then the app's record of the site (platform D1 `sites.url`) points at the
 * new address. Content, media and sessions live
 * in the site's D1 and R2, so nothing moves but the code. Idempotent: a site already in the
 * namespace is uploaded again.
 * Needs SITES_DOMAIN set in src/provision.ts and the dispatch Worker deployed with it.
 */
import { readFileSync } from "node:fs";

import { CloudflareError, cloudflare } from "../src/cloudflare.ts";
import { findDatabase, listSites, SITES_DOMAIN, scriptPath, siteFront, siteNames, syncSiteSchema, uploadSiteScript } from "../src/provision.ts";
import { currentVersions, openRelease, r2RestStore } from "../src/release.ts";

if (!SITES_DOMAIN) throw new Error("SITES_DOMAIN is not set in src/provision.ts");
const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN };
const cf = cloudflare(account);
const args = process.argv.slice(2);
const flag = (name) => {
	const at = args.indexOf(name);
	if (at < 0) return undefined;
	const [, value] = args.splice(at, 2);
	return value;
};
// Release objects are read once for all sites (each site needs the same assets; the API is
// rate limited at 1200 calls per 5 minutes).
const rest = r2RestStore(account);
const objects = new Map();
const store = { ...rest, get: (key) => (objects.has(key) ? objects.get(key) : (objects.set(key, rest.get(key)), objects.get(key))) };
const engine = flag("--release") ?? (await currentVersions(store)).version;
const signingJwk = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
const all = await listSites(cf);
const onAccount = new Set((await cf.call("GET", "/workers/scripts")).map((s) => s.id));
const sites = (args.length ? all.filter((site) => args.includes(site.siteId)) : all).filter((site) => onAccount.has(siteNames(site.siteId).script) || site.placement === "namespace");
const releases = new Map();
/** The app's database (apps/web/wrangler.jsonc): its sites.url is what the workspace frames and calls. */
const APP_DB = "56b0ffe4-7d75-45ce-b6f3-a0398e52a473";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function serves(url, front) {
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const response = await fetch(`${url}/`, { headers: { "cache-control": "no-store" } }).catch(() => null);
		if (response && response.headers.get("x-wh-engine") === engine && response.headers.get("x-wh-front") === (front ?? "")) return response.status;
		await sleep(1500);
	}
	throw new Error(`${url} does not serve engine ${engine} / front ${front}`);
}

console.log(`engine ${engine} → ${sites.length} sites into the namespace (${SITES_DOMAIN})`);
let failed = 0;
for (const { siteId } of sites) {
	const started = Date.now();
	const names = siteNames(siteId);
	try {
		const databaseId = await findDatabase(cf, names.database);
		if (!databaseId) throw new Error("no database");
		const from = onAccount.has(names.script) ? "account" : "namespace";
		const front = await siteFront(cf, siteId, from);
		if (!front) throw new Error("no front (a site from before the split)");
		if (!releases.has(front)) releases.set(front, openRelease(store, engine, front));
		const release = await releases.get(front);
		if (from === "account") {
			await cf.call("DELETE", `${scriptPath(names.script, "account")}?force=true`).catch((error) => {
				if (!(error instanceof CloudflareError && error.status === 404)) throw error;
			});
		}
		let status;
		try {
			await uploadSiteScript(cf, release, { siteId, databaseId, placement: "namespace", url: names.url });
			status = await serves(names.url, front);
		} catch (error) {
			if (from === "account") {
				await uploadSiteScript(cf, release, { siteId, databaseId, placement: "account", url: names.legacyUrl }).catch((back) => console.log(`  ${siteId}: ROLLBACK FAILED ${back.message}`));
				onAccount.add(names.script);
			}
			throw error;
		}
		await syncSiteSchema(siteId, signingJwk, 90_000, names.url, release.manifest.version);
		await cf.call("POST", `/d1/database/${APP_DB}/query`, { sql: "UPDATE sites SET url = ?1 WHERE id = ?2", params: [names.url, siteId] });
		console.log(`  ${siteId}: ${names.url} (home ${status}, front ${front}) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
		await sleep(4000); // stay under the API's 1200 calls / 5 minutes
	} catch (error) {
		failed += 1;
		console.log(`  ${siteId}: FAILED ${error instanceof Error ? error.message : error}`);
	}
}
process.exit(failed ? 1 : 0);
