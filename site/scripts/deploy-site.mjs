#!/usr/bin/env node
/**
 * Upload the current build as one site's Worker.
 *
 *   node scripts/deploy-site.mjs <siteId> [--url https://...]
 *
 * One build (`npm run build`) serves every site. Per site there is only identity (the Worker
 * name and SITE_ID) and isolation (its own D1, R2 and session KV, created by Wrangler on the
 * first upload when they do not exist). Nothing else differs between sites.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;

const [siteId, ...rest] = process.argv.slice(2);
if (!siteId || !SITE_ID.test(siteId)) {
	console.error("usage: deploy-site.mjs <siteId>  (lowercase letters, digits and hyphens)");
	process.exit(2);
}
const urlFlag = rest.indexOf("--url");
const siteUrl = urlFlag >= 0 ? rest[urlFlag + 1] : undefined;

const serverDir = fileURLToPath(new URL("../dist/server/", import.meta.url));
const base = JSON.parse(readFileSync(`${serverDir}wrangler.json`, "utf8"));
const name = `wh-site-${siteId}`;

const config = {
	...base,
	name,
	workers_dev: true,
	preview_urls: false,
	vars: { ...(base.vars ?? {}), SITE_ID: siteId, ...(siteUrl ? { EMDASH_SITE_URL: siteUrl } : {}) },
	d1_databases: base.d1_databases.map((db) => ({ binding: db.binding, database_name: name, migrations_dir: db.migrations_dir })),
	r2_buckets: base.r2_buckets.map((bucket) => ({ binding: bucket.binding, bucket_name: `${name}-media` })),
	kv_namespaces: (base.kv_namespaces ?? []).map((kv) => ({ binding: kv.binding })),
	observability: { enabled: true },
};

const file = `${serverDir}site-${siteId}.json`;
writeFileSync(file, JSON.stringify(config, null, 2));
const started = Date.now();
execFileSync("npx", ["wrangler", "deploy", "--config", file], { stdio: "inherit" });
console.log(`deployed ${name} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
