#!/usr/bin/env node
/**
 * Publish the current build of site/ as an engine release.
 *
 *   node packages/sites/scripts/release.mjs [--no-promote] [--canary <siteId>] [--no-gate]
 *
 * 1. Stores the engine's Worker modules (under engine/, with compose/main.mjs as the main
 *    module), its static assets and the manifest in the releases bucket.
 * 2. Makes the empty database: a throwaway site runs EmDash's migrations once on its first
 *    request, its database is exported as empty.sql, and the throwaway site is deleted. Every
 *    new site imports that file instead of migrating, so the engine's own additions to the
 *    migrated schema (the media lookup index below) are appended to it.
 * 3. The gate: installs the release on the canary site (default split-b, disposable) with the
 *    front it already has, and compares its public pages before and after, byte for byte. An
 *    engine release must not change a single byte of an owner's public site; any difference
 *    stops here and nothing is promoted.
 * 4. Unless --no-promote, points current.json at the release.
 *
 * Build first: `npm run build` in site/; release-front.mjs must have stored a front.
 * Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and PLATFORM_SIGNING_KEY_FILE (the gate).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { createSite, deleteSite, exportSql, findDatabase, sitePlacement, siteFront, siteNames, siteUrl, syncSiteSchema, uploadSiteScript } from "../src/provision.ts";
import { openRelease } from "../src/release.ts";
import { account, bucket, readAssets, readModules, withoutFiles } from "./build-store.mjs";
import { withMediaIndex } from "../../../site/src/lib/media-index.ts";

/** The content contracts this engine serves (site/src/pages/wh-content-v1.ts, wh-content-v2.ts). */
const CONTRACTS = ["content-v1", "content-v2"];

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const at = args.indexOf(name);
	return at < 0 ? fallback : args[at + 1];
};
const promote = !args.includes("--no-promote");
const gate = !args.includes("--no-gate");
const canary = flag("--canary", "split-b");
const acct = account();
const store = bucket(acct);
const { cf } = store;
const dist = fileURLToPath(new URL("../../../site/dist/", import.meta.url));

// 1. Read the build and store it.
const wrangler = JSON.parse(readFileSync(join(dist, "server/wrangler.json"), "utf8"));
const modules = {
	...readModules(join(dist, "server"), "engine/"),
	"main.mjs": readFileSync(fileURLToPath(new URL("../../../compose/main.mjs", import.meta.url)), "utf8"),
	"staged.mjs": readFileSync(fileURLToPath(new URL("../../../compose/staged.mjs", import.meta.url)), "utf8"),
	"withdrawn-gate.mjs": readFileSync(fileURLToPath(new URL("../../../compose/withdrawn-gate.mjs", import.meta.url)), "utf8"),
};
const assets = await readAssets(join(dist, "client"));
let headers = null;
try {
	headers = readFileSync(join(dist, "client/_headers"), "utf8");
} catch {}
const fingerprint = createHash("sha256");
for (const [name, source] of Object.entries(modules).sort()) fingerprint.update(name).update(source);
for (const [path, asset] of Object.entries(assets).sort()) fingerprint.update(path).update(asset.hash);
fingerprint.update(wrangler.compatibility_date).update(JSON.stringify(wrangler.compatibility_flags ?? []));
const version = fingerprint.digest("hex").slice(0, 12);
console.log(`engine ${version}: ${Object.keys(modules).length} modules, ${Object.keys(assets).length} assets`);

const manifest = {
	version,
	createdAt: new Date().toISOString(),
	mainModule: "main.mjs",
	compatibilityDate: wrangler.compatibility_date,
	compatibilityFlags: wrangler.compatibility_flags ?? [],
	crons: wrangler.triggers?.crons ?? [],
	exports: wrangler.exports ?? {},
	durableObjects: wrangler.durable_objects?.bindings ?? [],
	headers,
	assets: withoutFiles(assets),
	hasEmptyDb: false,
	contracts: CONTRACTS,
};
let started = Date.now();
await store.ensure();
await store.putAssets(assets);
await store.put(`releases/${version}/modules.json.gz`, gzipSync(JSON.stringify(modules)), "application/gzip");
await store.put(`releases/${version}/manifest.json`, JSON.stringify(manifest), "application/json");
console.log(`stored in ${Date.now() - started} ms`);

const current = await store.current();
if (!current.front) throw new Error("current.json names no front: run release-front.mjs first");

// 2. The empty database, from a throwaway site that migrates on its first request.
const snapshotId = `rel-${version}`;
started = Date.now();
try {
	const release = await openRelease(store.store, version, current.front);
	const site = await createSite(cf, release, {
		siteId: snapshotId,
		title: "",
		signingJwk: {},
		importEmptyDb: false,
		setUp: false,
		log: ({ step, ms }) => console.log(`  snapshot ${step}: ${ms} ms`),
	});
	const exported = await exportSql(cf, site.databaseId);
	if (!exported.includes("_emdash_migrations")) throw new Error("the exported database has no migrations table");
	if (/"is_locked"\) VALUES\('migration_lock',1\)/.test(exported)) throw new Error("the exported database holds a migration lock");
	// Every new site imports this file, so it must already carry the engine's own additive
	// schema: the media lookup index, the same statement schema-sync runs on an existing site.
	const sql = withMediaIndex(exported);
	await store.put(`releases/${version}/empty.sql`, sql, "application/sql");
	manifest.hasEmptyDb = true;
	await store.put(`releases/${version}/manifest.json`, JSON.stringify(manifest), "application/json");
	console.log(`empty database: ${sql.length} bytes in ${Date.now() - started} ms`);
} finally {
	await deleteSite(cf, snapshotId);
}

// 3. The gate.
if (gate) {
	const placement = await sitePlacement(cf, canary);
	if (!placement) throw new Error(`canary ${canary} has no Worker`);
	const front = await siteFront(cf, canary, placement);
	if (!front) throw new Error(`canary ${canary} has no front: it must be a site on the split`);
	const url = siteUrl(canary, placement);
	const before = await publicPages(url);
	console.log(`gate: ${canary} (front ${front}), ${before.size} pages saved`);
	const databaseId = await findDatabase(cf, siteNames(canary).database);
	await uploadSiteScript(cf, await openRelease(store.store, version, front), { siteId: canary, databaseId, placement, url });
	await syncSiteSchema(canary, JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private, 90_000, url, version);
	await servedBy(url, version);
	const after = await publicPages(url, [...before.keys()]);
	const different = [...before.keys()].filter((path) => before.get(path) !== after.get(path));
	if (different.length) {
		console.log(`GATE FAILED: engine ${version} changed ${different.length} public pages on ${canary}: ${different.join(", ")}`);
		console.log(`not promoted. ${canary} now runs engine ${version}; put it back with update-sites.mjs --release <previous> ${canary}`);
		process.exit(1);
	}
	console.log(`gate passed: ${before.size} pages byte-identical`);
}

// 4. Promote.
if (promote) {
	await store.put("current.json", JSON.stringify({ ...current, version }), "application/json");
	console.log(`current engine is now ${version} (new sites get front ${current.front})`);
}
console.log(`RELEASE=${version}`);

/**
 * The public pages reachable from the home page (same origin, not the engine's), plus a 404,
 * byte for byte; and the engine routes those pages use (media files, the image endpoint), by
 * status and type: they are part of the content contract too.
 */
async function publicPages(url, paths) {
	const get = async (path) => {
		const response = await fetch(`${url}${path}`, { headers: { "cache-control": "no-store" }, redirect: "manual" });
		return `${response.status}\n${await response.text()}`;
	};
	const head = async (path) => {
		const response = await fetch(`${url}${path}`, { headers: { "cache-control": "no-store" } });
		await response.arrayBuffer();
		return `${response.status} ${response.headers.get("content-type")}`;
	};
	const pages = new Map();
	if (!paths) {
		// Two levels of links from the home page, at most 40 pages (a canary site is small).
		const linksOf = (page) => [...page.matchAll(/href="(\/[^"#?]*)"/g)].map((match) => match[1]).filter((path) => !/^\/(_|wh-)/.test(path) && !/\.[a-z0-9]+$/i.test(path));
		const queue = ["/"];
		for (let depth = 0; depth < 2; depth++) {
			const next = [];
			for (const path of queue) {
				if (pages.has(path) || pages.size >= 40) continue;
				const page = await get(path);
				pages.set(path, page);
				next.push(...linksOf(page));
			}
			queue.splice(0, queue.length, ...next);
		}
		for (const path of queue) if (!pages.has(path) && pages.size < 40) pages.set(path, await get(path));
		pages.set("/wh-gate-missing-page", await get("/wh-gate-missing-page"));
		paths = [...pages.keys()];
	} else {
		for (const path of paths) if (!path.startsWith("engine:")) pages.set(path, await get(path));
	}
	const engineRoutes = paths.filter((path) => path.startsWith("engine:")).map((path) => path.slice(7));
	if (!engineRoutes.length) {
		const found = new Set();
		for (const page of pages.values()) {
			for (const match of page.matchAll(/(?:src|srcset)="(\/(?:_image\?|_emdash\/api\/media\/file\/)[^" ,]+)/g)) found.add(match[1].replaceAll("&amp;", "&"));
		}
		engineRoutes.push(...[...found].slice(0, 12));
	}
	for (const route of engineRoutes) pages.set(`engine:${route}`, await head(route));
	return pages;
}

/** Wait until the new engine answers every time (right after an upload the previous one may). */
async function servedBy(url, engine) {
	const deadline = Date.now() + 180_000;
	let streak = 0;
	while (Date.now() < deadline) {
		const response = await fetch(`${url}/`, { headers: { "cache-control": "no-store" } });
		await response.arrayBuffer();
		streak = response.headers.get("x-wh-engine") === engine ? streak + 1 : 0;
		if (streak >= 5) return;
		await new Promise((resolve) => setTimeout(resolve, 3000));
	}
	throw new Error(`engine ${engine} is not answering on ${url} after 3 minutes`);
}
