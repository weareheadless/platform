#!/usr/bin/env node
/**
 * Delete sites completely: the Worker (namespace or account), its database and bucket, the
 * app's rows for it (sites, chat_messages, site_publishes, site_snapshots) and its snapshot
 * files. For disposable test sites only; never a customer's (refused for anything not matching
 * the disposable prefixes unless --force).
 *
 *   node packages/sites/scripts/delete-sites.mjs <siteId ...> [--force]
 *   node packages/sites/scripts/delete-sites.mjs --orphans     # databases/buckets with no Worker
 */
import { cloudflare } from "../src/cloudflare.ts";
import { deleteSite, listSites, siteNames } from "../src/provision.ts";

const DISPOSABLE = /^(clerk-test-|wh-test-|proof-|split-a$|wfp-probe$|rel-)/;
const KEEP = new Set(["split-b"]); // the release gate's canary
const APP_DB = "56b0ffe4-7d75-45ce-b6f3-a0398e52a473";
const SNAPSHOTS = "wh-site-snapshots";
const cf = cloudflare({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN });
const args = process.argv.slice(2);
const force = args.includes("--force");
const query = (sql, params = []) => cf.call("POST", `/d1/database/${APP_DB}/query`, { sql, params });

if (args.includes("--orphans")) {
	const live = new Set((await listSites(cf)).map(({ siteId }) => siteNames(siteId).script));
	const dbs = await cf.call("GET", "/d1/database?per_page=100&name=wh-site-");
	for (const db of dbs.filter((d) => d.name.startsWith("wh-site-") && !live.has(d.name))) {
		await cf.call("DELETE", `/d1/database/${db.uuid}`);
		console.log(`orphan database ${db.name}: deleted`);
	}
	const { buckets } = await cf.call("GET", "/r2/buckets?name_contains=wh-site-&per_page=200");
	for (const bucket of buckets.filter((b) => /^wh-site-.+-media$/.test(b.name) && !live.has(b.name.slice(0, -"-media".length)))) {
		await deleteSite(cf, bucket.name.slice("wh-site-".length, -"-media".length));
		console.log(`orphan bucket ${bucket.name}: deleted`);
	}
	process.exit(0);
}

for (const siteId of args.filter((a) => !a.startsWith("--"))) {
	if (KEEP.has(siteId) || (!DISPOSABLE.test(siteId) && !force)) {
		console.log(`${siteId}: refused (not a disposable site; --force to override)`);
		continue;
	}
	await deleteSite(cf, siteId);
	const [rows] = await query("SELECT object_key FROM site_snapshots WHERE site_id = ?1", [siteId]);
	for (const { object_key: key } of rows?.results ?? []) {
		await cf.call("DELETE", `/r2/buckets/${SNAPSHOTS}/objects/${key.split("/").map(encodeURIComponent).join("/")}`).catch(() => {});
	}
	for (const table of ["chat_messages", "site_publishes", "site_snapshots"]) await query(`DELETE FROM ${table} WHERE site_id = ?1`, [siteId]);
	await query("DELETE FROM sites WHERE id = ?1", [siteId]);
	console.log(`${siteId}: deleted`);
}
