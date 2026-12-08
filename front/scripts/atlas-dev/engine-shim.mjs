/**
 * Local-only stand-in for the engine, for previewing the Atlas design against a deployed
 * site's content without touching that site.
 *
 * The front calls the engine in process (`globalThis[Symbol.for("weareheadless:engine")]`);
 * in production the composed Worker puts EmDash there. For `astro dev` this shim answers the
 * same two contracts (content v1 and v2) from the site's own REST API, read with a
 * pipeline token, and overlays what applying the design's pack would write (theme, site
 * identity, menus) plus the map data the pipeline delivers as `datasets` entries. Nothing
 * here is part of a build: `atlas.dev.config.mjs` is only passed to `astro dev`.
 *
 * Read-only: the shim issues GETs, never a write.
 */
const ENGINE = Symbol.for("weareheadless:engine");

/**
 * `poiLayers` and `marineFixture` are read by the dev plugin and passed in, so this module
 * runs in the built worker without filesystem access.
 */
export function createShim({ site, token, pack, poiLayers = [], marineFixture = null, localUpdatesFixture = null, title, tagline }) {
	const base = site.replace(/\/+$/, "");
	const headers = {
		authorization: `Bearer ${token}`,
		"x-emdash-request": "1",
		accept: "application/json",
		"user-agent": "atlas-dev-shim",
	};

	async function api(path) {
		const response = await fetch(`${base}${path}`, { headers });
		const text = await response.text();
		let body = null;
		try {
			body = text ? JSON.parse(text) : null;
		} catch {
			body = null;
		}
		return { status: response.status, body };
	}

	const lists = new Map();
	async function list(collection, { locale, limit = 100, page = 1, where, orderBy } = {}) {
		const query = new URLSearchParams();
		query.set("limit", String(limit));
		query.set("page", String(page));
		if (locale) query.set("locale", locale);
		if (where && Object.keys(where).length) {
			const filters = {};
			for (const [field, value] of Object.entries(where)) {
				filters[field] = Array.isArray(value) ? { in: value } : value;
			}
			query.set("fieldFilters", JSON.stringify(filters));
		}
		const [field, direction] = Object.entries(orderBy ?? {})[0] ?? [];
		if (field) {
			query.set("orderBy", field);
			query.set("order", direction === "desc" ? "desc" : "asc");
		}
		const key = `${collection}?${query}`;
		if (!lists.has(key)) {
			lists.set(
				key,
				api(`/_emdash/api/content/${collection}?${query}`).then(({ status, body }) => {
					if (status !== 200 || !body?.success) throw new Error(`content ${collection}: ${status} ${JSON.stringify(body)?.slice(0, 200)}`);
					return { items: body.data.items ?? [], total: body.data.total ?? 0 };
				}),
			);
		}
		return lists.get(key);
	}

	async function entry(collection, slug, locale) {
		const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
		const { status, body } = await api(`/_emdash/api/content/${collection}/${encodeURIComponent(slug)}${query}`);
		if (status !== 200 || !body?.success) return null;
		return body.data.item ?? null;
	}

	/** Every published variant of a slug, for hreflang and locale fallback. */
	async function translations(collection, slug) {
		const found = await Promise.all(["en", "es"].map((locale) => entry(collection, slug, locale)));
		return found
			.filter(Boolean)
			.map((item) => ({ locale: item.locale ?? "en", slug: item.slug, id: item.id }));
	}

	const poi = poiLayers;

	function datasets(locale) {
		const rows = [];
		if (poi) {
			for (const layer of poi) {
				rows.push({
					id: `poi-${layer.town_slug}`,
					type: "datasets",
					slug: `poi-${layer.town_slug}`,
					status: "published",
					locale: "en",
					data: {
						title: `Points of interest · ${layer.town}`,
						summary: layer.attribution,
						data: layer,
						as_of: layer.as_of,
					},
				});
			}
		}
		if (marineFixture) {
			const marine = { ...marineFixture, as_of: new Date().toISOString() };
			rows.push({
				id: "marine",
				type: "datasets",
				slug: "marine",
				status: "published",
				locale: "en",
				data: { title: "Marine conditions", summary: marine.attribution, data: marine, as_of: marine.as_of },
			});
		}
		if (localUpdatesFixture) rows.push({
			id: "local-updates", type: "datasets", slug: "local-updates", status: "published", locale: "en",
			data: { title: "Local research sample", data: localUpdatesFixture, as_of: localUpdatesFixture.as_of },
		});
		return rows;
	}

	/** Merge the synthetic map datasets into whatever the site publishes. */
	async function entriesOf(collection, options) {
		if (collection !== "datasets") return list(collection, options);
		const page = options.page ?? 1;
		const limit = options.limit ?? 100;
		if (page > 1) return { items: [], total: 0 };
		const live = await list(collection, { ...options, limit: 100 });
		const liveSlugs = new Set(live.items.map((item) => item.slug ?? item.id));
		const synthetic = datasets(options.locale).filter((item) => !liveSlugs.has(item.slug));
		const items = [...live.items, ...synthetic].filter((item) => {
			if (!options.where) return true;
			return Object.entries(options.where).every(([field, value]) => {
				const actual = field === "slug" ? item.slug : item.data?.[field];
				if (Array.isArray(value)) return value.includes(actual);
				if (value && typeof value === "object") {
					if ("gte" in value && !(actual >= value.gte)) return false;
					if ("lte" in value && !(actual <= value.lte)) return false;
					return true;
				}
				return actual === value;
			});
		});
		return { items, total: items.length };
	}

	/** Settings and menus: what the pack would write when the design is applied. */
	function siteAnswer(locale) {
		return {
			settings: {
				title: title ?? process.env.WH_DEV_TITLE ?? pack.title ?? "Atlas",
				tagline: tagline ?? process.env.WH_DEV_TAGLINE ?? pack.tagline ?? "",
				seo: { titleSeparator: "—" },
			},
			menus: Object.fromEntries((pack.menus ?? []).map((menu) => [menu.name, menu])),
			locale: locale ?? null,
		};
	}

	const themeEntry = {
		id: "theme-site",
		data: { design: "atlas", motion: "calm", ...(pack.theme ?? {}) },
	};

	async function v1(call) {
		if (call.fn === "site") return siteAnswer();
		if (call.fn === "entries") {
			const { items } = await list(call.args.collection, { limit: call.args.limit ?? 100, orderBy: { publishedAt: call.args.order ?? "desc" } });
			return { entries: items.map(plain) };
		}
		if (call.fn === "entry") {
			const { collection, slug } = call.args;
			if (collection === "theme") return { entry: themeEntry };
			if (collection === "code") return { entry: null };
			const item = await entry(collection, slug, "en");
			return { entry: item ? plain(item) : null };
		}
		return { error: "unknown function" };
	}

	async function v2(call) {
		const args = call.args ?? {};
		if (call.fn === "site") return siteAnswer(args.locale);
		if (call.fn === "count") {
			const { total } = await entriesOf(args.collection, { locale: args.locale, where: args.where, limit: 1 });
			return { count: total, locale: args.locale ?? null };
		}
		if (call.fn === "entries") {
			const page = args.cursor ? Number(String(args.cursor).replace(/^p:/, "")) || 1 : 1;
			const limit = Math.min(Math.max(args.limit ?? 50, 1), 100);
			const { items, total } = await entriesOf(args.collection, { locale: args.locale, where: args.where, orderBy: args.orderBy, limit, page });
			const next = page * limit < total ? `p:${page + 1}` : null;
			return { entries: items.map(plain), nextCursor: next, locale: args.locale ?? null };
		}
		if (call.fn === "entry") {
			const { collection, slug, locale } = args;
			if (collection === "theme") return { entry: themeEntry, fallbackLocale: null, translations: [{ locale: "en", slug }] };
			if (collection === "code") return { entry: null, fallbackLocale: null, translations: [] };
			if (collection === "datasets" && slug.startsWith("poi-")) {
				const row = datasets().find((item) => item.slug === slug);
				return row ? { entry: plain(row), fallbackLocale: null, translations: [{ locale: "en", slug }] } : { entry: null, fallbackLocale: null, translations: [] };
			}
			const first = await entry(collection, slug, locale ?? "en");
			const fallback = first ? null : locale && locale !== "en" ? await entry(collection, slug, "en") : null;
			const found = first ?? fallback;
			const variants = found ? await translations(collection, slug) : [];
			return {
				entry: found ? plain(found) : null,
				fallbackLocale: !first && fallback ? "en" : null,
				translations: variants.map(({ locale: l, slug: s }) => ({ locale: l, slug: s })),
			};
		}
		return { error: "unknown function" };
	}

	async function handle(request) {
		const call = await request.json();
		const body = call.fn && ["site", "entry", "entries", "count"].includes(call.fn)
			? await (new URL(request.url).pathname.endsWith("v2") ? v2(call) : v1(call))
			: { error: "unknown function" };
		return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	}

	return { handle, base };
}

function plain(item) {
	return { id: item.slug ?? item.id, data: JSON.parse(JSON.stringify(item.data)) };
}

export function installShim(shim) {
	globalThis[ENGINE] = shim.handle;
}

export { ENGINE };
