/**
 * Published content-v2 engine fixture for Atlas read tests.
 *
 * Every row and response here follows /home/admin/headless-platform/docs/CONTENT-V2.md exactly:
 * rows are published envelopes `{ id, slug, locale, translationGroup, data }` with the ULID in
 * `id`, the locale slug in `slug`, and only custom fields in `data`; `entries` returns
 * `{ entries, nextCursor, hasMore, locale }`; `entry` resolves one locale only and returns
 * `{ entry, locale }`; `translations` returns published variants of a group; only `site`,
 * `entries`, `entry`, `translations` exist (no `count`). It is deliberately independent of the
 * Atlas dev shim and the local projection, so the reader is proved against the contract shape.
 */

const clone = (value) => JSON.parse(JSON.stringify(value));
const encodeCursor = (offset) => Buffer.from(JSON.stringify({ v: 1, offset }), "utf8").toString("base64url");
function decodeCursor(cursor) {
	try {
		const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
		if (!parsed || parsed.v !== 1 || !Number.isInteger(parsed.offset) || parsed.offset < 0) throw new Error();
		return parsed.offset;
	} catch {
		const error = new Error("Invalid pagination cursor");
		error.status = 400;
		throw error;
	}
}

function ulid(prefix, index) {
	return (prefix + index.toString(36).toUpperCase().padStart(26 - prefix.length, "0")).slice(0, 26);
}

function listingData({ title, summary, price, sourceId, townSlug = "tulum", neighbourhood = "Aldea Zama", lat = 20.19, lng = -87.46 }) {
	return {
		title,
		summary,
		town: "Tulum",
		town_slug: townSlug,
		neighbourhood,
		lat,
		lng,
		price_from: price,
		price_to: price,
		currency: "USD",
		price_sheet_date: "2026-12-01T00:00:00.000Z",
		size_m2_min: 100,
		size_m2_max: 120,
		bedrooms_min: 2,
		bedrooms_max: 3,
		property_types: ["Condo"],
		delivery_status: "ready",
		delivery_date: "2026",
		developer: "Fixture Dev",
		freshness: "fresh",
		freshness_as_of: "2026-12-14T11:15:06Z",
		source_id: sourceId,
		updated_from_source_at: "2026-12-14T11:15:06Z",
	};
}

export function createPublishedV2Fixture() {
	const collections = { listings: [], places: [], signals: [], datasets: [] };

	const listingEn = "01EN0000000000000000000001";
	const listingEs = "01ES0000000000000000000001";
	const soloEn = "01EN0000000000000000000002";
	const soloEs = "01ES0000000000000000000003";
	collections.listings.push(
		{ id: listingEn, slug: "casa-en-slug", locale: "en", translationGroup: "grp-casa", data: listingData({ title: "Casa EN", summary: "English prose", price: 100000, sourceId: "source-casa-en" }) },
		{ id: listingEs, slug: "casa-es-slug", locale: "es", translationGroup: "grp-casa", data: listingData({ title: "Casa ES", summary: "Prosa en español", price: 100000, sourceId: "source-casa-es" }) },
		{ id: soloEn, slug: "solo-en", locale: "en", translationGroup: "grp-solo-en", data: listingData({ title: "Solo EN", summary: "Only English", price: 200000, sourceId: "source-solo-en" }) },
		{ id: soloEs, slug: "solo-es", locale: "es", translationGroup: "grp-solo-es", data: listingData({ title: "Solo ES", summary: "Solo español", price: 300000, sourceId: "source-solo-es" }) },
	);

	// 805 additional EN rows (807 EN listings total) force 9 cursor pages (> old MAX_PAGES=8).
	// 300 of them have ES translations with different ES slugs, proving translationGroup pairing
	// rather than slug/source_id matching.
	for (let i = 0; i < 805; i += 1) {
		const tag = String(i).padStart(3, "0");
		const group = `grp-bulk-${tag}`;
		collections.listings.push({
			id: ulid("01BEN", i),
			slug: `bulk-en-${tag}`,
			locale: "en",
			translationGroup: group,
			data: listingData({ title: `Bulk EN ${tag}`, summary: `Bulk English ${tag}`, price: 400000 + i, sourceId: `source-bulk-${tag}` }),
		});
		if (i < 300) {
			collections.listings.push({
				id: ulid("01BES", i),
				slug: `bulk-es-${tag}`,
				locale: "es",
				translationGroup: group,
				data: listingData({ title: `Bulk ES ${tag}`, summary: `Bulk español ${tag}`, price: 400000 + i, sourceId: `source-bulk-es-${tag}` }),
			});
		}
	}

	collections.places.push(
		{ id: ulid("01PEN", 1), slug: "tulum", locale: "en", translationGroup: "grp-place-tulum", data: { title: "Tulum", summary: "Tulum EN summary", town_slug: "tulum", facts: { town: "Tulum", town_slug: "tulum", listings: 807, priced: 807 } } },
		{ id: ulid("01PES", 1), slug: "tulum-es", locale: "es", translationGroup: "grp-place-tulum", data: { title: "Tulum ES", summary: "Resumen Tulum", town_slug: "tulum", facts: { town: "Tulum", town_slug: "tulum", listings: 808, priced: 808 } } },
	);

	collections.signals.push(
		{ id: ulid("01SEN", 1), slug: "sig-en-1", locale: "en", translationGroup: "grp-sig-1", data: { source_id: "sig-source-1", headline: "Signal EN", category: "inventory", town_slug: "tulum", listing_source_id: "source-casa-en", at: "2026-12-17T10:00:00Z" } },
		{ id: ulid("01SES", 1), slug: "sig-es-1", locale: "es", translationGroup: "grp-sig-1", data: { source_id: "sig-source-1", headline: "Signal ES", category: "inventory", town_slug: "tulum", listing_source_id: "source-casa-es", at: "2026-12-17T10:00:00Z" } },
	);

	collections.datasets.push(
		{
			id: ulid("01D", 1),
			slug: "fx",
			locale: "en",
			translationGroup: "grp-fx",
			data: {
				title: "Frozen FX",
				as_of: "2026-12-14T11:15:06Z",
				data: { base: "USD", rates: { MXN: 19.8474 }, as_of: "2026-12-14T11:15:06Z", stale: true },
			},
		},
		{
			id: ulid("01D", 2),
			slug: "poi-tulum",
			locale: "en",
			translationGroup: "grp-poi-tulum",
			data: {
				title: "POI Tulum",
				as_of: "2026-12-14T11:15:06Z",
				data: { attribution: "Fixture", points: [[-87.46, 20.19, 0, 1, "Playa"]], categories: ["beach"] },
			},
		},
	);

	const siteConfig = {
		settings: { title: "Atlas Published Fixture", tagline: "Fixture tagline", seo: { titleSeparator: "—" } },
		menus: { primary: { name: "primary", items: [{ label: "Explore", url: "/explore" }] } },
		locales: ["en", "es"],
		defaultLocale: "en",
	};

	const requests = [];
	const known = new Set(["listings", "places", "signals", "datasets"]);
	function checkCollection(collection) {
		if (typeof collection !== "string" || !/^[a-z][a-z0-9_]*$/.test(collection)) {
			const error = new Error("collection is required");
			error.status = 400;
			throw error;
		}
		if (!known.has(collection)) {
			const error = new Error(`unknown collection: ${collection}`);
			error.status = 400;
			throw error;
		}
	}
	function resolveLocale(requested) {
		if (requested === undefined || requested === null || requested === "") return siteConfig.defaultLocale;
		if (typeof requested !== "string" || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(requested.trim())) {
			const error = new Error(`invalid locale: ${JSON.stringify(requested)}`);
			error.status = 400;
			throw error;
		}
		return requested.trim().toLowerCase();
	}
	const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

	async function handle(request) {
		if (!new URL(request.url).pathname.endsWith("/wh-content-v2")) return json({ error: "not content-v2" }, 404);
		let call;
		try {
			call = await request.json();
		} catch {
			return json({ error: "invalid JSON body" }, 400);
		}
		if (!call || typeof call.fn !== "string") return json({ error: "unknown function" }, 400);
		const args = call.args && typeof call.args === "object" ? call.args : {};
		requests.push({ fn: call.fn, args: clone(args) });
		try {
			switch (call.fn) {
				case "site":
					return json(clone(siteConfig));
				case "entries": {
					checkCollection(args.collection);
					const locale = resolveLocale(args.locale);
					const limit = args.limit === undefined ? 50 : args.limit;
					if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Object.assign(new Error("limit must be an integer from 1 to 100"), { status: 400 });
					if (args.cursor !== undefined && typeof args.cursor !== "string") throw Object.assign(new Error("cursor must be a string from a previous nextCursor"), { status: 400 });
					if (args.cursor !== undefined && args.offset !== undefined) throw Object.assign(new Error("cursor and offset cannot be combined"), { status: 400 });
					if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) throw Object.assign(new Error("offset must be a non-negative integer"), { status: 400 });
					if (args.orderBy !== undefined) {
						if (!args.orderBy || typeof args.orderBy !== "object" || Array.isArray(args.orderBy) || Object.keys(args.orderBy).length > 1) throw Object.assign(new Error("orderBy takes exactly one field"), { status: 400 });
					}
					let rows = collections[args.collection].filter((row) => row.locale === locale);
					if (args.orderBy) {
						const [field, direction] = Object.entries(args.orderBy)[0];
						const factor = direction === "desc" ? -1 : 1;
						rows = [...rows].sort((left, right) => {
							const a = field === "slug" ? left.slug : field === "locale" ? left.locale : left.data[field] ?? null;
							const b = field === "slug" ? right.slug : field === "locale" ? right.locale : right.data[field] ?? null;
							if (a === b) return 0;
							if (a === null) return 1;
							if (b === null) return -1;
							return a < b ? -factor : factor;
						});
					}
					const start = args.cursor !== undefined ? decodeCursor(args.cursor) : args.offset ?? 0;
					const page = rows.slice(start, start + limit);
					const hasMore = rows.length > start + limit;
					return json({ entries: clone(page), nextCursor: hasMore ? encodeCursor(start + limit) : null, hasMore, locale });
				}
				case "entry": {
					checkCollection(args.collection);
					const locale = resolveLocale(args.locale);
					if (typeof args.slug !== "string" || !args.slug.trim()) throw Object.assign(new Error("slug is required"), { status: 400 });
					const row = collections[args.collection].find((item) => item.locale === locale && item.slug === args.slug) ?? null;
					return json({ entry: row ? clone(row) : null, locale });
				}
				case "translations": {
					checkCollection(args.collection);
					if (typeof args.id !== "string" || !args.id.trim()) throw Object.assign(new Error("id is required"), { status: 400 });
					const rows = collections[args.collection];
					let source = rows.find((row) => row.id === args.id) ?? null;
					if (!source) {
						for (const locale of [siteConfig.defaultLocale, ...siteConfig.locales]) {
							const found = rows.find((row) => row.locale === locale && row.slug === args.id);
							if (found) { source = found; break; }
						}
					}
					if (!source) return json({ translationGroup: null, translations: [] });
					const group = source.translationGroup || source.id;
					const variants = rows
						.filter((row) => (row.translationGroup || row.id) === group)
						.map((row) => ({ id: row.id, locale: row.locale, slug: row.slug }))
						.sort((a, b) => (a.locale !== b.locale ? (a.locale < b.locale ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
					return json({ translationGroup: group, translations: variants });
				}
				default:
					return json({ error: "unknown function" }, 400);
			}
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, error?.status ?? 500);
		}
	}

	return { handle, requests, collections, siteConfig, expected: { listingsEn: 807, listingsEsMerged: 808, translatedListingsEs: 302 } };
}
