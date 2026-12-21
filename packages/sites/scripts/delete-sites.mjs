#!/usr/bin/env node
/**
 * Delete sites completely: the Worker (namespace or account), its database and bucket, the
 * app's rows for it (sites, chat_messages, site_publishes, site_snapshots, site_domains_bought)
 * and its snapshot files. For disposable test sites only; never a customer's.
 *
 *   node packages/sites/scripts/delete-sites.mjs <siteId ...> [--force]
 *   node packages/sites/scripts/delete-sites.mjs --customer <customerId> [--force]
 *   node packages/sites/scripts/delete-sites.mjs --orphans     # databases/buckets with no Worker
 *
 * A site id is refused unless it matches a disposable prefix or its account is a test account
 * (customer_id starts with clerk-test-); --force overrides. --customer deletes every site of
 * that account, and is itself refused unless the customer id is a test account or --force.
 */
import { cloudflare } from "../src/cloudflare.ts";
import { deleteSite, listSites, siteNames } from "../src/provision.ts";

const DISPOSABLE = /^(clerk-test-|wh-test-|proof-|split-a$|wfp-probe$|rel-)/;
/** A test account: any site it owns is disposable, whatever the site is named. */
const TEST_CUSTOMER = /^clerk-test-/;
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

/** The account a site belongs to, from the app DB; null when the site has no row. */
async function customerOf(siteId) {
	const [rows] = await query("SELECT customer_id FROM sites WHERE id = ?1", [siteId]);
	return rows?.results?.[0]?.customer_id ?? null;
}

/** Whether a site may be deleted: its id's prefix, or its account being a test account. */
async function disposable(siteId) {
	if (DISPOSABLE.test(siteId)) return true;
	const customerId = await customerOf(siteId).catch(() => null);
	return Boolean(customerId && TEST_CUSTOMER.test(customerId));
}

/** Delete one site: its Worker, database, bucket, snapshot files and app rows. */
async function removeSite(siteId) {
	await deleteSite(cf, siteId);
	const [rows] = await query("SELECT object_key FROM site_snapshots WHERE site_id = ?1", [siteId]);
	for (const { object_key: key } of rows?.results ?? []) {
		await cf.call("DELETE", `/r2/buckets/${SNAPSHOTS}/objects/${key.split("/").map(encodeURIComponent).join("/")}`).catch(() => {});
	}
	// The site's ingestion evidence/provenance is retained for 90 days after deletion and then
	// purged (docs/INGESTION-API.md §9); record the deletion time before the row goes.
	const [owners] = await query("SELECT customer_id FROM sites WHERE id = ?1", [siteId]);
	const customerId = owners?.results?.[0]?.customer_id;
	if (customerId) {
		await query("INSERT OR REPLACE INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?1, ?2, ?3)", [siteId, customerId, new Date().toISOString()]);
	}
	for (const table of ["chat_messages", "site_publishes", "site_snapshots", "site_domains_bought"]) await query(`DELETE FROM ${table} WHERE site_id = ?1`, [siteId]);
	await query("DELETE FROM sites WHERE id = ?1", [siteId]);
}

// Parse the arguments: site ids are positional; --customer takes the next value.
const siteIds = [];
const customers = [];
for (let i = 0; i < args.length; i += 1) {
	const arg = args[i];
	if (arg === "--force" || arg === "--orphans") continue;
	if (arg === "--customer") {
		const value = args[++i];
		if (!value || value.startsWith("--")) {
			console.log("--customer needs a customer id");
			process.exitCode = 1;
			continue;
		}
		customers.push(value);
		continue;
	}
	if (arg.startsWith("--")) {
		console.log(`${arg}: unknown option`);
		process.exitCode = 1;
		continue;
	}
	siteIds.push(arg);
}

// --customer: every site of that account, queried by customer_id. A site's id is its own now,
// never derived from the customer, so the customer is resolved to its sites first.
for (const customerId of customers) {
	if (KEEP.has(customerId) || (!TEST_CUSTOMER.test(customerId) && !force)) {
		console.log(`${customerId}: refused (not a test customer; --force to override)`);
		continue;
	}
	const [rows] = await query("SELECT id FROM sites WHERE customer_id = ?1", [customerId]);
	const ids = (rows?.results ?? []).map((row) => row.id);
	if (!ids.length) {
		console.log(`${customerId}: no sites`);
		continue;
	}
	for (const siteId of ids) {
		await removeSite(siteId);
		console.log(`${siteId}: deleted (customer ${customerId})`);
	}
}

for (const siteId of siteIds) {
	if (KEEP.has(siteId) || (!(await disposable(siteId)) && !force)) {
		console.log(`${siteId}: refused (not a disposable site; --force to override)`);
		continue;
	}
	await removeSite(siteId);
	console.log(`${siteId}: deleted`);
}
