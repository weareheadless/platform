#!/usr/bin/env node
/**
 * Import one legacy HelloAda site (Payload on D1 + media in R2) into an EmDash platform site.
 *
 *   node packages/sites/scripts/import-legacy.mjs \
 *     --legacy-d1 <d1 database uuid> --legacy-r2 <r2 bucket> --site <platform site id> \
 *     [--dry-run] [--default-locale en]
 *
 *   --plan: read-only plan with no target site and no writes (drop --site); useful for surveying
 *   legacy sites before a platform site exists. --dry-run implies the same read-only plan when a
 *   target site id is already known.
 *
 * Reads the legacy side READ-ONLY (D1 SQL API and R2 object GET). Writes only to the target
 * EmDash site through its own authenticated API: content entries (pages/posts/products),
 * categories as taxonomies, media uploads, settings and menus. Idempotent: an existing entry is
 * updated by slug + locale and republished; media is matched by filename / content hash.
 *
 * Cloudflare credentials are read by this script from their configured homes, never printed:
 *   /SOCIAL/configs/cloudflare.env        CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (legacy reads)
 *   /SOCIAL/configs/cloudflare-sites.env  CLOUDFLARE_SITES_TOKEN (dashboard sites credential)
 *   /SOCIAL/configs/headless-ops.env      OPS_TOKEN (closes the target site's first build first)
 *   PLATFORM_SIGNING_KEY_FILE             default /home/admin/.platform-site-signing-key.json
 * Environment variables override the files when set. Output prints file paths and env names
 * only, never credential values.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const REPO = resolve(dirname(SELF), "../../..");
const isMain = (() => {
	try {
		return process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(SELF);
	} catch {
		return false;
	}
})();

/* `token.ts` / `legacy-import.ts` use TypeScript syntax Node's strip-only mode refuses. */
if (isMain && !process.execArgv.includes("--experimental-transform-types")) {
	const child = spawnSync(process.execPath, ["--experimental-transform-types", SELF, ...process.argv.slice(2)], {
		stdio: "inherit",
		env: process.env,
	});
	process.exit(child.status ?? 1);
}

const {
	buildPlanSummary,
	categoryCriteriaData,
	classifyImageKind,
	categoryStatus,
	contactFormEntryData,
	contactFormStatus,
	effectiveMediaMetadata,
	mediaMetadataData,
	entryStatus,
	factRowsForLocale,
	formatLegacyPrice,
	imageRef,
	lexicalToBody,
	localeOrder,
	mapCategoryTerms,
	mapNavigation,
	mapSettings,
	mediaR2Keys,
	pageContentBlocks,
	parseJson,
	productFieldsForLocale,
	settingsDetailsLocales,
} = await import("../src/legacy-import.ts");
const { siteToken } = await import("../src/token.ts");

const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_CLOUDFLARE_ENV = "/SOCIAL/configs/cloudflare.env";
const LEGACY_SITES_ENV = "/SOCIAL/configs/cloudflare-sites.env";
const OPS_ENV = "/SOCIAL/configs/headless-ops.env";
const DEFAULT_DASHBOARD = "https://app.weareheadless.com";
const DEFAULT_SIGNING_KEY = "/home/admin/.platform-site-signing-key.json";

class Refusal extends Error {}

function usage() {
	return [
		"usage: node packages/sites/scripts/import-legacy.mjs --legacy-d1 <uuid> --legacy-r2 <bucket> --site <site id>",
		"       [--dry-run] [--default-locale en] [--no-prune]",
		"       node packages/sites/scripts/import-legacy.mjs --legacy-d1 <uuid> --legacy-r2 <bucket> --plan",
	].join("\n");
}

export function parseArgs(argv) {
	const out = { dryRun: false, plan: false, prune: true, defaultLocale: "en", legacyD1: null, legacyR2: null, site: null };
	const seen = new Set();
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			out.help = true;
			continue;
		}
		if (arg === "--dry-run") {
			if (seen.has("--dry-run")) throw new Refusal("--dry-run was given twice");
			seen.add("--dry-run");
			out.dryRun = true;
			continue;
		}
		if (arg === "--plan") {
			if (seen.has("--plan")) throw new Refusal("--plan was given twice");
			seen.add("--plan");
			out.plan = true;
			out.dryRun = true;
			continue;
		}
		if (arg === "--no-prune") {
			if (seen.has("--no-prune")) throw new Refusal("--no-prune was given twice");
			seen.add("--no-prune");
			out.prune = false;
			continue;
		}
		if (["--legacy-d1", "--legacy-r2", "--site", "--default-locale"].includes(arg)) {
			if (seen.has(arg)) throw new Refusal(`${arg} was given twice`);
			seen.add(arg);
			const value = argv[++i];
			if (!value || value.startsWith("--")) throw new Refusal(`${arg} needs a value`);
			if (arg === "--legacy-d1") out.legacyD1 = value;
			if (arg === "--legacy-r2") out.legacyR2 = value;
			if (arg === "--site") out.site = value;
			if (arg === "--default-locale") out.defaultLocale = value;
			continue;
		}
		throw new Refusal(`unknown argument: ${arg}`);
	}
	if (out.help) return out;
	if (!out.legacyD1) throw new Refusal("--legacy-d1 is required");
	if (!UUID.test(out.legacyD1)) throw new Refusal(`--legacy-d1 "${out.legacyD1}" is not a D1 database uuid`);
	if (!out.legacyR2) throw new Refusal("--legacy-r2 is required");
	if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(out.legacyR2)) throw new Refusal(`--legacy-r2 "${out.legacyR2}" is not a bucket name`);
	if (!out.site && !out.plan) throw new Refusal("--site is required (or use --plan for a read-only plan with no target site)");
	if (out.site && !SITE_ID.test(out.site)) throw new Refusal(`--site "${out.site}" is not a platform site id`);
	if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(out.defaultLocale)) throw new Refusal(`--default-locale "${out.defaultLocale}" is not a locale code`);
	return out;
}

function readEnvFile(path) {
	const out = {};
	if (!existsSync(path)) return out;
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const text = line.trim();
		if (!text || text.startsWith("#")) continue;
		const index = text.indexOf("=");
		if (index <= 0) continue;
		const key = text.slice(0, index).trim();
		let value = text.slice(index + 1).trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
		out[key] = value;
	}
	return out;
}

function loadCredentials({ requireSigningKey = true, requireOps = false } = {}) {
	const cloudflare = { ...readEnvFile(LEGACY_CLOUDFLARE_ENV), ...readEnvFile(LEGACY_SITES_ENV) };
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || cloudflare.CLOUDFLARE_ACCOUNT_ID;
	const apiToken = process.env.CLOUDFLARE_API_TOKEN || cloudflare.CLOUDFLARE_API_TOKEN;
	const sitesToken = process.env.CLOUDFLARE_SITES_TOKEN || cloudflare.CLOUDFLARE_SITES_TOKEN;
	const ops = readEnvFile(OPS_ENV);
	const opsToken = process.env.OPS_TOKEN || ops.OPS_TOKEN || "";
	const dashboardUrl = (process.env.DASHBOARD_URL || DEFAULT_DASHBOARD).replace(/\/+$/, "");
	if (!accountId) throw new Error(`CLOUDFLARE_ACCOUNT_ID is not set (looked in ${LEGACY_CLOUDFLARE_ENV})`);
	if (!apiToken) throw new Error(`CLOUDFLARE_API_TOKEN is not set (looked in ${LEGACY_CLOUDFLARE_ENV})`);
	if (requireOps && !opsToken) throw new Error(`OPS_TOKEN is not set (looked in ${OPS_ENV}); it closes the site's first build before content is imported`);
	let signingKeyFile = null;
	let signingJwk = null;
	if (requireSigningKey) {
		signingKeyFile = process.env.PLATFORM_SIGNING_KEY_FILE || DEFAULT_SIGNING_KEY;
		if (!existsSync(signingKeyFile)) throw new Error(`the platform signing key is not at ${signingKeyFile}`);
		signingJwk = JSON.parse(readFileSync(signingKeyFile, "utf8")).private;
	}
	return {
		accountId,
		apiToken,
		sitesToken: sitesToken || null,
		opsToken: opsToken || null,
		dashboardUrl,
		signingKeyFile,
		signingJwk,
		envUsed: [
			`${LEGACY_CLOUDFLARE_ENV}:CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_API_TOKEN`,
			`${LEGACY_SITES_ENV}:CLOUDFLARE_SITES_TOKEN`,
			`${OPS_ENV}:OPS_TOKEN`,
			...(signingKeyFile ? [`PLATFORM_SIGNING_KEY_FILE=${signingKeyFile}`] : []),
		],
	};
}

/**
 * Close the target site's first build through the platform ops route, before any content is
 * written. An imported site keeps its intake brief, so without this a workspace visit could run
 * a first build over the imported catalogue (Astrid, 18 Dec 2026). Fails closed: an import never
 * proceeds if this call cannot be made.
 */
export async function closeFirstBuild({ dashboardUrl, opsToken, siteId, fetchImpl = fetch }) {
	if (!opsToken) throw new Error("OPS_TOKEN is required to close the site's first build before importing");
	const url = `${String(dashboardUrl).replace(/\/+$/, "")}/api/ops/close-first-build`;
	const response = await fetchImpl(url, {
		method: "POST",
		headers: { authorization: `Bearer ${opsToken}`, "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify({ siteId }),
		signal: AbortSignal.timeout(30_000),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`close first build for ${siteId} → ${response.status}: ${text.slice(0, 200)}`);
	return text ? JSON.parse(text) : {};
}

function legacyD1Client(account) {
	const base = `https://api.cloudflare.com/client/v4/accounts/${account.accountId}/d1/database`;
	async function query(databaseId, sql, params = []) {
		const response = await fetch(`${base}/${databaseId}/query`, {
			method: "POST",
			headers: { authorization: `Bearer ${account.apiToken}`, "content-type": "application/json" },
			body: JSON.stringify({ sql, params }),
			signal: AbortSignal.timeout(60_000),
		});
		const body = await response.json().catch(() => ({}));
		if (!response.ok || body.success === false) {
			const message = Array.isArray(body.errors) ? body.errors.map((e) => e.message).join("; ") : `HTTP ${response.status}`;
			throw new Error(`legacy D1 query failed: ${message}`);
		}
		return body.result?.[0]?.results ?? [];
	}
	return { query };
}

function legacyR2Client(account) {
	async function getObject(bucket, key) {
		const encoded = key.split("/").map(encodeURIComponent).join("/");
		const response = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${account.accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encoded}`,
			{ headers: { authorization: `Bearer ${account.apiToken}` }, signal: AbortSignal.timeout(120_000) },
		);
		if (response.status === 404) return null;
		if (!response.ok) throw new Error(`legacy R2 get ${key} → ${response.status}`);
		return { bytes: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get("content-type") || "" };
	}
	return { getObject };
}

// ---------------------------------------------------------------------------------------
// Legacy D1 -> normalized LegacySite (read-only)

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

async function tableRows(d1, databaseId, table, columns = null) {
	const names = columns ? columns.map(quoteIdent).join(", ") : "*";
	const rows = [];
	for (let offset = 0; ; offset += 500) {
		const page = await d1.query(databaseId, `SELECT ${names} FROM ${quoteIdent(table)} LIMIT 500 OFFSET ${offset}`);
		rows.push(...page);
		if (page.length < 500) break;
	}
	return rows;
}

async function hasTable(d1, databaseId, table, cache) {
	if (cache.has(table)) return cache.get(table);
	const rows = await d1.query(databaseId, "SELECT name FROM sqlite_master WHERE type='table' AND name = ?", [table]);
	const exists = rows.length > 0;
	cache.set(table, exists);
	return exists;
}

async function readOptional(d1, databaseId, table, cache, columns = null) {
	if (!(await hasTable(d1, databaseId, table, cache))) return [];
	try {
		return await tableRows(d1, databaseId, table, columns);
	} catch (error) {
		if (/no such table/i.test(String(error?.message ?? error))) return [];
		throw error;
	}
}

function groupBy(rows, key) {
	const map = new Map();
	for (const row of rows) {
		const value = row[key];
		if (value === null || value === undefined) continue;
		let list = map.get(value);
		if (!list) {
			list = [];
			map.set(value, list);
		}
		list.push(row);
	}
	return map;
}

function localeRowsByParent(rows) {
	const map = new Map();
	for (const row of rows) {
		const parent = row._parent_id;
		const locale = row._locale;
		if (parent === null || parent === undefined || !locale) continue;
		let byLocale = map.get(parent);
		if (!byLocale) {
			byLocale = new Map();
			map.set(parent, byLocale);
		}
		byLocale.set(locale, row);
	}
	return map;
}

const str = (value) => (typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim());
const nullable = (value) => (value === null || value === undefined || value === "" ? null : value);
const intOrNull = (value) => {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? Math.trunc(n) : null;
};
const numberOrNull = (value) => {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};
const boolFlag = (value) => value === true || value === 1 || value === "1" || value === "true";

export async function loadLegacySite(d1, args, log = () => {}) {
	const databaseId = args.legacyD1;
	const cache = new Map();

	const tables = await d1.query(databaseId, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
	for (const row of tables) cache.set(row.name, true);

	const mediaBase = await readOptional(d1, databaseId, "media", cache);
	const mediaLocales = await readOptional(d1, databaseId, "media_locales", cache);
	const mediaLocaleByParent = localeRowsByParent(mediaLocales);
	const media = mediaBase.map((row) => ({
		id: Number(row.id),
		filename: nullable(row.filename),
		mime_type: nullable(row.mime_type),
		width: intOrNull(row.width),
		height: intOrNull(row.height),
		alt: nullable(row.alt),
		description: nullable(row.description),
		url: nullable(row.url),
		source_id: nullable(row.source_id),
		focal_x: numberOrNull(row.focal_x),
		focal_y: numberOrNull(row.focal_y),
		analysis: parseJson(row.analysis, null),
	}));
	const mediaLocalesOut = {};
	for (const row of media) {
		const byLocale = mediaLocaleByParent.get(row.id);
		if (!byLocale) continue;
		mediaLocalesOut[row.id] = {};
		for (const [locale, localeRow] of byLocale) {
			mediaLocalesOut[row.id][locale] = { locale, alt: nullable(localeRow.alt), description: nullable(localeRow.description) };
		}
	}
	const droppedMediaStats = { columns: {}, tables: {} };
	for (const column of [
		"ocr_text", "proposed_knowledge", "analysis", "analysis_status", "analysis_provider",
		"analysis_model", "analysis_version", "analysis_error", "analysis_updated_at",
		"source_url", "original_url", "source_kind", "owner_note",
	]) {
		droppedMediaStats.columns[column] = mediaBase.filter((row) => {
			const value = row[column];
			return value !== null && value !== undefined && value !== "";
		}).length;
	}
	for (const table of ["media_tags", "media_quality_notes", "media_dominant_colors", "media_suggested_uses"]) {
		if (!(await hasTable(d1, databaseId, table, cache))) {
			droppedMediaStats.tables[table] = 0;
			continue;
		}
		const rows = await d1.query(databaseId, `SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`);
		droppedMediaStats.tables[table] = Number(rows[0]?.n ?? 0);
	}

	// --- pages + sections + block entries ---
	const pageBase = await readOptional(d1, databaseId, "pages", cache);
	const pageLocales = await readOptional(d1, databaseId, "pages_locales", cache);
	const pageLocaleByParent = localeRowsByParent(pageLocales);
	const sectionBase = await readOptional(d1, databaseId, "pages_sections", cache);
	const sectionLocales = await readOptional(d1, databaseId, "pages_sections_locales", cache);
	const sectionLocaleByParent = localeRowsByParent(sectionLocales);
	const sectionByPage = groupBy(sectionBase, "_parent_id");
	sectionByPage.forEach((sections) => sections.sort((a, b) => Number(a._order ?? 0) - Number(b._order ?? 0) || String(a.id).localeCompare(String(b.id))));

	const blockTypes = {
		helloAdaHeading: "heading",
		helloAdaParagraph: "paragraph",
		helloAdaImage: "image",
		helloAdaLink: "link",
		helloAdaRichText: "rich_text",
		helloAdaContentList: "content_list",
		helloAdaContactForm: "contact_form",
		helloAdaBooking: "booking",
	};
	const blockRowsByPage = new Map(); // pageId -> list of {blockType, base, locales: Map(locale->row), items: [...]}
	for (const [blockType, suffix] of Object.entries(blockTypes)) {
		const baseTable = `pages_blocks_hello_ada_${suffix}`;
		const baseRows = await readOptional(d1, databaseId, baseTable, cache);
		if (!baseRows.length) continue;
		const localeRows = await readOptional(d1, databaseId, `${baseTable}_locales`, cache);
		const localeMap = localeRowsByParent(localeRows);
		const lists = new Map();
		if (suffix === "content_list") {
			const itemsBase = await readOptional(d1, databaseId, `${baseTable}_items`, cache);
			const itemLocales = await readOptional(d1, databaseId, `${baseTable}_items_locales`, cache);
			const itemLocaleMap = localeRowsByParent(itemLocales);
			const byParent = groupBy(itemsBase, "_parent_id");
			for (const [parent, items] of byParent) lists.set(parent, { items: items.sort((a, b) => Number(a._order ?? 0) - Number(b._order ?? 0) || String(a.id).localeCompare(String(b.id))), locales: itemLocaleMap });
		}
		for (const base of baseRows) {
			const pageId = base._parent_id;
			if (pageId === null || pageId === undefined) continue;
			let list = blockRowsByPage.get(pageId);
			if (!list) {
				list = [];
				blockRowsByPage.set(pageId, list);
			}
			list.push({ blockType, base, locales: localeMap.get(base.id) ?? new Map(), list: lists.get(base.id) ?? null });
		}
	}

	const pages = pageBase.map((base) => {
		const locales = {};
		const localeMap = pageLocaleByParent.get(base.id) ?? new Map();
		for (const [locale, row] of localeMap) {
			if (!str(row.slug) && !str(row.title)) continue;
			locales[locale] = {
				locale,
				title: nullable(row.title),
				summary: nullable(row.summary),
				slug: nullable(row.slug),
				body: nullable(row.body),
				seoTitle: nullable(row.seo_title),
				seoDescription: nullable(row.seo_description),
				seoImageId: intOrNull(row.seo_image_id) ?? intOrNull(base.seo_image_id),
				featuredImageId: intOrNull(row.featured_image_id) ?? intOrNull(base.featured_image_id),
			};
		}
		const sectionsByLocale = {};
		const sections = sectionByPage.get(base.id) ?? [];
		const entries = blockRowsByPage.get(base.id) ?? [];
		const allLocales = new Set([...localeMap.keys(), ...sections.flatMap((section) => [...(sectionLocaleByParent.get(section.id)?.keys() ?? [])]), ...entries.flatMap((entry) => [...entry.locales.keys()])]);
		for (const locale of allLocales) {
			const outSections = sections.map((section, index) => {
				const sectionLocale = sectionLocaleByParent.get(section.id)?.get(locale);
				const entriesForSection = entries
					.filter((entry) => {
						const path = String(entry.base._path ?? "");
						const match = /^sections\.(\d+)\.entries/.exec(path);
						return match ? Number(match[1]) === index : false;
					})
					.map((entry) => {
						const localeRow = entry.locales.get(locale) ?? {};
						const baseRow = entry.base;
						const mapped = {
							key: str(baseRow.key) || String(baseRow.id),
							blockType: entry.blockType,
							order: Number(baseRow._order ?? 0),
							label: str(baseRow.label),
						};
						switch (entry.blockType) {
							case "helloAdaHeading":
								mapped.text = nullable(localeRow.text ?? baseRow.text);
								mapped.level = nullable(baseRow.level) ?? "h2";
								break;
							case "helloAdaParagraph":
								mapped.text = nullable(localeRow.text ?? baseRow.text);
								break;
							case "helloAdaLink":
								mapped.text = nullable(localeRow.text ?? baseRow.text);
								mapped.href = nullable(localeRow.href ?? baseRow.href);
								mapped.external = boolFlag(baseRow.external);
								mapped.newTab = boolFlag(baseRow.new_tab);
								break;
							case "helloAdaImage":
								mapped.imageId = intOrNull(localeRow.image_id) ?? intOrNull(baseRow.image_id);
								mapped.alt = nullable(localeRow.alt ?? baseRow.alt);
								mapped.caption = nullable(localeRow.caption ?? baseRow.caption);
								break;
							case "helloAdaRichText": {
								const raw = localeRow.value ?? baseRow.value;
								mapped.richText = parseJson(raw, null);
								break;
							}
							case "helloAdaContentList": {
								const list = entry.list;
								mapped.items = list
									? list.items.map((item) => {
											const itemLocale = list.locales.get(item.id)?.get(locale) ?? {};
											return {
												key: str(item.key) || String(item.id),
												order: Number(item._order ?? 0),
												title: nullable(itemLocale.title),
												body: nullable(itemLocale.body),
												linkText: nullable(itemLocale.link_text),
												href: nullable(itemLocale.href),
												imageId: intOrNull(itemLocale.image_id),
												alt: nullable(itemLocale.alt),
											};
										})
									: [];
								break;
							}
							case "helloAdaContactForm":
								mapped.formId = intOrNull(baseRow.form_id);
								break;
							case "helloAdaBooking":
								mapped.bookingTypeId = nullable(baseRow.booking_type_id);
								break;
							default:
								break;
						}
						return mapped;
					})
					.filter((entry) => {
						if (["helloAdaHeading", "helloAdaParagraph", "helloAdaLink", "helloAdaRichText"].includes(entry.blockType)) {
							if (entry.blockType === "helloAdaRichText") return Boolean(entry.richText);
							return Boolean(entry.text);
						}
						if (entry.blockType === "helloAdaImage") return entry.imageId !== null;
						if (entry.blockType === "helloAdaContentList") return (entry.items ?? []).length > 0;
						return true;
					});
				return {
					key: str(section.key) || String(section.id),
					label: str(sectionLocale?.label ?? ""),
					layout: nullable(section.layout),
					entries: entriesForSection,
				};
			});
			sectionsByLocale[locale] = outSections;
		}
		return {
			id: Number(base.id),
			sourceId: nullable(base.source_id),
			canonicalUrl: nullable(base.canonical_url),
			published: base.published === undefined || base.published === null ? true : boolFlag(base.published),
			status: str(base._status) || "published",
			featuredImageId: intOrNull(base.featured_image_id),
			updatedAt: nullable(base.updated_at),
			createdAt: nullable(base.created_at),
			locales,
			sections: sectionsByLocale,
		};
	});

	// --- posts ---
	const postBase = await readOptional(d1, databaseId, "posts", cache);
	const postLocales = await readOptional(d1, databaseId, "posts_locales", cache);
	const postLocaleByParent = localeRowsByParent(postLocales);
	const posts = postBase.map((base) => {
		const locales = {};
		for (const [locale, row] of postLocaleByParent.get(base.id) ?? []) {
			if (!str(row.slug) && !str(row.title)) continue;
			locales[locale] = {
				locale,
				title: nullable(row.title),
				summary: nullable(row.summary),
				slug: nullable(row.slug),
				body: nullable(row.body),
				seoTitle: nullable(row.seo_title),
				seoDescription: nullable(row.seo_description),
				seoImageId: intOrNull(row.seo_image_id) ?? intOrNull(base.seo_image_id),
				featuredImageId: intOrNull(row.featured_image_id) ?? intOrNull(base.featured_image_id),
				author: nullable(row.author ?? base.author),
			};
		}
		return {
			id: Number(base.id),
			sourceId: nullable(base.source_id),
			canonicalUrl: nullable(base.canonical_url),
			published: base.published === undefined || base.published === null ? true : boolFlag(base.published),
			status: str(base._status) || "published",
			publishedAt: nullable(base.published_at),
			modifiedAt: nullable(base.modified_at),
			categoryId: intOrNull(base.category_id),
			author: nullable(base.author),
			featuredImageId: intOrNull(base.featured_image_id),
			locales,
		};
	});

	// --- products ---
	const productBase = await readOptional(d1, databaseId, "products", cache);
	const productLocales = await readOptional(d1, databaseId, "products_locales", cache);
	const productLocaleByParent = localeRowsByParent(productLocales);
	const products = productBase.map((base) => {
		const locales = {};
		for (const [locale, row] of productLocaleByParent.get(base.id) ?? []) {
			if (!str(row.slug) && !str(row.title)) continue;
			locales[locale] = {
				locale,
				title: nullable(row.title),
				summary: nullable(row.summary),
				slug: nullable(row.slug),
				body: nullable(row.body),
				seoTitle: nullable(row.seo_title),
				seoDescription: nullable(row.seo_description),
				seoImageId: intOrNull(row.seo_image_id) ?? intOrNull(base.seo_image_id),
				featuredImageId: intOrNull(row.featured_image_id) ?? intOrNull(base.featured_image_id),
				availability: nullable(row.availability),
				locationAddress: nullable(row.location_address),
				priceMinor: numberOrNull(row.price_minor),
				locationCity: nullable(row.location_city),
				locationRegion: nullable(row.location_region),
				locationNeighbourhood: nullable(row.location_neighbourhood),
			};
		}
		return {
			id: Number(base.id),
			sourceId: nullable(base.source_id),
			canonicalUrl: nullable(base.canonical_url),
			published: base.published === undefined || base.published === null ? false : boolFlag(base.published),
			status: str(base._status) || "draft",
			price: base.price === null || base.price === undefined ? null : Number(base.price),
			currency: nullable(base.currency),
			priceMinor: numberOrNull(base.price_minor),
			categoryId: intOrNull(base.category_id),
			locationCity: nullable(base.location_city),
			locationRegion: nullable(base.location_region),
			locationNeighbourhood: nullable(base.location_neighbourhood),
			locationPostalCode: nullable(base.location_postal_code),
			locationCountryCode: nullable(base.location_country_code),
			latitude: numberOrNull(base.location_latitude),
			longitude: numberOrNull(base.location_longitude),
			locales,
		};
	});

	// --- product facts (product_attributes) and gallery relations (products_rels) ---
	const attributeBase = await readOptional(d1, databaseId, "product_attributes", cache);
	const attributeLocales = await readOptional(d1, databaseId, "product_attributes_locales", cache);
	const attributeLocaleByParent = localeRowsByParent(attributeLocales);
	const productAttributes = attributeBase
		.filter((row) => row.product_id !== null && row.product_id !== undefined && str(row.key))
		.map((row) => {
			const labels = {};
			for (const [locale, localeRow] of attributeLocaleByParent.get(row.id) ?? []) {
				const label = str(localeRow.label);
				if (label) labels[locale] = label;
			}
			const published = row.published === undefined || row.published === null ? true : boolFlag(row.published);
			return {
				id: Number(row.id),
				productId: Number(row.product_id),
				sourceId: nullable(row.source_id),
				key: str(row.key),
				valueType: str(row.value_type) || "text",
				valueText: nullable(row.value_text),
				valueNumber: numberOrNull(row.value_number),
				valueBoolean: row.value_boolean === null || row.value_boolean === undefined ? null : boolFlag(row.value_boolean),
				unit: nullable(row.unit),
				group: nullable(row.group),
				filterable: boolFlag(row.filterable),
				published,
				status: str(row._status) || (published ? "published" : "draft"),
				labels,
			};
		});
	const productRelsBase = await readOptional(d1, databaseId, "products_rels", cache);
	const productGallery = productRelsBase
		.filter((row) => str(row.path) === "gallery" && row.parent_id !== null && row.parent_id !== undefined && row.media_id !== null && row.media_id !== undefined)
		.map((row) => ({
			id: Number(row.id),
			productId: Number(row.parent_id),
			order: Number(row.order ?? 0),
			path: str(row.path) || "gallery",
			locale: str(row.locale) || str(row._locale) || "en",
			mediaId: intOrNull(row.media_id),
		}))
		.sort((a, b) => a.productId - b.productId || a.order - b.order || a.id - b.id);

	async function readCategories(table) {
		const base = await readOptional(d1, databaseId, table, cache);
		const locales = await readOptional(d1, databaseId, `${table}_locales`, cache);
		const byParent = localeRowsByParent(locales);
		return base.map((row) => {
			const out = {};
			for (const [locale, localeRow] of byParent.get(row.id) ?? []) {
				out[locale] = {
					title: nullable(localeRow.title),
					slug: nullable(localeRow.slug),
					description: nullable(localeRow.description),
					summary: nullable(localeRow.summary),
					seoTitle: nullable(localeRow.seo_title),
					seoDescription: nullable(localeRow.seo_description),
					criteriaCity: nullable(localeRow.criteria_city ?? row.criteria_city),
					criteriaRegion: nullable(localeRow.criteria_region ?? row.criteria_region),
					criteriaAvailability: nullable(localeRow.criteria_availability ?? row.criteria_availability),
					criteriaPriceMinMinor: numberOrNull(localeRow.criteria_price_min_minor ?? row.criteria_price_min_minor),
					criteriaPriceMaxMinor: numberOrNull(localeRow.criteria_price_max_minor ?? row.criteria_price_max_minor),
				};
			}
			return {
				id: Number(row.id),
				sourceId: nullable(row.source_id),
				sourceUrl: nullable(row.source_url),
				canonicalUrl: nullable(row.canonical_url),
				featuredImageId: intOrNull(row.featured_image_id),
				published: row.published === undefined || row.published === null ? true : boolFlag(row.published),
				status: str(row._status) || "published",
				locales: out,
			};
		});
	}
	const postCategories = await readCategories("post_categories");
	const productCategories = await readCategories("product_categories");

	// --- contact forms (definitions; submissions use the platform submissions endpoint) ---
	const formBase = await readOptional(d1, databaseId, "contact_forms", cache);
	const formLocales = await readOptional(d1, databaseId, "contact_forms_locales", cache);
	const formLocaleByParent = localeRowsByParent(formLocales);
	const formFieldsBase = await readOptional(d1, databaseId, "contact_forms_fields", cache);
	const formFieldsLocales = await readOptional(d1, databaseId, "contact_forms_fields_locales", cache);
	const formFieldLocaleByParent = localeRowsByParent(formFieldsLocales);
	const formFieldsByParent = groupBy(formFieldsBase, "_parent_id");
	const contactForms = formBase.map((base) => {
		const id = Number(base.id);
		const locales = {};
		for (const [locale, localeRow] of formLocaleByParent.get(base.id) ?? formLocaleByParent.get(id) ?? []) {
			locales[locale] = {
				title: nullable(localeRow.title),
				intro: nullable(localeRow.intro),
				submitLabel: nullable(localeRow.submit_label),
				successMessage: nullable(localeRow.success_message),
			};
		}
		const fields = (formFieldsByParent.get(base.id) ?? formFieldsByParent.get(id) ?? [])
			.map((field) => {
				const labels = {};
				for (const [locale, localeRow] of formFieldLocaleByParent.get(field.id) ?? []) {
					labels[locale] = { label: nullable(localeRow.label), placeholder: nullable(localeRow.placeholder) };
				}
				return {
					id: String(field.id),
					key: str(field.key),
					order: Number(field._order ?? 0),
					type: str(field.type) || "text",
					mapsTo: str(field.maps_to) || "none",
					required: boolFlag(field.required),
					maxLength: numberOrNull(field.max_length),
					labels,
				};
			})
			.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
		return {
			id,
			slug: str(base.slug) || String(id),
			enabled: base.enabled === undefined || base.enabled === null ? true : boolFlag(base.enabled),
			status: str(base._status) || "published",
			locales,
			fields,
		};
	});

	// --- settings ---
	const settingBase = await readOptional(d1, databaseId, "site_settings", cache);
	const settingLocales = await readOptional(d1, databaseId, "site_settings_locales", cache);
	const settingLocaleByParent = localeRowsByParent(settingLocales);
	const settings = {};
	const settingsParent = settingBase[0];
	if (settingsParent) {
		const byLocale = settingLocaleByParent.get(settingsParent.id);
		if (byLocale?.size) {
			for (const [locale, row] of byLocale) settings[locale] = { ...settingsParent, ...row };
		} else {
			settings[args.defaultLocale] = { ...settingsParent };
		}
	}

	// --- navigation ---
	const navBase = await readOptional(d1, databaseId, "navigation", cache);
	const navLocales = {};
	const navParents = navBase.length ? navBase : [{ id: 1 }];
	const navItemsBase = await readOptional(d1, databaseId, "navigation_items", cache);
	const navFooterBase = await readOptional(d1, databaseId, "navigation_footer", cache);
	const navItemsLocales = await readOptional(d1, databaseId, "navigation_items_locales", cache);
	const navFooterLocales = await readOptional(d1, databaseId, "navigation_footer_locales", cache);
	const readNavList = (baseRows, localeRows) => {
		const localeByParent = localeRowsByParent(localeRows);
		for (const base of baseRows) {
			for (const [locale, row] of localeByParent.get(base.id) ?? []) {
				if (!navLocales[locale]) navLocales[locale] = { items: [], footer: [] };
				const target = baseRows === navItemsBase ? navLocales[locale].items : navLocales[locale].footer;
				target.push({
					order: Number(base._order ?? 0),
					key: str(base.key),
					label: str(row.label),
					href: str(row.href),
					external: boolFlag(base.external),
					visible: base.visible === undefined || base.visible === null ? true : boolFlag(base.visible),
				});
			}
		}
	};
	readNavList(navItemsBase, navItemsLocales);
	readNavList(navFooterBase, navFooterLocales);
	for (const locale of Object.keys(navLocales)) {
		navLocales[locale].items.sort((a, b) => a.order - b.order);
		navLocales[locale].footer.sort((a, b) => a.order - b.order);
	}
	const navigation = { locales: navLocales };

	// --- locales ---
	const localeSet = new Set();
	for (const table of [
		pageLocales, postLocales, productLocales, mediaLocales, settingLocales, navItemsLocales, navFooterLocales,
		attributeLocales, formLocales, formFieldsLocales,
	]) {
		for (const row of table) if (str(row._locale)) localeSet.add(str(row._locale));
	}
	for (const page of pages) for (const locale of Object.keys(page.locales)) localeSet.add(locale);
	for (const post of posts) for (const locale of Object.keys(post.locales)) localeSet.add(locale);
	for (const product of products) for (const locale of Object.keys(product.locales)) localeSet.add(locale);
	for (const category of [...postCategories, ...productCategories]) for (const locale of Object.keys(category.locales)) localeSet.add(locale);
	for (const form of contactForms) {
		for (const locale of Object.keys(form.locales)) localeSet.add(locale);
		for (const field of form.fields) for (const locale of Object.keys(field.labels)) localeSet.add(locale);
	}
	for (const row of productGallery) if (row.locale) localeSet.add(row.locale);
	for (const locale of Object.keys(settings)) localeSet.add(locale);
	const locales = localeOrder([...localeSet], args.defaultLocale);
	const site = {
		defaultLocale: locales.includes(args.defaultLocale) ? args.defaultLocale : locales[0] ?? args.defaultLocale,
		locales: locales.length ? locales : [args.defaultLocale],
		media,
		mediaLocales: mediaLocalesOut,
		settings,
		pages,
		posts,
		products,
		productAttributes,
		productGallery,
		postCategories,
		productCategories,
		contactForms,
		navigation,
		droppedMediaStats,
	};

	log(
		`legacy ${args.legacyD1}: pages=${pages.length} posts=${posts.length} products=${products.length} attributes=${productAttributes.length} gallery=${productGallery.length} media=${media.length} postCategories=${postCategories.length} productCategories=${productCategories.length} contactForms=${contactForms.length} settingsLocales=${Object.keys(settings).length} locales=${site.locales.join(",")}`,
	);
	return site;
}

// ---------------------------------------------------------------------------------------
// EmDash target client

function targetClient({ siteId, signingJwk }) {
	const base = `https://${siteId}.weareheadless.site`;
	let tokenPromise = null;
	const authHeaders = async (extra = {}) => ({
		"x-emdash-request": "1",
		"x-weareheadless-auth": await (tokenPromise ??= siteToken(signingJwk, siteId, { email: "platform@weareheadless.com", name: "weareheadless", role: 50 })),
		...extra,
	});
	async function raw(path, init = {}) {
		const response = await fetch(`${base}${path}`, {
			...init,
			headers: { ...(init.body instanceof FormData ? {} : { "content-type": "application/json" }), ...(await authHeaders(init.headers ?? {})), ...(init.headers ?? {}) },
			signal: init.signal ?? AbortSignal.timeout(60_000),
		});
		const text = await response.text();
		if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${response.status}: ${text.slice(0, 300)}`);
		const body = text ? JSON.parse(text) : {};
		return body.data ?? body;
	}
	async function listAll(pathWithQuery) {
		const items = [];
		let cursor;
		for (let page = 0; page < 200; page += 1) {
			const sep = pathWithQuery.includes("?") ? "&" : "?";
			const data = await raw(`${pathWithQuery}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : sep}limit=100`);
			items.push(...(data.items ?? []));
			cursor = data.nextCursor ?? data.next_cursor;
			if (!cursor) break;
		}
		return items;
	}
	return { base, raw, listAll };
}

class Api {
	constructor(client) {
		this.client = client;
	}
	async listContent(collection, locale) {
		const items = [];
		let cursor;
		for (let page = 0; page < 200; page += 1) {
			const query = new URLSearchParams({ limit: "100", status: "all" });
			if (locale) query.set("locale", locale);
			if (cursor) query.set("cursor", cursor);
			const data = await this.client.raw(`/_emdash/api/content/${collection}?${query}`);
			items.push(...(data.items ?? []));
			cursor = data.nextCursor ?? data.next_cursor;
			if (!cursor) break;
		}
		return items;
	}
	async createContent(collection, body) {
		return await this.client.raw(`/_emdash/api/content/${collection}`, { method: "POST", body: JSON.stringify(body) });
	}
	async getContent(collection, id, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/content/${collection}/${encodeURIComponent(id)}${query}`);
	}
	async updateContent(collection, item, body, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/content/${collection}/${encodeURIComponent(item.id)}${query}`, { method: "PUT", body: JSON.stringify(body) });
	}
	async publishContent(collection, id, body = {}, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/content/${collection}/${encodeURIComponent(id)}/publish${query}`, { method: "POST", body: JSON.stringify(body) });
	}
	async deleteContent(collection, id) {
		return await this.client.raw(`/_emdash/api/content/${collection}/${encodeURIComponent(id)}`, { method: "DELETE" });
	}
	async listMedia() {
		return await this.client.listAll("/_emdash/api/media?");
	}
	async uploadMedia(form) {
		return await this.client.raw("/_emdash/api/media", { method: "POST", body: form });
	}
	async updateMedia(id, body) {
		return await this.client.raw(`/_emdash/api/media/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) });
	}
	async getSettings() {
		return await this.client.raw("/_emdash/api/settings");
	}
	async updateSettings(body) {
		return await this.client.raw("/_emdash/api/settings", { method: "POST", body: JSON.stringify(body) });
	}
	async listMenus() {
		const data = await this.client.raw("/_emdash/api/menus");
		return Array.isArray(data) ? data : data.items ?? data.menus ?? [];
	}
	async createMenu(body) {
		return await this.client.raw("/_emdash/api/menus", { method: "POST", body: JSON.stringify(body) });
	}
	async updateMenu(name, body, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/menus/${encodeURIComponent(name)}${query}`, { method: "PUT", body: JSON.stringify(body) });
	}
	async getMenu(name, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/menus/${encodeURIComponent(name)}${query}`);
	}
	async deleteMenuItem(name, id, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/menus/${encodeURIComponent(name)}/items/${encodeURIComponent(id)}${query}`, { method: "DELETE" });
	}
	async createMenuItem(name, body, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		return await this.client.raw(`/_emdash/api/menus/${encodeURIComponent(name)}/items${query}`, { method: "POST", body: JSON.stringify(body) });
	}
	async listTaxonomies() {
		const data = await this.client.raw("/_emdash/api/taxonomies");
		return data.taxonomies ?? [];
	}
	async createTaxonomy(body) {
		return await this.client.raw("/_emdash/api/taxonomies", { method: "POST", body: JSON.stringify(body) });
	}
	async listTerms(name, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		const data = await this.client.raw(`/_emdash/api/taxonomies/${encodeURIComponent(name)}/terms${query}`);
		return data.terms ?? [];
	}
	async createTerm(name, body) {
		return await this.client.raw(`/_emdash/api/taxonomies/${encodeURIComponent(name)}/terms`, { method: "POST", body: JSON.stringify(body) });
	}
}

function seoOf(docLocale, mediaById) {
	const seo = {};
	if (str(docLocale.seoTitle)) seo.title = str(docLocale.seoTitle);
	if (str(docLocale.seoDescription)) seo.description = str(docLocale.seoDescription);
	const seoImage = docLocale.seoImageId !== null && docLocale.seoImageId !== undefined ? mediaById.get(Number(docLocale.seoImageId)) : undefined;
	if (seoImage?.src) seo.image = seoImage.src;
	const canonical = str(docLocale.canonicalUrl ?? "");
	if (/^https?:\/\//i.test(canonical)) seo.canonical = canonical;
	return Object.keys(seo).length ? seo : undefined;
}

function legacyImageFor(id, mediaByLegacy, docLocale) {
	if (id === null || id === undefined) return undefined;
	const mediaRow = mediaByLegacy.row.get(Number(id));
	const emdash = mediaByLegacy.emdash.get(Number(id));
	return imageRef(mediaRow, emdash);
}

async function syncEntry(api, { collection, existing, docId, slug, locale, data, seo, status, taxonomies, translationOf, publishedAt, log }) {
	const mapKey = `${locale}:${slug}`;
	const found = existing.get(mapKey) ?? existing.get(`${locale}:${docId}`);
	const bodyBase = {
		slug,
		data,
		...(seo ? { seo } : {}),
		...(taxonomies && Object.keys(taxonomies).length ? { taxonomies } : {}),
	};
	let item = found;
	if (item) {
		const detail = await api.getContent(collection, item.id, locale);
		const current = detail.item ?? detail;
		const rev = detail._rev ?? detail.rev ?? current._rev;
		const update = { ...bodyBase, ...(rev ? { _rev: rev } : {}) };
		const saved = await api.updateContent(collection, current, update, locale);
		item = saved.item ?? saved;
	} else {
		const create = {
			...bodyBase,
			...(locale ? { locale } : {}),
			...(translationOf ? { translationOf } : {}),
		};
		const created = await api.createContent(collection, create);
		item = created.item ?? created;
	}
	const itemId = item.id;
	existing.set(mapKey, item);
	if (status === "published") {
		const publishBody = {};
		if (publishedAt && /^\d{4}-\d{2}-\d{2}T/.test(String(publishedAt))) publishBody.publishedAt = String(publishedAt);
		await api.publishContent(collection, itemId, publishBody, locale);
	}
	return itemId;
}

async function uploadLegacyMedia(api, r2, args, site, account, log) {
	const existingMedia = await api.listMedia();
	const byFilename = new Map(existingMedia.map((item) => [item.filename, item]));
	const mediaByLegacy = { row: new Map(site.media.map((row) => [row.id, row])), emdash: new Map() };
	const counts = { total: site.media.length, uploaded: 0, existing: 0, metadataUpdated: 0 };
	const errors = [];
	const sameFocal = (existing, meta) =>
		meta.focalX === undefined || meta.focalY === undefined ||
		(Math.abs((Number(existing?.focalX) || 0) - meta.focalX) < 0.0001 && Math.abs((Number(existing?.focalY) || 0) - meta.focalY) < 0.0001);
	const updateMetadata = async (item, meta) => {
		const patch = {};
		if (meta.alt !== undefined && (item.alt ?? "") !== meta.alt) patch.alt = meta.alt;
		if (meta.caption !== undefined && (item.caption ?? "") !== meta.caption) patch.caption = meta.caption;
		if (meta.focalX !== undefined && meta.focalY !== undefined && !sameFocal(item, meta)) {
			patch.focalX = meta.focalX;
			patch.focalY = meta.focalY;
		}
		if (!Object.keys(patch).length) return item;
		const updated = await api.updateMedia(item.id, patch);
		counts.metadataUpdated += 1;
		return updated.item ?? updated;
	};
	for (const row of site.media) {
		mediaByLegacy.row.set(row.id, row);
		const meta = effectiveMediaMetadata(row, site.mediaLocales[row.id], site.defaultLocale);
		const alt = meta.alt ?? null;
		const description = meta.caption ?? null;
		const existing = row.filename ? byFilename.get(row.filename) : null;
		if (existing) {
			const updated = await updateMetadata(existing, meta).catch(() => existing);
			const src = updated.url ?? `/_emdash/api/media/file/${updated.storageKey}`;
			mediaByLegacy.emdash.set(row.id, {
				id: existing.id, src,
				width: updated.width ?? row.width ?? undefined,
				height: updated.height ?? row.height ?? undefined,
				alt: updated.alt ?? alt ?? undefined,
			});
			counts.existing += 1;
			continue;
		}
		const keys = mediaR2Keys(row);
		let object = null;
		let tried = [];
		for (const key of keys) {
			tried.push(key);
			object = await r2.getObject(args.legacyR2, key);
			if (object) break;
		}
		if (!object) {
			errors.push(`media ${row.id} (${row.filename ?? "unnamed"}): R2 object missing (tried ${tried.join(", ")})`);
			continue;
		}
		const filename = row.filename || keys[0] || `legacy-media-${row.id}`;
		const mime = row.mime_type || object.contentType || "application/octet-stream";
		const form = new FormData();
		form.set("file", new Blob([object.bytes], { type: mime }), filename);
		if (alt) form.set("alt", String(alt));
		if (description) form.set("caption", String(description));
		if (row.width && Number(row.width) > 0) form.set("width", String(Math.round(Number(row.width))));
		if (row.height && Number(row.height) > 0) form.set("height", String(Math.round(Number(row.height))));
		try {
			const result = await api.uploadMedia(form);
			let item = result.item ?? result;
			if (!item?.id) throw new Error("response had no item id");
			if (meta.focalX !== undefined && meta.focalY !== undefined && !sameFocal(item, meta)) {
				const updated = await api.updateMedia(item.id, { focalX: meta.focalX, focalY: meta.focalY });
				item = updated.item ?? updated;
				counts.metadataUpdated += 1;
			}
			const src = item.url ?? `/_emdash/api/media/file/${item.storageKey}`;
			mediaByLegacy.emdash.set(row.id, {
				id: item.id, src,
				width: item.width ?? row.width ?? undefined,
				height: item.height ?? row.height ?? undefined,
				alt: item.alt ?? alt ?? undefined,
			});
			byFilename.set(filename, item);
			counts.uploaded += 1;
		} catch (error) {
			errors.push(`media ${row.id} (${filename}): ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (errors.length) throw new Error(`media copy incomplete (${errors.length} failed):\n  ${errors.slice(0, 15).join("\n  ")}${errors.length > 15 ? `\n  … and ${errors.length - 15} more` : ""}`);
	log(`media: ${counts.uploaded} uploaded, ${counts.existing} existing, ${counts.metadataUpdated} metadata updates`);
	return { mediaByLegacy, counts };
}

async function syncTaxonomies(api, site, sourceCategories, { taxonomy, collection, locales }, log) {
	const existingDefs = await api.listTaxonomies();
	const termIds = new Map(); // `${locale}:${legacyCategoryId}` -> {slug, termId}
	const counts = { terms: 0, created: 0 };
	for (const locale of locales) {
		const map = mapCategoryTerms({ categories: sourceCategories, taxonomy, collection, locale });
		if (!map.terms.length) continue;
		let def = existingDefs.find((item) => item.name === taxonomy && item.locale === locale);
		if (!def) {
			const created = await api.createTaxonomy({
				name: taxonomy,
				label: map.label,
				labelSingular: map.labelSingular,
				hierarchical: false,
				collections: [collection],
				locale,
			});
			def = created.taxonomy ?? created;
			existingDefs.push(def);
			counts.created += 1;
		}
		let existingTerms = await api.listTerms(taxonomy, locale).catch(() => []);
		const flatten = (list) => list.flatMap((term) => [term, ...flatten(term.children ?? [])]);
		const bySlug = new Map(flatten(existingTerms).filter((term) => !term.locale || term.locale === locale).map((term) => [term.slug, term]));
		for (const category of sourceCategories) {
			const row = category.locales?.[locale] ?? category.locales?.[site.defaultLocale] ?? Object.values(category.locales ?? {})[0];
			const slug = str(row?.slug);
			const label = str(row?.title) || slug;
			if (!slug || !label) continue;
			let term = bySlug.get(slug);
			if (!term) {
				const created = await api.createTerm(taxonomy, {
					slug,
					label,
					...(str(row?.description ?? row?.summary) ? { description: str(row?.description ?? row?.summary) } : {}),
					locale,
				});
				term = created.term ?? created;
				bySlug.set(slug, term);
				counts.created += 1;
			}
			termIds.set(`${locale}:${category.id}`, { slug, termId: term.id });
			counts.terms += 1;
		}
	}
	return { termIds, counts };
}

function categorySlugFor(termIds, categoryId, locale, defaultLocale) {
	if (categoryId === null || categoryId === undefined) return null;
	return termIds.get(`${locale}:${categoryId}`)?.slug ?? termIds.get(`${defaultLocale}:${categoryId}`)?.slug ?? null;
}

async function syncMenus(api, site, log) {
	const existing = await api.listMenus();
	const byKey = new Map(existing.map((menu) => [`${menu.name}:${menu.locale ?? "en"}`, menu]));
	const navLocales = Object.keys(site.navigation.locales ?? {});
	let itemsWritten = 0;
	const touched = [];
	// Menus are keyed by (name, locale); never touch another locale's items.
	for (const locale of site.locales) {
		if (!navLocales.includes(locale)) continue;
		const queryLocale = locale;
		const menus = mapNavigation({ navigation: site.navigation, locale });
		for (const menu of menus) {
			let current = byKey.get(`${menu.name}:${locale}`);
			if (!current) {
				const body = {
					name: menu.name,
					label: menu.label,
					locale,
				};
				const created = await api.createMenu(body);
				current = created.menu ?? created;
				byKey.set(`${menu.name}:${locale}`, current);
			} else {
				try {
					await api.updateMenu(menu.name, { label: menu.label }, queryLocale);
				} catch {
					/* label update is optional; item replacement below is the contract */
				}
			}
			let currentMenu;
			try {
				currentMenu = await api.getMenu(menu.name, queryLocale);
			} catch {
				continue;
			}
			for (const item of currentMenu.items ?? []) {
				await api.deleteMenuItem(menu.name, item.id, queryLocale);
			}
			for (const item of menu.items) {
				await api.createMenuItem(menu.name, item, queryLocale);
				itemsWritten += 1;
			}
			touched.push(`${menu.name}${queryLocale ? `:${queryLocale}` : ""}(${menu.items.length})`);
		}
	}
	// Template footer columns that have no legacy equivalent are emptied so template links never remain.
	for (const name of ["footer_product", "footer_support"]) {
		const menu = byKey.get(`${name}:en`);
		if (!menu) continue;
		try {
			const current = await api.getMenu(name);
			for (const item of current.items ?? []) await api.deleteMenuItem(name, item.id);
		} catch {
			/* menu missing in a clean target is fine */
		}
	}
	return { menus: touched, items: itemsWritten };
}

async function pruneTargetExtras(api, site, allTarget, log) {
	const wanted = { pages: new Set(), posts: new Set(), products: new Set() };
	const addDoc = (collection, doc) => {
		for (const [locale, loc] of Object.entries(doc.locales ?? {})) {
			const slug = str(loc?.slug);
			if (slug) wanted[collection].add(`${locale}:${slug}`);
		}
	};
	for (const page of site.pages) addDoc("pages", page);
	for (const post of site.posts) addDoc("posts", post);
	for (const product of site.products) addDoc("products", product);
	const counts = { pages: 0, posts: 0, products: 0 };
	const deleted = [];
	for (const collection of ["pages", "posts", "products"]) {
		for (const item of allTarget[collection] ?? []) {
			const locale = item.locale ?? "en";
			const slug = str(item.slug);
			if (!slug) continue;
			if (wanted[collection].has(`${locale}:${slug}`)) continue;
			await api.deleteContent(collection, item.id);
			counts[collection] += 1;
			deleted.push(`${collection}:${slug}${locale !== "en" ? `@${locale}` : ""}`);
		}
	}
	if (deleted.length) log(`pruned target entries not in legacy: ${deleted.join(", ")}`);
	return counts;
}

async function seedTarget({ api, r2, args, site, account, log, dryRun, dashboardUrl, opsToken }) {
	// The site may be brand new with its intake brief; an import's content is not template, so
	// the first build is closed before the first writer touches the site.
	await closeFirstBuild({ dashboardUrl, opsToken, siteId: args.site });
	if (log) log(`closed first build for ${args.site}`);
	// Existing entries by locale+slug (content list is paginated; status=all includes drafts).
	const existing = {
		pages: new Map(),
		posts: new Map(),
		products: new Map(),
		site_settings: new Map(),
		collection_criteria: new Map(),
		contact_forms: new Map(),
		media_metadata: new Map(),
	};
	for (const collection of Object.keys(existing)) {
		for (const locale of site.locales) {
			let items;
			try {
				items = await api.listContent(collection, locale);
			} catch (error) {
				if (locale === site.defaultLocale) throw error;
				items = [];
			}
			for (const item of items) {
				if (item.slug) existing[collection].set(`${locale}:${item.slug}`, item);
			}
		}
	}
	const media = await uploadLegacyMedia(api, r2, args, site, account, log);
	const mediaByLegacy = media.mediaByLegacy;
	const mediaById = (id) => mediaByLegacy.emdash.get(Number(id));
	const counts = {
		media: media.counts,
		media_metadata: { created: 0, updated: 0, rows: site.media.length, kinds: { photograph: 0, render: 0, showroom: 0, construction: 0, unknown: 0 } },
		pages: { created: 0, updated: 0, published: 0, draft: 0 },
		posts: { created: 0, updated: 0, published: 0, draft: 0 },
		products: { created: 0, updated: 0, published: 0, draft: 0 },
		product_attributes: { facts: site.productAttributes?.length ?? 0, keys: new Set((site.productAttributes ?? []).map((attribute) => attribute.key)).size },
		product_gallery: { rows: site.productGallery?.length ?? 0 },
		post_category: { created: 0, terms: 0 },
		product_category: { created: 0, terms: 0 },
		collection_criteria: { created: 0, updated: 0, published: 0, draft: 0 },
		contact_forms: { created: 0, updated: 0, published: 0, draft: 0 },
		site_settings: { created: 0, updated: 0, published: 0, draft: 0 },
		menus: { menus: [], items: 0 },
		settings: { updated: false },
	};

	// --- media attributes (generic site-defined media_metadata collection: image_kind) ---
	for (const row of site.media) {
		const item = mediaByLegacy.emdash.get(row.id);
		if (!item?.id) continue;
		const imageKind = classifyImageKind(row.analysis);
		const slug = `media-${row.id}`;
		const data = mediaMetadataData(row, item.id);
		const had = existing.media_metadata.has(`${site.defaultLocale}:${slug}`);
		await syncEntry(api, {
			collection: "media_metadata",
			existing: existing.media_metadata,
			docId: slug,
			slug,
			locale: site.defaultLocale,
			data,
			status: "published",
			log,
		});
		counts.media_metadata[had ? "updated" : "created"] += 1;
		counts.media_metadata.kinds[imageKind] += 1;
	}

	const localesPresent = (doc) => {
		const available = Object.keys(doc.locales ?? {});
		return localeOrder(available, site.defaultLocale).filter((locale) => doc.locales[locale]);
	};

	// --- taxonomies ---
	const postTax = await syncTaxonomies(api, site, site.postCategories, { taxonomy: "post_category", collection: "posts", locales: site.locales }, log);
	const productTax = await syncTaxonomies(api, site, site.productCategories, { taxonomy: "product_category", collection: "products", locales: site.locales }, log);
	counts.post_category = postTax.counts;
	counts.product_category = productTax.counts;

	// --- pages ---
	for (const page of site.pages) {
		const locales = localesPresent(page);
		let primaryId = null;
		for (const locale of locales) {
			const loc = page.locales[locale];
			const slug = str(loc.slug);
			if (!slug) continue;
			const title = str(loc.title) || slug;
			const featuredImage = legacyImageFor(loc.featuredImageId ?? page.featuredImageId, mediaByLegacy, loc);
			const mediaMap = new Map();
			for (const row of mediaByLegacy.row.values()) {
				const image = mediaByLegacy.emdash.get(row.id);
				if (image) {
					const alt = site.mediaLocales[row.id]?.[locale]?.alt ?? image.alt;
					mediaMap.set(row.id, { ...image, ...(alt ? { alt } : {}) });
				}
			}
			// Per-locale image entries must resolve from the locale's media alt/text; the image field
			// uses the copied EmDash media, with alt preferred from the legacy entry locale.
			const blocks = pageContentBlocks({
				title,
				summary: loc.summary,
				sections: page.sections?.[locale] ?? [],
				body: loc.body,
				featuredImage: legacyImageFor(loc.featuredImageId ?? page.featuredImageId, mediaByLegacy, loc),
				media: mediaMap,
			});
			const data = { title, content: blocks };
			const status = entryStatus({ status: page.status, published: page.published });
			const seo = seoOf({ ...loc, canonicalUrl: page.canonicalUrl }, mediaByLegacy.emdash);
			const had = existing.pages.has(`${locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "pages",
				existing: existing.pages,
				docId: String(page.id),
				slug,
				locale,
				data,
				seo,
				status,
				translationOf: primaryId,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.pages[had ? "updated" : "created"] += 1;
			counts.pages[status] += 1;
		}
	}

	// --- posts ---
	for (const post of site.posts) {
		const locales = localesPresent(post);
		let primaryId = null;
		for (const locale of locales) {
			const loc = post.locales[locale];
			const slug = str(loc.slug);
			if (!slug) continue;
			const title = str(loc.title) || slug;
			const cover = legacyImageFor(loc.featuredImageId ?? post.featuredImageId, mediaByLegacy, loc);
			const modifiedAt = str(post.modifiedAt);
			let modifiedAtIso = null;
			if (modifiedAt) {
				const date = new Date(modifiedAt);
				if (!Number.isNaN(date.getTime())) modifiedAtIso = date.toISOString();
			}
			const data = {
				title,
				...(str(loc.summary) ? { excerpt: str(loc.summary) } : {}),
				...(cover ? { cover } : {}),
				...(str(loc.author) ? { author: str(loc.author) } : {}),
				...(modifiedAtIso ? { modified_at: modifiedAtIso } : {}),
				body: lexicalToBody(loc.body),
			};
			const status = entryStatus({ status: post.status, published: post.published });
			const seo = seoOf({ ...loc, canonicalUrl: post.canonicalUrl }, mediaByLegacy.emdash);
			const taxonomies = {};
			const categorySlug = categorySlugFor(postTax.termIds, post.categoryId, locale, site.defaultLocale);
			if (categorySlug) taxonomies.post_category = [categorySlug];
			const had = existing.posts.has(`${locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "posts",
				existing: existing.posts,
				docId: String(post.id),
				slug,
				locale,
				data,
				seo,
				status,
				taxonomies,
				translationOf: primaryId,
				publishedAt: post.publishedAt ?? post.createdAt,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.posts[had ? "updated" : "created"] += 1;
			counts.posts[status] += 1;
		}
	}

	// --- products ---
	const attributesByProduct = new Map();
	for (const attribute of site.productAttributes ?? []) {
		let list = attributesByProduct.get(attribute.productId);
		if (!list) {
			list = [];
			attributesByProduct.set(attribute.productId, list);
		}
		list.push(attribute);
	}
	const galleryByProduct = new Map();
	for (const row of site.productGallery ?? []) {
		let list = galleryByProduct.get(row.productId);
		if (!list) {
			list = [];
			galleryByProduct.set(row.productId, list);
		}
		list.push(row);
	}
	for (const product of site.products) {
		const locales = localesPresent(product);
		let primaryId = null;
		for (const locale of locales) {
			const loc = product.locales[locale];
			const slug = str(loc.slug);
			if (!slug) continue;
			const title = str(loc.title) || slug;
			const image = legacyImageFor(loc.featuredImageId ?? product.featuredImageId, mediaByLegacy, loc);
			const price = formatLegacyPrice(product.price, product.currency);
			const productFields = productFieldsForLocale(product, locale);
			const productFacts = factRowsForLocale(attributesByProduct.get(product.id) ?? [], locale, site.defaultLocale);
			const productGalleryRows = galleryByProduct.get(product.id) ?? [];
			const localeGalleryRows = productGalleryRows.some((row) => row.locale === locale)
				? productGalleryRows.filter((row) => row.locale === locale)
				: productGalleryRows;
			const galleryData = [];
			for (const relation of localeGalleryRows) {
				const mediaRow = mediaByLegacy.row.get(Number(relation.mediaId));
				const emdash = mediaByLegacy.emdash.get(Number(relation.mediaId));
				const galleryImage = imageRef(mediaRow, emdash);
				if (!galleryImage) {
					throw new Error(`product ${product.id} gallery references legacy media ${relation.mediaId} with no copied EmDash media id`);
				}
				galleryData.push({ image: galleryImage, sort_order: relation.order, path: relation.path, source_locale: relation.locale });
			}
			const data = {
				title,
				...(str(loc.summary) ? { summary: str(loc.summary) } : {}),
				...(price ? { price } : {}),
				...(productFields.priceMinor !== null ? { price_minor: Math.trunc(productFields.priceMinor) } : {}),
				...(str(productFields.currency) ? { currency: str(productFields.currency) } : {}),
				...(str(productFields.availability) ? { availability: str(productFields.availability) } : {}),
				...(image ? { image } : {}),
				...(productFacts.length ? { facts: productFacts } : {}),
				...(galleryData.length ? { gallery: galleryData } : {}),
				...(str(productFields.locationAddress) ? { location_address: str(productFields.locationAddress) } : {}),
				...(str(productFields.locationCity) ? { location_city: str(productFields.locationCity) } : {}),
				...(str(productFields.locationRegion) ? { location_region: str(productFields.locationRegion) } : {}),
				...(str(productFields.locationNeighbourhood) ? { location_neighbourhood: str(productFields.locationNeighbourhood) } : {}),
				...(str(productFields.locationPostalCode) ? { location_postal_code: str(productFields.locationPostalCode) } : {}),
				...(str(productFields.locationCountryCode) ? { location_country_code: str(productFields.locationCountryCode) } : {}),
				...(productFields.latitude !== null ? { latitude: productFields.latitude } : {}),
				...(productFields.longitude !== null ? { longitude: productFields.longitude } : {}),
				body: lexicalToBody(loc.body),
			};
			const status = entryStatus({ status: product.status, published: product.published });
			const seo = seoOf({ ...loc, canonicalUrl: product.canonicalUrl }, mediaByLegacy.emdash);
			const taxonomies = {};
			const categorySlug = categorySlugFor(productTax.termIds, product.categoryId, locale, site.defaultLocale);
			if (categorySlug) taxonomies.product_category = [categorySlug];
			const had = existing.products.has(`${locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "products",
				existing: existing.products,
				docId: String(product.id),
				slug,
				locale,
				data,
				seo,
				status,
				taxonomies,
				translationOf: primaryId,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.products[had ? "updated" : "created"] += 1;
			counts.products[status] += 1;
		}
	}

	// --- product collection criteria ---
	for (const category of site.productCategories ?? []) {
		const categoryLocales = localeOrder(Object.keys(category.locales ?? {}), site.defaultLocale);
		let primaryId = null;
		for (const locale of categoryLocales) {
			const row = category.locales?.[locale];
			const slug = str(row?.slug);
			if (!slug) continue;
			const data = categoryCriteriaData(category, locale);
			if (!Object.keys(data).length) continue;
			const featured = category.featuredImageId !== null && category.featuredImageId !== undefined
				? legacyImageFor(category.featuredImageId, mediaByLegacy, row)
				: undefined;
			if (featured) data.featured_image = featured;
			const status = categoryStatus(category);
			const had = existing.collection_criteria.has(`${locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "collection_criteria",
				existing: existing.collection_criteria,
				docId: String(category.id),
				slug,
				locale,
				data,
				status,
				translationOf: primaryId,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.collection_criteria[had ? "updated" : "created"] += 1;
			counts.collection_criteria[status] += 1;
		}
	}

	// --- contact forms (site-defined definitions; submissions arrive through /wh-events-v1) ---
	for (const form of site.contactForms ?? []) {
		const formLocales = Object.keys(form.locales ?? {}).length
			? localeOrder(Object.keys(form.locales ?? {}), site.defaultLocale)
			: [site.defaultLocale];
		let primaryId = null;
		for (const locale of formLocales) {
			const slug = form.slug;
			if (!slug) continue;
			const data = contactFormEntryData(form, locale, site.defaultLocale);
			const status = contactFormStatus(form);
			const had = existing.contact_forms.has(`${locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "contact_forms",
				existing: existing.contact_forms,
				docId: String(form.id),
				slug,
				locale,
				data,
				status,
				translationOf: primaryId,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.contact_forms[had ? "updated" : "created"] += 1;
			counts.contact_forms[status] += 1;
		}
	}

	// --- site details (all legacy settings fields; draft settings stay draft) ---
	{
		const detailRows = settingsDetailsLocales(site.settings, site.defaultLocale);
		let primaryId = null;
		for (const detail of detailRows) {
			const data = { ...detail.data };
			if (detail.logoId) {
				const logo = legacyImageFor(detail.logoId, mediaByLegacy, {});
				if (logo) data.logo = logo;
			}
			if (detail.defaultSocialImageId) {
				const socialImage = legacyImageFor(detail.defaultSocialImageId, mediaByLegacy, {});
				if (socialImage) data.default_social_image = socialImage;
			}
			const slug = "settings";
			const had = existing.site_settings.has(`${detail.locale}:${slug}`);
			const id = await syncEntry(api, {
				collection: "site_settings",
				existing: existing.site_settings,
				docId: "settings",
				slug,
				locale: detail.locale,
				data,
				status: detail.status,
				translationOf: primaryId,
				log,
			});
			if (!primaryId) primaryId = id;
			counts.site_settings[had ? "updated" : "created"] += 1;
			counts.site_settings[detail.status] += 1;
		}
	}

	// --- menus ---
	counts.menus = await syncMenus(api, site, log);

	// --- settings ---
	const mediaIdByLegacy = new Map([...mediaByLegacy.emdash].map(([legacyId, image]) => [Number(legacyId), image.id]));
	const settingsBody = mapSettings({ settings: site.settings, defaultLocale: site.defaultLocale, mediaIdByLegacy });
	if (Object.keys(settingsBody).length) {
		await api.updateSettings(settingsBody);
		counts.settings.updated = true;
	}

	if (args.prune) {
		const allTarget = {};
		for (const collection of ["pages", "posts", "products"]) {
			allTarget[collection] = await api.listContent(collection);
		}
		counts.pruned = await pruneTargetExtras(api, site, allTarget, log);
	}
	return counts;
}

// ---------------------------------------------------------------------------------------
// Main

async function main() {
	let args;
	try {
		args = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`import-legacy: ${error instanceof Error ? error.message : String(error)}`);
		console.error(usage());
		process.exit(2);
	}
	if (args.help) {
		console.log(usage());
		return;
	}

	let creds;
	try {
		creds = loadCredentials({ requireSigningKey: !args.plan && !args.dryRun, requireOps: !args.plan && !args.dryRun });
	} catch (error) {
		console.error(`import-legacy: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}

	console.log(`plan: legacy D1 ${args.legacyD1} (read-only) + R2 ${args.legacyR2} (read-only) -> ${args.site ? `EmDash site ${args.site}` : "no target site"}${args.plan ? " [plan: no writes, no target]" : args.dryRun ? " [dry-run: no writes]" : ""}`);
	console.log(`credentials: ${creds.envUsed.join(", ")}${creds.sitesToken ? "" : " (CLOUDFLARE_SITES_TOKEN not set; not needed for this import)"}`);

	const d1 = legacyD1Client(creds);
	let site;
	try {
		site = await loadLegacySite(d1, args);
	} catch (error) {
		console.error(`import-legacy: cannot read legacy D1: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
	const summary = {
		legacyD1: args.legacyD1,
		legacyR2: args.legacyR2,
		site: args.site,
		mode: args.plan ? "plan" : args.dryRun ? "dry-run" : "import",
		dryRun: args.dryRun,
		defaultLocale: site.defaultLocale,
		locales: site.locales,
		legacy: {
			pages: site.pages.length,
			posts: site.posts.length,
			products: site.products.length,
			media: site.media.length,
			postCategories: site.postCategories.length,
			productCategories: site.productCategories.length,
			settings: Object.keys(site.settings).length,
			navigationLocales: Object.keys(site.navigation.locales).length,
		},
	};
	if (args.dryRun) {
		const publishable = (doc) => Object.keys(doc.locales ?? {}).length;
		const report = buildPlanSummary(site);
		summary.planned = {
			pages: site.pages.filter(publishable).length,
			posts: site.posts.filter(publishable).length,
			products: site.products.filter(publishable).length,
			media: site.media.length,
			menus: mapNavigation({ navigation: site.navigation, locale: site.defaultLocale }).map((menu) => `${menu.name}(${menu.items.length})`),
			settings: mapSettings({ settings: site.settings, defaultLocale: site.defaultLocale, mediaIdByLegacy: new Map() }),
			settingsDetails: report.mapped.settings.detailEntries,
			categoryCriteria: report.mapped.categories.criteria.entries,
			contactForms: site.contactForms?.length ?? 0,
			pruneNonLegacyTargetEntries: args.prune,
		};
		summary.mapped = report.mapped;
		summary.dropped = report.dropped;
		summary.unmapped = report.unmapped;
		summary.platform = report.platform;
		console.log(JSON.stringify(summary, null, 2));
		return;
	}

	const r2 = legacyR2Client(creds);
	const client = targetClient({ siteId: args.site, signingJwk: creds.signingJwk });
	const api = new Api(client);
	try {
		const counts = await seedTarget({
			api,
			r2,
			args,
			site,
			account: creds,
			log: (line) => console.log(line),
			dryRun: false,
			dashboardUrl: creds.dashboardUrl,
			opsToken: creds.opsToken,
		});
		summary.counts = counts;
		console.log(`imported into ${client.base}`);
		for (const [collection, value] of Object.entries(counts)) {
			console.log(`  ${collection.padEnd(18)} ${typeof value === "object" ? JSON.stringify(value) : value}`);
		}
		console.log(JSON.stringify(summary));
	} catch (error) {
		console.error(`import-legacy: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}

if (isMain) await main();
