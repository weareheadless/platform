import cloudflare from "@astrojs/cloudflare";
import icon from "astro-iconset";
import { defineConfig, fontProviders } from "astro/config";
import { Features } from "lightningcss";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import devContent from "./src/kit/dev-content.ts";

const kit = (file) => fileURLToPath(new URL(`./src/kit/${file}`, import.meta.url));

/**
 * The content contract this front reads, declared once in package.json. It is not a build
 * setting: every build copies it into dist/content-contract.txt, and packages/sites stores a
 * build only when that file says which contract it reads, and refuses one whose declaration is
 * not the contract the engine serves. A build with no declaration is never stored.
 */
const { contentContract, siteStandard } = JSON.parse(readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf8"));
if (typeof contentContract !== "string" || contentContract.trim() === "") {
	throw new Error("front/package.json declares no contentContract: a build must say which content contract it reads");
}
if (siteStandard !== undefined && (!Number.isInteger(siteStandard) || siteStandard < 1)) {
	throw new Error("front/package.json siteStandard must be a positive integer when declared");
}

/** Writes the build's own declarations into the build root, where packaging reads them. */
function buildDeclarations() {
	let outDir;
	return {
		name: "wh-build-declarations",
		hooks: {
			"astro:config:done": ({ config }) => {
				outDir = config.outDir;
			},
			"astro:build:done": async ({ logger }) => {
				const { rm, writeFile } = await import("node:fs/promises");
				await writeFile(new URL("content-contract.txt", outDir), `${contentContract}\n`, "utf8");
				logger.info(`content contract ${contentContract} written to dist/content-contract.txt`);
				if (siteStandard !== undefined) {
					await writeFile(new URL("site-standard.txt", outDir), `${siteStandard}\n`, "utf8");
					logger.info(`site standard ${siteStandard} written to dist/site-standard.txt`);
				} else {
					await rm(new URL("site-standard.txt", outDir), { force: true });
				}
			},
		},
	};
}

/**
 * The front's static pages, as a manifest the engine's sitemap can read.
 *
 * A site's front repository declares its source-owned public pages in `front-routes.json` at the
 * front root: `{ "version": 1, "routes": [ { "path": "/", "alternates": { "es": "/", "en": "/en/",
 * "x-default": "/" } } ] }`. A route is a page the front serves itself, not an EmDash entry; the
 * engine sitemap index links `/sitemap-front.xml` only when this file is part of the build.
 *
 * The file is copied to `/_front/front-routes.json` so the engine reads it from the site's own
 * assets at request time (env.ASSETS), never from this machine. No manifest file means no extra
 * output and an unchanged build.
 *
 * The same file may declare `collections`: the URL shape of CMS collections whose pages the front
 * serves itself, e.g. `"collections": { "places": { "en": "/towns/{slug}" } }`. The engine's
 * collection sitemaps use that declaration instead of the CMS `url_pattern`, which is the only way
 * a collection the CMS keeps unrouted can be listed. A pattern is a site-relative, unprefixed path
 * with a `{slug}` placeholder; the engine adds `/<locale>` for non-default locales.
 */
function frontRoutes() {
	const source = fileURLToPath(new URL("./front-routes.json", import.meta.url));
	const routePath = (value) => typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..");
	const COLLECTION_NAME_RE = /^[a-z][a-z0-9_]*$/;
	const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
	const PATTERN_TOKENS = new Set(["slug", "id", "year", "month", "day", "hour", "minute", "second"]);
	const collectionPattern = (value) => {
		if (!routePath(value) || (value.length > 1 && value.endsWith("/"))) return false;
		let slug = false;
		for (const match of value.matchAll(/\{([^{}]*)\}/g)) {
			if (!PATTERN_TOKENS.has(match[1])) return false;
			if (match[1] === "slug") slug = true;
		}
		return slug && !/[{}]/.test(value.replace(/\{([^{}]*)\}/g, ""));
	};
	const load = () => {
		if (!existsSync(source)) return null;
		let parsed;
		try {
			parsed = JSON.parse(readFileSync(source, "utf8"));
		} catch (error) {
			throw new Error(`front-routes.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.routes)) {
			throw new Error('front-routes.json must be an object with "version": 1 and a "routes" array');
		}
		const routes = [];
		const seen = new Set();
		for (const [index, entry] of parsed.routes.entries()) {
			if (!entry || typeof entry !== "object" || !routePath(entry.path)) {
				throw new Error(`front-routes.json route ${index} needs a site-relative "path" (no query, hash or whitespace)`);
			}
			if (seen.has(entry.path)) throw new Error(`front-routes.json lists ${entry.path} twice`);
			seen.add(entry.path);
			const route = { path: entry.path };
			if (entry.alternates !== undefined) {
				if (!entry.alternates || typeof entry.alternates !== "object" || Array.isArray(entry.alternates)) {
					throw new Error(`front-routes.json route ${entry.path} has "alternates" that is not an object`);
				}
				const alternates = {};
				for (const [lang, href] of Object.entries(entry.alternates)) {
					if (!/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i.test(lang) || !routePath(href)) {
						throw new Error(`front-routes.json route ${entry.path} has an invalid alternate ${JSON.stringify(lang)}: ${JSON.stringify(href)}`);
					}
					alternates[lang] = href;
				}
				if (Object.keys(alternates).length) route.alternates = alternates;
			}
			routes.push(route);
		}
		for (const route of routes) {
			for (const [lang, href] of Object.entries(route.alternates ?? {})) {
				if (!seen.has(href)) throw new Error(`front-routes.json route ${route.path} alternate ${lang} points at ${href}, which is not listed in routes`);
			}
		}
		const manifest = { version: 1, routes };
		if (parsed.collections !== undefined) {
			if (!parsed.collections || typeof parsed.collections !== "object" || Array.isArray(parsed.collections)) {
				throw new Error('front-routes.json "collections" must be an object of collection -> { locale: pattern }');
			}
			const collections = {};
			for (const [collection, patterns] of Object.entries(parsed.collections)) {
				if (!COLLECTION_NAME_RE.test(collection)) {
					throw new Error(`front-routes.json collections has an invalid collection name ${JSON.stringify(collection)}`);
				}
				if (!patterns || typeof patterns !== "object" || Array.isArray(patterns)) {
					throw new Error(`front-routes.json collections.${collection} must be an object of locale -> pattern`);
				}
				const declared = {};
				for (const [locale, pattern] of Object.entries(patterns)) {
					if (!LOCALE_RE.test(locale) || !collectionPattern(pattern)) {
						throw new Error(
							`front-routes.json collections.${collection} has an invalid pattern for ${JSON.stringify(locale)}: ${JSON.stringify(pattern)} (needs a site-relative path with {slug} and no locale prefix)`,
						);
					}
					declared[locale.toLowerCase()] = pattern;
				}
				if (Object.keys(declared).length === 0) {
					throw new Error(`front-routes.json collections.${collection} declares no locale`);
				}
				collections[collection] = declared;
			}
			if (Object.keys(collections).length) manifest.collections = collections;
		}
		return manifest;
	};
	const manifest = load();
	if (!manifest) return { name: "wh-front-routes", hooks: {} };
	const text = `${JSON.stringify(manifest, null, "\t")}\n`;
	let outDir;
	return {
		name: "wh-front-routes",
		hooks: {
			"astro:config:done": ({ config }) => {
				outDir = config.outDir;
			},
			"astro:build:done": async ({ logger }) => {
				const { mkdir, writeFile } = await import("node:fs/promises");
				const dir = new URL("client/_front/", outDir);
				await mkdir(dir, { recursive: true });
				await writeFile(new URL("front-routes.json", dir), text, "utf8");
				logger.info(`front routes manifest written to dist/client/_front/front-routes.json (${manifest.routes.length} routes)`);
			},
		},
	};
}

// Each design (src/designs/<id>/design.json) brings its own fonts. A font entry is a Google
// font by default; one that names "provider": "local" ships its own files in the design
// folder (variants[].src[].url is a path relative to front/) and Astro serves them hashed
// from _front, so a design is never dependent on a CDN.
const designsDir = fileURLToPath(new URL("./src/designs/", import.meta.url));
const designFonts = readdirSync(designsDir, { withFileTypes: true })
	.filter((d) => d.isDirectory() && existsSync(`${designsDir}${d.name}/design.json`))
	.flatMap((d) => JSON.parse(readFileSync(`${designsDir}${d.name}/design.json`, "utf8")).fonts ?? [])
	.map((font) => {
		const { provider, ...rest } = font;
		const resolved = provider === "local" ? fontProviders.local() : fontProviders.google();
		return { provider: resolved, fallbacks: ["sans-serif"], ...rest };
	});
const baseFonts = [
		{ provider: fontProviders.google(), name: "Inter", cssVariable: "--font-inter", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Instrument Serif", cssVariable: "--font-instrument", weights: [400], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "DM Sans", cssVariable: "--font-dm-sans", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Space Grotesk", cssVariable: "--font-space-grotesk", weights: [400, 500, 600, 700], fallbacks: ["sans-serif"] },
		{ provider: fontProviders.google(), name: "Fraunces", cssVariable: "--font-fraunces", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
		{ provider: fontProviders.google(), name: "Playfair Display", cssVariable: "--font-playfair", weights: [400, 600], styles: ["normal", "italic"], fallbacks: ["serif"] },
];

/**
 * The public site: the owner's pages. Built once per front version and never rebuilt by an
 * engine release. It reads content only through the engine's content contract: "emdash" and
 * "emdash/ui" resolve to the front's own kit (src/kit), not to EmDash.
 */
export default defineConfig({
	output: "server",
	adapter: cloudflare({ imageService: "passthrough" }),
	build: { assets: "_front", inlineStylesheets: "always" },
	image: { layout: "constrained", responsiveStyles: true },
	vite: {
		// The build's declared content contract (package.json), compiled into the kit so the
		// front calls /wh-content-v1 or /wh-content-v2 accordingly.
		define: { __WH_CONTENT_CONTRACT__: JSON.stringify(contentContract) },
		resolve: {
			alias: [
				{ find: /^emdash$/, replacement: kit("emdash.ts") },
				{ find: /^emdash\/ui$/, replacement: kit("ui.ts") },
				{ find: /^emdash\/page$/, replacement: kit("page.ts") },
			],
		},
		css: { lightningcss: { exclude: Features.LightDark } },
		ssr: { optimizeDeps: { include: ["astro-iconset/components"] } },
	},
	integrations: [
		// The build's own declarations: content contract, and site standard when declared (package.json → dist).
		buildDeclarations(),
		// The front's own static pages, when its repository declares front-routes.json.
		frontRoutes(),
		// Development only: answers the content contract from the workspace's review snapshot
		// (WH_REVIEW_SNAPSHOT). A no-op unless `astro dev`, so no build contains a reader.
		devContent(contentContract),
		icon({
			// Only ship the Phosphor icons actually referenced in templates,
			// not the full @iconify-json/ph set (which adds megabytes to the
			// deployed worker bundle).
			include: {
				ph: [
					"arrow-right",
					"bell-simple",
					"buildings",
					"chart-bar",
					"chat-circle",
					"check",
					"check-circle",
					"clock",
					"cloud",
					"code",
					"currency-dollar",
					"envelope",
					"file-text",
					"gauge",
					"globe",
					"heart",
					"leaf",
					"lifebuoy",
					"lightning",
					"list",
					"lock",
					"map-pin",
					"pause",
					"phone",
					"play",
					"plug",
					"plus",
					"shield-check",
					"sparkle",
					"star",
					"sun",
					"thermometer-simple",
					"trend-up",
					"users-three",
					"x",
				],
			},
		}),
	],
	fonts: [...baseFonts, ...designFonts].filter((font, index, all) => all.findIndex((other) => other.cssVariable === font.cssVariable) === index),
	devToolbar: { enabled: false },
});
