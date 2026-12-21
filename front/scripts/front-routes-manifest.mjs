/**
 * Validation for `front-routes.json`, the front build's declaration of its own public pages and
 * the URL shapes of CMS collections it serves itself.
 *
 * Kept out of `astro.config.mjs` so the rules can be unit tested without an Astro build. The
 * manifest is copied to `/dist/client/_front/front-routes.json`; the engine reads it at request
 * time. A collection may also declare `require`: field slugs that must be non-null for a row's
 * URL to exist (the engine applies the same rule to its collection sitemaps; the front must apply
 * it to its own routes). A `require` declaration is checked at build time against the front kit's
 * collection-field lookup (`src/kit/collection-fields.json`), so a tenant front repository needs
 * no sibling platform `site/seed/` checkout.
 */
const COLLECTION_NAME_RE = /^[a-z][a-z0-9_]*$/;
const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const FIELD_SLUG_RE = /^[a-z][a-z0-9_]*$/;
const PATTERN_TOKENS = new Set(["slug", "id", "year", "month", "day", "hour", "minute", "second"]);

const routePath = (value) =>
	typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..");

const collectionPattern = (value) => {
	if (!routePath(value) || (value.length > 1 && value.endsWith("/"))) return false;
	let slug = false;
	for (const match of value.matchAll(/\{([^{}]*)\}/g)) {
		if (!PATTERN_TOKENS.has(match[1])) return false;
		if (match[1] === "slug") slug = true;
	}
	return slug && !/[{}]/.test(value.replace(/\{([^{}]*)\}/g, ""));
};

function schemaFields(schema, collection) {
	if (!schema || typeof schema !== "object") return null;
	// The front kit's collection-fields.json: `collections` maps each collection to its field slugs.
	const declared = schema.collections;
	if (declared && typeof declared === "object" && !Array.isArray(declared)) {
		const fields = declared[collection];
		if (!Array.isArray(fields)) return null;
		return new Set(fields.filter((slug) => typeof slug === "string"));
	}
	// Also accept the platform seed shape directly in unit tests and older callers.
	if (Array.isArray(declared)) {
		const entry = declared.find((item) => item && typeof item === "object" && item.slug === collection);
		if (!entry || !Array.isArray(entry.fields)) return null;
		return new Set(entry.fields.map((field) => field?.slug).filter((slug) => typeof slug === "string"));
	}
	return null;
}

/**
 * Parse and validate the manifest object. `schema` is the front kit's `collection-fields.json`
 * document (or a getter returning it); the getter is called only when a collection declares
 * `require`.
 */
export function parseFrontRoutesManifest(parsed, { schema } = {}) {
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
			throw new Error('front-routes.json "collections" must be an object of collection -> { locale: pattern, require?: [field] }');
		}
		let schemaDocument;
		let haveSchema = false;
		const requiredFields = (collection, declared) => {
			const hasRequire = Object.prototype.hasOwnProperty.call(declared, "require");
			if (!hasRequire) return undefined;
			const raw = declared.require;
			if (!Array.isArray(raw)) {
				throw new Error(`front-routes.json collections.${collection}.require must be an array of field slugs`);
			}
			for (const field of raw) {
				if (typeof field !== "string" || !FIELD_SLUG_RE.test(field)) {
					throw new Error(`front-routes.json collections.${collection}.require has an invalid field slug ${JSON.stringify(field)}`);
				}
			}
			if (!haveSchema) {
				schemaDocument = typeof schema === "function" ? schema() : schema;
				haveSchema = true;
			}
			const fields = schemaFields(schemaDocument, collection);
			if (!fields) {
				throw new Error(
					`front-routes.json collections.${collection}.require needs the ${JSON.stringify(collection)} collection in src/kit/collection-fields.json, which is not declared`,
				);
			}
			for (const field of raw) {
				if (!fields.has(field)) {
					throw new Error(
						`front-routes.json collections.${collection}.require names ${JSON.stringify(field)}, which is not a field of the ${collection} collection in src/kit/collection-fields.json`,
					);
				}
			}
			return [...raw];
		};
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
				if (locale === "require") continue;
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
			const require = requiredFields(collection, patterns);
			if (require !== undefined) declared.require = require;
			collections[collection] = declared;
		}
		if (Object.keys(collections).length) manifest.collections = collections;
	}
	return manifest;
}
