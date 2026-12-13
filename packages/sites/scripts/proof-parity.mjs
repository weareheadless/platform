#!/usr/bin/env node
/**
 * One disposable, hosted site and the evidence a review needs to be compared with it.
 *
 *   node packages/sites/scripts/proof-parity.mjs --site proof-parity-<date> [--out <dir>] [--keep] [--title "<title>"]
 *
 * What this does, in order, printing the plan first:
 *   1. Creates a real hosted site through the same path as create-site.mjs (its own Worker,
 *      D1 database, R2 bucket and platform domain), printing each creation step's time.
 *   2. Seeds fixed content through the site's own authenticated API (a platform-signed site
 *      token, the same credential the dashboard's `siteApi` sends): a home page with a hero,
 *      a nested page (`about/team`), two products, a published post and a draft post, a theme,
 *      a primary menu of three items and a footer menu of one, settings and one uploaded image.
 *   3. Captures the review snapshot exactly as `apps/web/src/lib/review-content.ts` builds it:
 *      published content only, settings + menus + entries, entries by id, collections and menus
 *      by name, menu order preserved, no timestamps or request ids. The assembly and the
 *      canonical encoding are replicated here because `review-content.ts` imports
 *      `@opennextjs/cloudflare` through `snapshots.ts` and cannot load under plain Node; the
 *      functions below are copied from it and `snapshots.ts`, and the digest is over the same
 *      `canonicalJson` bytes.
 *   4. Counts every HTTP read the capture costs (by category), and measures its wall time.
 *   5. Saves the live site's own HTML and status for the comparison URLs into <out>/live/.
 *   6. Prints one JSON summary line.
 *   7. Deletes the fixture (unless --keep) with delete-sites.mjs and verifies the Worker, D1
 *      database and R2 bucket are gone.
 *
 * Refuses any site whose id does not start with `proof-`; never reads or writes another site.
 *
 * Environment (printed by name only):
 *   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (creation), optionally CLOUDFLARE_SITES_TOKEN
 *   (deletion prefers it), PLATFORM_SIGNING_KEY_FILE (default /home/admin/.platform-site-signing-key.json).
 * Output defaults to $PARITY_OUT_ROOT/<site>, PARITY_OUT_ROOT being
 * /home/admin/.cache/opencode-tmp/parity.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), "../../..");

/* `provision.ts` uses TypeScript parameter properties, which Node's strip-only mode refuses.
   Re-exec once with the transform so this is still `node proof-parity.mjs` for the caller. */
if (!process.execArgv.includes("--experimental-transform-types")) {
	const child = spawnSync(process.execPath, ["--experimental-transform-types", SELF, ...process.argv.slice(2)], {
		stdio: "inherit",
		env: process.env,
	});
	process.exit(child.status ?? 1);
}

// ---- Arguments ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flags = { keep: false };
let siteId = null;
let outDir = null;
let title = null;
for (let index = 0; index < argv.length; index += 1) {
	const arg = argv[index];
	if (arg === "--help" || arg === "-h") {
		console.log("usage: node packages/sites/scripts/proof-parity.mjs --site proof-parity-<date> [--out <dir>] [--keep] [--title \"<title>\"]");
		process.exit(0);
	}
	if (arg === "--keep") {
		flags.keep = true;
		continue;
	}
	if (arg === "--site" || arg === "--out" || arg === "--title") {
		const value = argv[++index];
		if (!value || value.startsWith("--")) fail(`${arg} needs a value`);
		if (arg === "--site") siteId = value;
		if (arg === "--out") outDir = value;
		if (arg === "--title") title = value;
		continue;
	}
	fail(`unknown argument: ${arg}`);
}

/** Refuses anything that is not an obviously disposable fixture. */
const PROOF_SITE = /^proof-[a-z0-9][a-z0-9-]{1,40}$/;
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
if (!siteId) fail("--site is required (a name starting with proof-)");
if (!PROOF_SITE.test(siteId) || !SITE_ID.test(siteId)) fail(`refused: ${siteId} is not a proof- site (proof-<lowercase name>)`);
const PARITY_ROOT = process.env.PARITY_OUT_ROOT || "/home/admin/.cache/opencode-tmp/parity";
outDir = resolve(outDir ?? join(PARITY_ROOT, siteId));
title = title ?? "Parity proof site";

function fail(message) {
	console.error(`proof-parity: ${message}`);
	process.exit(1);
}

// ---- Environment, printed by name ---------------------------------------------------------

const account = {
	accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
	apiToken: process.env.CLOUDFLARE_API_TOKEN ?? process.env.CLOUDFLARE_SITES_TOKEN,
};
if (!account.accountId) fail("CLOUDFLARE_ACCOUNT_ID is not set");
if (!account.apiToken) fail("CLOUDFLARE_API_TOKEN is not set");
const signingKeyFile = process.env.PLATFORM_SIGNING_KEY_FILE || "/home/admin/.platform-site-signing-key.json";
if (!existsSync(signingKeyFile)) fail(`the platform signing key is not at ${signingKeyFile}`);
const signingJwk = JSON.parse(readFileSync(signingKeyFile, "utf8")).private;

const { cloudflare } = await import("../src/cloudflare.ts");
const { createSite, deleteSite, findDatabase, listSites, siteNames, sitePlacement, PLATFORM_IDENTITY } = await import("../src/provision.ts");
const { openRelease, r2RestStore } = await import("../src/release.ts");
const { siteToken } = await import("../src/token.ts");

const cf = cloudflare(account);
const names = siteNames(siteId);

console.log("plan");
console.log(`  create ${siteId}`);
console.log(`    Worker  ${names.script} (Workers for Platforms namespace, the site's domain)`);
console.log(`    D1      ${names.database}`);
console.log(`    R2      ${names.bucket}`);
console.log(`    URL     ${names.url}`);
console.log(`  seed    home hero + nested page about/team + 2 products + published post + draft post,`);
console.log(`          theme, primary menu (3) + footer menu (1), settings title/tagline/SEO, one image`);
console.log(`  capture review snapshot (published only) and live HTML`);
console.log(`  out     ${outDir}`);
console.log(`  delete  ${flags.keep ? "no (--keep)" : `yes, ${siteId} and its Worker, D1 and R2 when done`}`);
console.log(`  env     CLOUDFLARE_ACCOUNT_ID=set, CLOUDFLARE_API_TOKEN=set${process.env.CLOUDFLARE_SITES_TOKEN ? ", CLOUDFLARE_SITES_TOKEN=set" : ""}, PLATFORM_SIGNING_KEY_FILE=${signingKeyFile}`);

const existing = await listSites(cf);
if (existing.some((entry) => entry.siteId === siteId)) fail(`${siteId} already exists; pick a new proof- name (it will not be touched)`);

// ---- 1. Create ----------------------------------------------------------------------------

const release = await openRelease(r2RestStore(account), undefined, undefined);
const front = release.manifest.front ?? null;
console.log(`\nrelease: engine ${release.manifest.version}, front ${front ?? "(none)"}`);
const timings = [];
const started = Date.now();
let created;
try {
	created = await createSite(cf, release, {
		siteId,
		title,
		signingJwk,
		log: ({ step, ms }) => {
			timings.push({ step, ms });
			console.log(`  ${step}${ms ? `: ${ms} ms` : ""}`);
		},
	});
} catch (error) {
	// A failed creation may have left parts behind; say so and stop before seeding.
	fail(`create failed: ${error instanceof Error ? error.message : String(error)}; the site may be partial, delete it with packages/sites/scripts/delete-sites.mjs ${siteId}`);
}
const base = created.url;
const tokenFor = () => siteToken(signingJwk, siteId, PLATFORM_IDENTITY);
console.log(`created ${base} in ${((Date.now() - started) / 1000).toFixed(1)} s; MCP token ${created.mcpToken ? "minted" : "missing"}`);
console.log(`creation steps: ${timings.map(({ step, ms }) => `${step}=${ms}ms`).join(", ")}`);

// ---- 2. Seed through the site's own API ---------------------------------------------------

class ApiError extends Error {
	constructor(message, status) {
		super(message);
		this.status = status;
	}
}

async function api(path, init = {}) {
	const response = await fetch(`${base}${path}`, {
		...init,
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": await tokenFor(),
			...(init.headers ?? {}),
		},
		signal: AbortSignal.timeout(60_000),
	});
	const text = await response.text();
	if (!response.ok) throw new ApiError(`${init.method ?? "GET"} ${path} → ${response.status}: ${text.slice(0, 300)}`, response.status);
	const body = JSON.parse(text);
	return body.data ?? body;
}

const seeded = { pages: [], products: [], posts: [], menus: [], settings: null, image: null };
const entryOf = (answer) => answer.item ?? answer;

/** The setup already seeded pages home/pricing/contact, theme/site and code/site with fixed ids. */
async function entries(collection) {
	const list = await api(`/_emdash/api/content/${collection}?limit=100`);
	return list.items ?? [];
}

async function readEntry(collection, id) {
	return entryOf(await api(`/_emdash/api/content/${collection}/${encodeURIComponent(id)}`));
}

async function updateEntry(collection, item, data) {
	await api(`/_emdash/api/content/${collection}/${encodeURIComponent(item.id)}`, {
		method: "PUT",
		body: JSON.stringify({ data, _rev: item._rev }),
	});
	await api(`/_emdash/api/content/${collection}/${encodeURIComponent(item.id)}/publish`, { method: "POST", body: "{}" });
}

async function createEntry(collection, slug, data, { publish = true } = {}) {
	const item = entryOf(await api(`/_emdash/api/content/${collection}`, { method: "POST", body: JSON.stringify({ slug, data }) }));
	if (publish) await api(`/_emdash/api/content/${collection}/${encodeURIComponent(item.id)}/publish`, { method: "POST", body: "{}" });
	return item;
}

/** A 4×4 blue PNG, fixed, so the fixture's one image is deterministic in content. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mOQ9bsBRwzEcQABghQxms8s8AAAAABJRU5ErkJggg==", "base64");

async function uploadImage() {
	const form = new FormData();
	form.set("file", new Blob([PNG], { type: "image/png" }), "parity-hero.png");
	form.set("alt", "A solid blue square");
	form.set("caption", "Parity fixture image");
	form.set("width", "4");
	form.set("height", "4");
	const response = await fetch(`${base}/_emdash/api/media`, {
		method: "POST",
		headers: { "x-emdash-request": "1", "x-weareheadless-auth": await tokenFor() },
		body: form,
		signal: AbortSignal.timeout(60_000),
	});
	const text = await response.text();
	if (!response.ok) throw new ApiError(`POST /_emdash/api/media → ${response.status}: ${text.slice(0, 300)}`, response.status);
	const body = JSON.parse(text);
	const item = (body.data ?? body).item;
	if (!item?.url) throw new Error("the media upload returned no item/url");
	return item;
}

mkdirSync(outDir, { recursive: true });
let seedMs = 0;
let snapshotBytes = 0;
let digest = null;
let captureMs = 0;
let frontHeader = null;
let engineHeader = null;
const liveResults = [];
let failure = null;
const reads = { total: 0, collectionPages: 0, entryDetails: 0, menus: 0, settings: 0, schema: 0 };

try {
const seedStarted = Date.now();
const image = await uploadImage();
seeded.image = { id: image.id, url: image.url, width: image.width ?? 4, height: image.height ?? 4, alt: "A solid blue square" };
console.log(`\nseed`);
console.log(`  image   ${seeded.image.url} (${seeded.image.width}×${seeded.image.height}, id ${seeded.image.id})`);

const hero = {
	_type: "marketing_hero",
	_version: 1,
	_key: "hero",
	eyebrow: "Parity fixture",
	headline: "A page the composed Worker and the review can both draw",
	subheadline: "Fixed text and fixed slugs, so two runs describe the same pages.",
	primary_cta_label: "See the products",
	primary_cta_url: "/products",
	secondary_cta_label: "Read the blog",
	secondary_cta_url: "/blog",
	image: { id: seeded.image.id, src: seeded.image.url, width: seeded.image.width, height: seeded.image.height, alt: seeded.image.alt },
};

const home = { title: "Parity home", content: [hero] };
const textBlock = (key, text) => ({
	_type: "marketing_text",
	_version: 1,
	_key: key,
	headline: "A nested page",
	body: [{ _type: "block", _key: `b-${key}`, style: "normal", children: [{ _type: "span", _key: `s-${key}`, text }] }],
});

const pageList = await entries("pages");
const homeListItem = pageList.find((item) => item.slug === "home");
if (!homeListItem) throw new Error("the site has no seeded home page");
const homeItem = await readEntry("pages", homeListItem.id);
await updateEntry("pages", homeItem, home);
seeded.pages.push({ slug: "home", id: homeItem.id, status: "published (updated)" });

const teamItem = await createEntry("pages", "about/team", {
	title: "Our team",
	content: [textBlock("team", "The nested page lives at a multi-segment slug, about/team.")],
});
seeded.pages.push({ slug: "about/team", id: teamItem.id, status: "published" });
for (const item of pageList) {
	if (item.slug !== "home") seeded.pages.push({ slug: item.slug, id: item.id, status: `seeded (${item.status ?? "unknown"})` });
}

const productBody = (key) => [
	{ _type: "block", _key: key, style: "normal", children: [{ _type: "span", _key: `${key}-s`, text: "Fixed body text for the parity fixture." }] },
];
for (const [slug, name, summary, price] of [
	["parity-alpha", "Parity Alpha", "The first fixed product.", "From $10"],
	["parity-beta", "Parity Beta", "The second fixed product.", "From $20"],
]) {
	const item = await createEntry("products", slug, { title: name, summary, price, body: productBody(`${slug}-b`) });
	seeded.products.push({ slug, id: item.id, status: "published" });
}

const postBody = [
	{ _type: "block", _key: "post-b", style: "normal", children: [{ _type: "span", _key: "post-s", text: "The published post's fixed body." }] },
];
seeded.posts.push({ slug: "parity-published", id: (await createEntry("posts", "parity-published", { title: "Parity published post", excerpt: "A fixed published post.", body: postBody })).id, status: "published" });
seeded.posts.push({ slug: "parity-draft", id: (await createEntry("posts", "parity-draft", { title: "Parity draft post", excerpt: "This draft must never appear in the snapshot.", body: postBody }, { publish: false })).id, status: "draft" });

const themeList = await entries("theme");
const themeListItem = themeList.find((item) => item.slug === "site");
const themeItem = themeListItem ? await readEntry("theme", themeListItem.id) : null;
if (themeItem) {
	await updateEntry("theme", themeItem, {
		title: "Parity theme",
		wordmark: "Parity",
		design: "",
		brand_color: "#1d4ed8",
		brand_text_color: "#ffffff",
		accent_color: "#0ea5e9",
		font_pairing: "editorial",
		corners: "soft",
		flat_panels: false,
		motion: "calm",
	});
}
const codeList = await entries("code");
seeded.theme = { slug: "site", id: themeItem?.id ?? null };

// Menus: replace the seeded set with exactly one primary (3) and one footer (1).
const menus = await api("/_emdash/api/menus");
for (const menu of menus.items ?? menus) {
	await api(`/_emdash/api/menus/${encodeURIComponent(menu.name)}`, { method: "DELETE" });
}
async function createMenu(name, label, items) {
	await api("/_emdash/api/menus", { method: "POST", body: JSON.stringify({ name, label }) });
	for (const [index, item] of items.entries()) {
		await api(`/_emdash/api/menus/${encodeURIComponent(name)}/items`, {
			method: "POST",
			body: JSON.stringify({ ...item, sortOrder: index }),
		});
	}
	seeded.menus.push({ name, label, items: items.length });
}
await createMenu("primary", "Primary", [
	{ type: "custom", label: "Home", customUrl: "/" },
	{ type: "page", label: "Our team", referenceCollection: "pages", referenceId: teamItem.id },
	{ type: "custom", label: "Products", customUrl: "/products" },
]);
await createMenu("footer", "Footer", [{ type: "custom", label: "Blog", customUrl: "/blog" }]);

const settings = await api("/_emdash/api/settings", {
	method: "POST",
	body: JSON.stringify({
		title: "Parity proof site",
		tagline: "A disposable fixture for URL-by-URL parity.",
		seo: { titleSeparator: "—", robotsTxt: "User-agent: *\nAllow: /\n" },
	}),
});
seeded.settings = { title: settings.title, tagline: settings.tagline, seo: settings.seo ?? null };
seedMs = Date.now() - seedStarted;

console.log(`  pages   ${seeded.pages.map((page) => `${page.slug} (${page.status})`).join(", ")}`);
console.log(`  products ${seeded.products.map((product) => product.slug).join(", ")}`);
console.log(`  posts   ${seeded.posts.map((post) => `${post.slug} (${post.status})`).join(", ")}`);
console.log(`  theme   ${seeded.theme.slug}`);
console.log(`  menus   ${seeded.menus.map((menu) => `${menu.name} (${menu.items} items)`).join(", ")}`);
console.log(`  settings title="${seeded.settings.title}" tagline="${seeded.settings.tagline}" seo=${JSON.stringify(seeded.settings.seo)}`);
console.log(`seeded in ${seedMs} ms`);

// ---- 3. Capture the review snapshot ------------------------------------------------------
//
// Copied from apps/web/src/lib/review-content.ts (buildReviewContent, entriesOf, menuOf,
// linkOf, textOf, byCodePoint, canonicalJson) and apps/web/src/lib/snapshots.ts (readLive,
// liveOf, readMenus, patternsOf), because those modules load @opennextjs/cloudflare and cannot
// be imported under Node. Keep them in step with those files.

const REVIEW_COLLECTIONS = ["pages", "products", "posts", "faqs", "testimonials", "theme", "code"];

async function readApi(path, category) {
	reads.total += 1;
	reads[category] += 1;
	const response = await fetch(`${base}${path}`, {
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": await tokenFor(),
		},
		signal: AbortSignal.timeout(60_000),
	});
	const text = await response.text();
	if (!response.ok) throw new ApiError(`GET ${path} → ${response.status}: ${text.slice(0, 300)}`, response.status);
	const body = JSON.parse(text);
	return body.data ?? body;
}

async function mcpCall(name, args) {
	reads.total += 1;
	reads.menus += name === "settings_get" ? 0 : 1;
	if (name === "settings_get") reads.settings += 1;
	const response = await fetch(`${base}/_emdash/api/mcp`, {
		method: "POST",
		headers: { authorization: `Bearer ${created.mcpToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
		body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method: "tools/call", params: { name, arguments: args } }),
		signal: AbortSignal.timeout(60_000),
	});
	const raw = await response.text();
	const line = raw.split("\n").find((candidate) => candidate.startsWith("data:"));
	const message = JSON.parse(line ? line.slice(5) : raw);
	const text = (message.result?.content ?? []).map((part) => part.text ?? "").join("\n");
	if (message.error || message.result?.isError) throw new Error(`${name}: ${message.error?.message ?? text.slice(0, 200)}`);
	return JSON.parse(text);
}

async function listCollection(collection, cursor) {
	try {
		return await readApi(`/_emdash/api/content/${collection}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, "collectionPages");
	} catch (error) {
		if (error instanceof ApiError && error.status === 404) return { items: [], nextCursor: undefined };
		throw error;
	}
}

function liveOf(item) {
	if (item.status !== "published") return null;
	return item.liveData ?? (item.draftRevisionId ? null : (item.data ?? null));
}

async function readMenus() {
	const menuList = await mcpCall("menu_list", {});
	return Promise.all(
		menuList.map(async (menu) => {
			const full = await mcpCall("menu_get", { name: menu.name, ...(menu.locale ? { locale: menu.locale } : {}) });
			return { name: menu.name, label: menu.label, locale: menu.locale, items: full.items ?? [] };
		}),
	);
}

async function readLive() {
	const listed = await Promise.all(
		REVIEW_COLLECTIONS.map(async (collection) => {
			const ids = [];
			let cursor;
			do {
				const page = await listCollection(collection, cursor);
				ids.push(...page.items.map((item) => item.id));
				cursor = page.nextCursor;
			} while (cursor);
			return ids.map((id) => ({ collection, id }));
		}),
	);
	const [entryList, menuList, settings] = await Promise.all([
		Promise.all(
			listed.flat().map(async ({ collection, id }) => {
				const { item } = await readApi(`/_emdash/api/content/${collection}/${encodeURIComponent(id)}`, "entryDetails");
				const data = liveOf(item);
				if (item.status === "published" && !data) throw new Error(`Could not read the live version of ${collection}/${item.slug ?? item.id}`);
				return { collection, id: item.id, slug: item.slug ?? null, status: item.status, data };
			}),
		),
		readMenus(),
		mcpCall("settings_get", {}),
	]);
	return { version: 1, siteId, takenAt: new Date().toISOString(), entries: entryList, menus: menuList, settings };
}

const textOf = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

function entriesOf(live) {
	const byCollection = new Map();
	for (const entry of live.entries) {
		if (entry.status !== "published" || !entry.data) continue;
		const list = byCollection.get(entry.collection) ?? [];
		list.push({ id: entry.id, data: entry.data });
		byCollection.set(entry.collection, list);
	}
	const entries = {};
	for (const collection of [...byCollection.keys()].sort()) {
		entries[collection] = (byCollection.get(collection) ?? []).sort((a, b) => a.id.localeCompare(b.id));
	}
	return entries;
}

function linkOf(item, slugs, patterns) {
	if (item.type === "custom") return textOf(item.customUrl);
	const collection = textOf(item.referenceCollection);
	const id = textOf(item.referenceId);
	if (!collection || !id) return null;
	const slug = slugs.get(`${collection}:${id}`);
	const pattern = patterns.get(collection);
	if (!slug || !pattern) return null;
	const url = pattern.replaceAll("{slug}", encodeURIComponent(slug)).replaceAll("{id}", encodeURIComponent(id));
	return url.includes("{") ? null : url;
}

function menuOf(menu, slugs, patterns) {
	const children = new Map();
	for (const item of menu.items) {
		const parent = textOf(item.parentId);
		children.set(parent, [...(children.get(parent) ?? []), item]);
	}
	const build = (parent) =>
		(children.get(parent) ?? []).flatMap((item) => {
			const id = textOf(item.id);
			const url = linkOf(item, slugs, patterns);
			if (!id || !url) return [];
			const kids = build(id);
			return [
				{
					id,
					label: textOf(item.label) ?? "",
					url,
					...(textOf(item.target) ? { target: textOf(item.target) } : {}),
					...(textOf(item.titleAttr) ? { titleAttr: textOf(item.titleAttr) } : {}),
					...(textOf(item.cssClasses) ? { cssClasses: textOf(item.cssClasses) } : {}),
					...(kids.length ? { children: kids } : {}),
				},
			];
		});
	const items = build(null);
	const label = textOf(menu.label);
	return { name: menu.name, ...(label ? { label } : {}), items };
}

async function patternsOf() {
	const listed = await readApi("/_emdash/api/schema/collections", "schema");
	const patterns = new Map();
	for (const collection of listed.items ?? []) {
		if (collection.slug && collection.urlPattern) patterns.set(collection.slug, collection.urlPattern);
	}
	return patterns;
}

const byCodePoint = (a, b) => {
	const left = [...a];
	const right = [...b];
	for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
		const difference = left[index].codePointAt(0) - right[index].codePointAt(0);
		if (difference !== 0) return difference;
	}
	return left.length - right.length;
};

/** json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=False), as in review-content.ts. */
function canonicalJson(value) {
	if (value === null) return "null";
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new Error("Review content cannot carry a non-finite number.");
		return JSON.stringify(value);
	}
	if (typeof value === "boolean") return value ? "true" : "false";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (typeof value === "object") {
		const record = value;
		const keys = Object.keys(record)
			.filter((key) => record[key] !== undefined)
			.sort(byCodePoint);
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
	}
	throw new Error(`Review content cannot carry a ${typeof value}.`);
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const captureStarted = Date.now();
const live = await readLive();
const menusForBody = await readMenus();
const patterns = await patternsOf();

const entriesBody = entriesOf(live);
const slugs = new Map();
for (const entry of live.entries) {
	if (entry.status !== "published" || !entry.data) continue;
	const slug = entry.slug ?? textOf(entry.data.slug);
	if (slug) slugs.set(`${entry.collection}:${entry.id}`, slug);
}
const bodyMenus = {};
for (const menu of [...menusForBody].sort((a, b) => a.name.localeCompare(b.name) || (a.locale ?? "").localeCompare(b.locale ?? ""))) {
	bodyMenus[menu.name] = menuOf(menu, slugs, patterns);
}
const body = { settings: live.settings, menus: bodyMenus, entries: entriesBody };
const snapshotText = canonicalJson(body);
digest = sha256(snapshotText);
captureMs = Date.now() - captureStarted;

mkdirSync(join(outDir, "live"), { recursive: true });
writeFileSync(join(outDir, "snapshot.json"), snapshotText);
writeFileSync(join(outDir, "digest.txt"), `${digest}\n`);

const draftInBody = Object.values(entriesBody).flat().some((entry) => entry.data?.title === "Parity draft post");
if (draftInBody) throw new Error("the draft post leaked into the snapshot");
snapshotBytes = Buffer.byteLength(snapshotText);

console.log(`\ncapture`);
console.log(`  snapshot ${snapshotBytes} bytes, digest ${digest}, ${captureMs} ms, ${reads.total} reads`);
console.log(`  reads    collections ${reads.collectionPages}, entries ${reads.entryDetails}, menus ${reads.menus}, settings ${reads.settings}, schema ${reads.schema}`);
console.log(`  entries  ${Object.entries(entriesBody).map(([collection, list]) => `${collection}=${list.length}`).join(", ")}`);
console.log(`  menus    ${Object.keys(bodyMenus).join(", ")}`);
console.log(`  draft    Parity draft post excluded from the snapshot (status draft)`);

// ---- 5. The live site's own HTML ---------------------------------------------------------

const urls = [
	{ name: "home", path: "/" },
	{ name: "nested", path: "/about/team" },
	{ name: "list", path: "/products" },
	{ name: "detail", path: "/products/parity-alpha" },
	{ name: "posts", path: "/blog" },
	{ name: "post", path: "/blog/parity-published" },
	{ name: "nested-encoded", path: "/about%2Fteam" },
	{ name: "missing", path: "/parity-does-not-exist" },
];
for (const { name, path } of urls) {
	const response = await fetch(`${base}${path}`, { headers: { "cache-control": "no-store" }, redirect: "manual" });
	const html = await response.text();
	frontHeader ??= response.headers.get("x-wh-front");
	engineHeader ??= response.headers.get("x-wh-engine");
	writeFileSync(join(outDir, "live", `${name}.html`), html);
	writeFileSync(join(outDir, "live", `${name}.status`), `${response.status}\n`);
	liveResults.push({ name, path, status: response.status, bytes: Buffer.byteLength(html) });
	console.log(`  live ${name.padEnd(7)} ${path.padEnd(28)} ${response.status} (${Buffer.byteLength(html)} bytes)`);
}
} catch (error) {
	failure = error;
	console.error(`proof-parity: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
	process.exitCode = 1;
}

// ---- 7. Delete and verify ----------------------------------------------------------------

let deletion = { done: false, verified: false, output: "" };
try {
	if (flags.keep) {
		console.log(`\nkeep: ${siteId} left running at ${base}`);
	} else {
		console.log(`\ndelete ${siteId}: Worker ${names.script}, D1 ${names.database}, R2 ${names.bucket}, and its app rows`);
		const child = spawnSync(process.execPath, ["--experimental-transform-types", join(REPO, "packages/sites/scripts/delete-sites.mjs"), siteId], {
			env: process.env,
			encoding: "utf8",
			timeout: 300_000,
		});
		deletion.output = `${child.stdout ?? ""}${child.stderr ?? ""}`.trim();
		console.log(deletion.output);
		if (child.status !== 0) throw new Error(`delete-sites.mjs exited ${child.status}`);
		const placement = await sitePlacement(cf, siteId);
		const database = await findDatabase(cf, names.database);
		const bucketGone = await cf
			.call("GET", `/r2/buckets/${names.bucket}`)
			.then(() => false)
			.catch((error) => error?.status === 404);
		deletion.done = true;
		deletion.verified = placement === null && database === null && bucketGone;
		console.log(`  verify  Worker ${placement === null ? "gone" : `still ${placement}`}, D1 ${database === null ? "gone" : `still ${database}`}, R2 ${bucketGone ? "gone" : "still there"}`);
		if (!deletion.verified) throw new Error("the fixture is not fully gone after deletion");
	}
} finally {
	// The summary is written even when deletion failed, so the evidence on disk is named.
	const summary = {
		site: siteId,
		url: base,
		front: frontHeader,
		engine: engineHeader,
		snapshotBytes,
		digest,
		captureMs,
		reads: { total: reads.total, collectionPages: reads.collectionPages, entryDetails: reads.entryDetails, menus: reads.menus, settings: reads.settings, schema: reads.schema },
		urls: liveResults,
		createdMs: created.ms ?? null,
		creation: { ms: created.ms ?? null, steps: timings, engineRelease: release.manifest.version, frontRelease: front },
		seeding: { ms: seedMs, ...seeded },
		deletion,
		out: outDir,
	};
	writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
	if (!flags.keep && summary.deletion.done && !summary.deletion.verified) console.log("\nDELETE FAILED: the fixture is still up");
	console.log(
		JSON.stringify({
			site: summary.site,
			url: summary.url,
			front: summary.front,
			engine: summary.engine,
			snapshotBytes: summary.snapshotBytes,
			digest: summary.digest,
			captureMs: summary.captureMs,
			reads: summary.reads,
			urls: summary.urls,
			createdMs: summary.createdMs,
			seeded: { pages: seeded.pages.length, products: seeded.products.length, posts: seeded.posts.length, menus: seeded.menus, settings: seeded.settings, image: seeded.image.url },
			deletion: { done: summary.deletion.done, verified: summary.deletion.verified },
			failure: failure ? String(failure.message ?? failure) : null,
			out: summary.out,
		}),
	);
}
