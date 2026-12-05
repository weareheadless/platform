#!/usr/bin/env node
/**
 * Publish the current build of site/ as a template release.
 *
 *   node packages/sites/scripts/release.mjs [--no-promote]
 *
 * Stores the Worker modules, the static assets and the manifest in the releases bucket,
 * then makes the empty database: a throwaway site runs EmDash's migrations once on its
 * first request, its database is exported as empty.sql, and the throwaway site is deleted.
 * Every new site imports that file instead of migrating. Finally points current.json at
 * the release, unless --no-promote. Run `npm run build` in site/ first.
 *
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createBLAKE3 } from "hash-wasm";

import { cloudflare, CloudflareError } from "../src/cloudflare.ts";
import { createSite, deleteSite, exportSql } from "../src/provision.ts";
import { openRelease, r2RestStore, RELEASES_BUCKET } from "../src/release.ts";

const account = { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN };
if (!account.accountId || !account.apiToken) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");
const cf = cloudflare(account);
const dist = process.env.SITE_DIST ?? fileURLToPath(new URL("../../../site/dist/", import.meta.url));
const promote = !process.argv.includes("--no-promote");

const walk = (dir) => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]));
const TYPES = { ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain", ".xml": "application/xml", ".wasm": "application/wasm" };

// 1. Read the build.
const wrangler = JSON.parse(readFileSync(join(dist, "server/wrangler.json"), "utf8"));
const modules = Object.fromEntries(
	walk(join(dist, "server"))
		.filter((file) => file.endsWith(".mjs") || file.endsWith(".js"))
		.map((file) => [relative(join(dist, "server"), file), readFileSync(file, "utf8")]),
);
const blake3 = await createBLAKE3();
const assetFiles = walk(join(dist, "client")).filter((file) => !["_headers", "_redirects", ".assetsignore"].includes(relative(join(dist, "client"), file)));
const assets = Object.fromEntries(
	assetFiles.map((file) => {
		const bytes = readFileSync(file);
		const hash = blake3.init().update(bytes.toString("base64")).update(extname(file).slice(1)).digest("hex").slice(0, 32);
		return [`/${relative(join(dist, "client"), file)}`, { hash, size: bytes.length, contentType: TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", file }];
	}),
);
let headers = null;
try {
	headers = readFileSync(join(dist, "client/_headers"), "utf8");
} catch {}

const fingerprint = createHash("sha256");
for (const [name, source] of Object.entries(modules).sort()) fingerprint.update(name).update(source);
for (const [path, asset] of Object.entries(assets).sort()) fingerprint.update(path).update(asset.hash);
fingerprint.update(wrangler.compatibility_date).update(JSON.stringify(wrangler.compatibility_flags ?? []));
const version = fingerprint.digest("hex").slice(0, 12);
console.log(`release ${version}: ${Object.keys(modules).length} modules, ${Object.keys(assets).length} assets`);

// The designs a site can be built with, and the recipe the AI follows for each (the app reads
// them from the current release, so it offers exactly what the template has).
function readDesigns() {
	const dir = fileURLToPath(new URL("../../../site/src/designs/", import.meta.url));
	return Object.fromEntries(
		readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
			.filter((entry) => { try { statSync(join(dir, entry.name, "design.json")); return true; } catch { return false; } })
			.map((entry) => {
				const info = JSON.parse(readFileSync(join(dir, entry.name, "design.json"), "utf8"));
				let recipe = "";
				try { recipe = readFileSync(join(dir, entry.name, "recipe.md"), "utf8"); } catch {}
				return [entry.name, { name: info.name, tagline: info.tagline, bestFor: info.bestFor ?? [], ecommerce: Boolean(info.ecommerce), pages: info.pages ?? [], recipe }];
			}),
	);
}

// 2. Store it.
const put = (key, body, type) => cf.call("PUT", `/r2/buckets/${RELEASES_BUCKET}/objects/${key}`, body, { "content-type": type });
try {
	await cf.call("POST", "/r2/buckets", { name: RELEASES_BUCKET });
	console.log(`created bucket ${RELEASES_BUCKET}`);
} catch (error) {
	if (!(error instanceof CloudflareError && error.status === 409)) throw error;
}
const manifest = {
	version,
	createdAt: new Date().toISOString(),
	mainModule: wrangler.main,
	compatibilityDate: wrangler.compatibility_date,
	compatibilityFlags: wrangler.compatibility_flags ?? [],
	crons: wrangler.triggers?.crons ?? [],
	exports: wrangler.exports ?? {},
	headers,
	assets: Object.fromEntries(Object.entries(assets).map(([path, { file: _file, ...entry }]) => [path, entry])),
	hasEmptyDb: false,
	designs: readDesigns(),
};
let started = Date.now();
const store = r2RestStore(account);
const queue = Object.values(assets);
await Promise.all(
	Array.from({ length: 8 }, async () => {
		for (let asset = queue.shift(); asset; asset = queue.shift()) {
			if (await store.get(`assets/${asset.hash}`)) continue;
			await put(`assets/${asset.hash}`, readFileSync(asset.file), asset.contentType);
		}
	}),
);
await put(`releases/${version}/modules.json.gz`, gzipSync(JSON.stringify(modules)), "application/gzip");
await put(`releases/${version}/manifest.json`, JSON.stringify(manifest), "application/json");
console.log(`stored in ${Date.now() - started} ms`);

// 3. The empty database, from a throwaway site that migrates on its first request.
const snapshotId = `rel-${version}`;
started = Date.now();
try {
	const release = await openRelease(store, version);
	const site = await createSite(cf, release, {
		siteId: snapshotId,
		title: "",
		signingJwk: {},
		importEmptyDb: false,
		setUp: false,
		log: ({ step, ms }) => console.log(`  snapshot ${step}: ${ms} ms`),
	});
	const sql = await exportSql(cf, site.databaseId);
	if (!sql.includes("_emdash_migrations")) throw new Error("the exported database has no migrations table");
	if (/"is_locked"\) VALUES\('migration_lock',1\)/.test(sql)) throw new Error("the exported database holds a migration lock");
	await put(`releases/${version}/empty.sql`, sql, "application/sql");
	manifest.hasEmptyDb = true;
	await put(`releases/${version}/manifest.json`, JSON.stringify(manifest), "application/json");
	console.log(`empty database: ${sql.length} bytes in ${Date.now() - started} ms`);
} finally {
	await deleteSite(cf, snapshotId);
}

if (promote) {
	await put("current.json", JSON.stringify({ version }), "application/json");
	console.log(`current release is now ${version}`);
}
console.log(`RELEASE=${version}`);
