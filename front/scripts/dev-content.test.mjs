/**
 * The snapshot development reader for content-v2, unit tested.
 *
 * `front/src/kit/dev-content.ts` builds `virtual:wh-review-content` for `astro dev` from a
 * review snapshot. A front built for content-v2 reads the same calls and shapes as
 * `site/src/pages/wh-content-v2.ts`; these tests load the generated module and call it in
 * process, including the content-v1 shapes that must not change.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import devContent from "../src/kit/dev-content.ts";

const ENV_KEYS = ["WH_REVIEW_SNAPSHOT", "WH_PLATFORM_CONTENT_URL", "WH_PLATFORM_SITE_ID", "WH_PLATFORM_SITE_REPO"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
	for (const key of ENV_KEYS) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

async function loadSnapshotReader(snapshot, contract) {
	const dir = mkdtempSync(join(tmpdir(), "wh-dev-content-"));
	const file = join(dir, "snapshot.json");
	try {
		writeFileSync(file, JSON.stringify(snapshot), "utf8");
		for (const key of ENV_KEYS) delete process.env[key];
		process.env.WH_REVIEW_SNAPSHOT = file;
		let config;
		devContent(contract).hooks["astro:config:setup"]({
			command: "dev",
			updateConfig(next) {
				config = next;
			},
			logger: { info() {} },
		});
		const source = config.vite.plugins.find((plugin) => plugin.name === "wh-dev-content:virtual").load("\0virtual:wh-review-content");
		const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
		return module.default;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function call(engine, fn, args = {}) {
	const response = await engine(
		new Request("https://engine.internal/wh-content-v2", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ fn, args }),
		}),
	);
	return { status: response.status, body: await response.json() };
}

const product = (id, slug, locale, group, status, data) => ({
	id,
	slug,
	locale,
	translation_group: group,
	status,
	data: { slug, published_at: "2026-01-01T00:00:00.000Z", ...data },
});

function v2Snapshot() {
	return {
		settings: { title: "Bilingual Site", tagline: "Two languages", locales: ["en", "es"], default_locale: "en" },
		menus: {
			primary: { name: "primary", label: "Primary", items: [{ id: "m1", label: "Home", url: "/" }] },
			footer: { name: "footer", label: "Footer", items: [{ id: "f1", label: "Contact", url: "/contact" }] },
		},
		entries: {
			products: [
				product("pr_en_aloha", "aloha-set", "en", "grp_aloha", "published", {
					title: "Aloha Set",
					price_minor: 10000,
					availability: "ready",
					location_city: "tulum",
					published_at: "2026-01-03T00:00:00.000Z",
				}),
				product("pr_en_reef", "reef-set", "en", "grp_reef", "published", {
					title: "Reef Set",
					price_minor: 20000,
					availability: "ready",
					location_city: "playa",
					published_at: "2026-01-04T00:00:00.000Z",
				}),
				product("pr_en_sunset", "sunset-set", "en", "grp_sunset", "published", {
					title: "Sunset Set",
					price_minor: 15000,
					availability: "preorder",
					location_city: "tulum",
					published_at: "2026-01-05T00:00:00.000Z",
				}),
				product("pr_en_draft_sib", "draft-sibling", "en", "grp_draft", "published", {
					title: "Draft sibling EN",
					price_minor: 5000,
					availability: "presale",
					location_city: "tulum",
					published_at: "2026-01-06T00:00:00.000Z",
				}),
				product("pr_en_draft_only", "draft-only", "en", "grp_draftonly", "draft", {
					title: "Draft only EN",
					price_minor: 1000,
					availability: "ready",
					location_city: "playa",
					published_at: "2026-01-07T00:00:00.000Z",
				}),
				product("pr_es_aloha", "aloha-set", "es", "grp_aloha", "published", {
					title: "Conjunto Aloha",
					price_minor: 10000,
					availability: "ready",
					location_city: "tulum",
					published_at: "2026-01-02T00:00:00.000Z",
				}),
				product("pr_es_reef", "reef-set", "es", "grp_reef", "published", {
					title: "Conjunto Arrecife",
					price_minor: 20000,
					availability: "ready",
					location_city: "playa",
					published_at: "2026-01-01T00:00:00.000Z",
				}),
				// Same price as Aloha: ordering falls back to the row id, so cursor paging is total.
				product("pr_es_sunset", "sunset-set", "es", "grp_sunset", "published", {
					title: "Conjunto Atardecer",
					price_minor: 10000,
					availability: "preorder",
					location_city: "tulum",
					published_at: "2026-01-02T00:00:00.000Z",
				}),
				product("pr_es_draft_sib", "draft-sibling", "es", "grp_draft", "draft", {
					title: "Draft sibling ES",
					price_minor: 5000,
					availability: "presale",
					location_city: "tulum",
					published_at: "2026-01-06T00:00:00.000Z",
				}),
				product("pr_es_draft_only", "draft-only", "es", "grp_draftonly", "draft", {
					title: "Draft only ES",
					price_minor: 1000,
					availability: "ready",
					location_city: "playa",
					published_at: "2026-01-07T00:00:00.000Z",
				}),
			],
			// The v1 review snapshot shape: no locale/status/group fields. Locale defaults to the site.
			pages: [
				{
					id: "pg_home",
					data: { slug: "home", title: "Home", published_at: "2026-01-01T00:00:00.000Z" },
				},
			],
		},
	};
}

describe("the content-v2 development snapshot reader", () => {
	it("answers site with settings, named menus and the site's locales", async () => {
		const engine = await loadSnapshotReader(v2Snapshot(), "content-v2");
		const all = await call(engine, "site", { menus: "all" });
		assert.equal(all.status, 200);
		assert.deepEqual(Object.keys(all.body.settings), ["title", "tagline", "locales", "default_locale"]);
		assert.deepEqual(all.body.locales, ["en", "es"]);
		assert.equal(all.body.defaultLocale, "en");
		assert.deepEqual(Object.keys(all.body.menus), ["primary", "footer"]);
		assert.equal(all.body.menus.primary.items[0].url, "/");

		const one = await call(engine, "site", { menus: ["primary"] });
		assert.deepEqual(Object.keys(one.body.menus), ["primary"]);
	});

	it("parses locale configuration with the content-v2/wh-content-v2 rules", async () => {
		const withConfig = async (settings) => {
			const engine = await loadSnapshotReader({ settings, menus: {}, entries: {} }, "content-v2");
			return (await call(engine, "site", { menus: [] })).body;
		};
		const defaults = await withConfig({});
		assert.deepEqual(defaults.locales, ["en"]);
		assert.equal(defaults.defaultLocale, "en");

		const jsonText = await withConfig({ locales: '["es","en","es","bad!"]', default_locale: "es" });
		assert.deepEqual(jsonText.locales, ["es", "en"]);
		assert.equal(jsonText.defaultLocale, "es");

		const unlistedDefault = await withConfig({ locales: ["es"], default_locale: "fr" });
		assert.deepEqual(unlistedDefault.locales, ["fr", "es"]);
		assert.equal(unlistedDefault.defaultLocale, "fr");

		const missingDefault = await withConfig({ locales: ["fr"] });
		assert.deepEqual(missingDefault.locales, ["fr"]);
		assert.equal(missingDefault.defaultLocale, "fr");

		const explicitOnly = await withConfig({ default_locale: "pt-br" });
		assert.deepEqual(explicitOnly.locales, ["pt-br"]);
		assert.equal(explicitOnly.defaultLocale, "pt-br");
	});

	it("resolves an omitted locale to the site's own default locale, never mixing rows", async () => {
		const snapshot = v2Snapshot();
		snapshot.settings.default_locale = "es";
		const engine = await loadSnapshotReader(snapshot, "content-v2");
		const page = await call(engine, "entries", { collection: "products", orderBy: { price_minor: "asc" }, limit: 10 });
		assert.equal(page.status, 200);
		assert.equal(page.body.locale, "es");
		assert.deepEqual(page.body.entries.map((entry) => entry.locale), ["es", "es", "es"]);
		assert.deepEqual(
			page.body.entries.map((entry) => entry.data.title),
			["Conjunto Aloha", "Conjunto Atardecer", "Conjunto Arrecife"],
		);
		const explicitEn = await call(engine, "entries", { collection: "products", locale: "en", limit: 1 });
		assert.equal(explicitEn.body.locale, "en");
		assert.ok(explicitEn.body.entries.every((entry) => entry.locale === "en"));

		const allEn = await call(engine, "entries", { collection: "products", locale: "en", limit: 10 });
		assert.deepEqual(
			allEn.body.entries.map((entry) => entry.slug),
			["draft-sibling", "sunset-set", "reef-set", "aloha-set"],
			"default order: createdAt (snapshot published_at fallback) desc, id desc, drafts excluded",
		);
	});

	it("filters indexed fields, orders and pages with a stable cursor over the locale's entries", async () => {
		const engine = await loadSnapshotReader(v2Snapshot(), "content-v2");

		// ES all published rows: Aloha and Sunset tie at 10000, ordered by id asc; Reef at 20000.
		const first = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "asc" },
			limit: 1,
		});
		assert.equal(first.status, 200);
		assert.equal(first.body.locale, "es");
		assert.equal(first.body.hasMore, true);
		assert.equal(typeof first.body.nextCursor, "string");
		assert.deepEqual(first.body.entries.map((entry) => entry.id), ["pr_es_aloha"]);

		const second = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "asc" },
			limit: 1,
			cursor: first.body.nextCursor,
		});
		assert.deepEqual(second.body.entries.map((entry) => entry.id), ["pr_es_sunset"]);
		assert.equal(second.body.hasMore, true);

		const again = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "asc" },
			limit: 1,
			cursor: first.body.nextCursor,
		});
		assert.deepEqual(again.body, second.body, "asking with the same cursor later is stable");

		const third = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "asc" },
			limit: 1,
			cursor: second.body.nextCursor,
		});
		assert.deepEqual(third.body.entries.map((entry) => entry.id), ["pr_es_reef"]);
		assert.equal(third.body.hasMore, false);
		assert.equal(third.body.nextCursor, null);

		const all = await call(engine, "entries", { collection: "products", locale: "es", orderBy: { price_minor: "asc" }, limit: 10 });
		assert.deepEqual(all.body.entries.map((entry) => entry.id), ["pr_es_aloha", "pr_es_sunset", "pr_es_reef"]);
		assert.equal(all.body.hasMore, false);

		const offset = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "asc" },
			limit: 1,
			offset: 1,
		});
		assert.deepEqual(offset.body.entries.map((entry) => entry.id), ["pr_es_sunset"]);

		const descending = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "desc" },
			limit: 1,
		});
		assert.deepEqual(descending.body.entries.map((entry) => entry.id), ["pr_es_reef"]);
		const descendingTie = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			orderBy: { price_minor: "desc" },
			limit: 2,
			cursor: descending.body.nextCursor,
		});
		assert.deepEqual(descendingTie.body.entries.map((entry) => entry.id), ["pr_es_sunset", "pr_es_aloha"]);

		// where: equality, range, IN; drafts never qualify.
		const readyTulum = await call(engine, "entries", {
			collection: "products",
			locale: "en",
			where: { availability: "ready", location_city: "tulum" },
			limit: 10,
		});
		assert.deepEqual(readyTulum.body.entries.map((entry) => entry.id), ["pr_en_aloha"]);

		const ranged = await call(engine, "entries", {
			collection: "products",
			locale: "es",
			where: { price_minor: { gte: 10000, lt: 20000 } },
			orderBy: { price_minor: "asc" },
			limit: 10,
		});
		assert.deepEqual(ranged.body.entries.map((entry) => entry.id), ["pr_es_aloha", "pr_es_sunset"]);

		const presale = await call(engine, "entries", {
			collection: "products",
			locale: "en",
			where: { availability: ["preorder"] },
			limit: 10,
		});
		assert.deepEqual(presale.body.entries.map((entry) => entry.id), ["pr_en_sunset"]);

		const missingCollection = await call(engine, "entries", { collection: "faqs", limit: 10 });
		assert.equal(missingCollection.status, 200);
		assert.deepEqual(missingCollection.body, { entries: [], nextCursor: null, hasMore: false, locale: "en" });
	});

	it("rejects invalid entries arguments with the contract's 400 error shape", async () => {
		const engine = await loadSnapshotReader(v2Snapshot(), "content-v2");
		const bad = async (args) => {
			const answer = await call(engine, "entries", args);
			assert.equal(answer.status, 400, JSON.stringify(args));
			assert.equal(typeof answer.body.error, "string");
			assert.ok(answer.body.error.length > 0);
		};
		await bad({});
		await bad({ collection: "Bad-Name" });
		await bad({ collection: "products", limit: 0 });
		await bad({ collection: "products", limit: 101 });
		await bad({ collection: "products", limit: 1.5 });
		await bad({ collection: "products", offset: -1 });
		await bad({ collection: "products", orderBy: { price_minor: "up" } });
		await bad({ collection: "products", orderBy: { price_minor: "asc", availability: "asc" } });
		await bad({ collection: "products", orderBy: { "1bad": "asc" } });
		await bad({ collection: "products", where: "ready" });
		await bad({ collection: "products", where: { availability: [] } });
		await bad({ collection: "products", where: { price_minor: { between: [1, 2] } } });
		await bad({ collection: "products", where: { price_minor: { gte: true } } });
		await bad({ collection: "products", where: { price_minor: {} } });
		await bad({ collection: "products", where: { "bad-field": "x" } });
		await bad({ collection: "products", cursor: "not-a-cursor" });
		await bad({ collection: "products", cursor: "not-a-cursor", offset: 0 });
		await bad({ collection: "products", locale: "not a locale" });
		const unknown = await call(engine, "nope");
		assert.equal(unknown.status, 400);
	});

	it("answers entry with the v2 envelope, scoped to one locale and published only", async () => {
		const engine = await loadSnapshotReader(v2Snapshot(), "content-v2");

		const en = await call(engine, "entry", { collection: "products", slug: "aloha-set" });
		assert.equal(en.status, 200);
		assert.equal(en.body.locale, "en");
		assert.deepEqual(Object.keys(en.body.entry), ["id", "slug", "locale", "translationGroup", "data"]);
		assert.equal(en.body.entry.id, "pr_en_aloha");
		assert.equal(en.body.entry.slug, "aloha-set");
		assert.equal(en.body.entry.locale, "en");
		assert.equal(en.body.entry.translationGroup, "grp_aloha");
		assert.equal(en.body.entry.data.title, "Aloha Set");
		assert.equal(en.body.entry.data.slug, "aloha-set");

		const es = await call(engine, "entry", { collection: "products", slug: "aloha-set", locale: "es" });
		assert.equal(es.body.entry.id, "pr_es_aloha");
		assert.equal(es.body.entry.locale, "es");
		assert.equal(es.body.entry.translationGroup, "grp_aloha");
		assert.equal(es.body.entry.data.title, "Conjunto Aloha");

		assert.deepEqual(await call(engine, "entry", { collection: "products", slug: "aloha-set", locale: "fr" }), {
			status: 200,
			body: { entry: null, locale: "fr" },
		});
		assert.equal((await call(engine, "entry", { collection: "products", slug: "draft-only", locale: "en" })).body.entry, null);
		assert.equal((await call(engine, "entry", { collection: "products", slug: "draft-sibling", locale: "es" })).body.entry, null);
		assert.equal((await call(engine, "entry", { collection: "products", slug: "draft-sibling", locale: "en" })).body.entry.id, "pr_en_draft_sib");
		assert.equal((await call(engine, "entry", { collection: "products", slug: "missing", locale: "en" })).body.entry, null);

		// A v1-shaped snapshot entry has no locale/group: default locale and its own id are used.
		const home = await call(engine, "entry", { collection: "pages", slug: "home" });
		assert.equal(home.body.entry.locale, "en");
		assert.equal(home.body.entry.translationGroup, "pg_home");
		assert.equal(home.body.entry.data.title, "Home");
	});

	it("answers published-only translations for a group, by row id or slug", async () => {
		const engine = await loadSnapshotReader(v2Snapshot(), "content-v2");

		const expected = [
			{ id: "pr_en_aloha", locale: "en", slug: "aloha-set" },
			{ id: "pr_es_aloha", locale: "es", slug: "aloha-set" },
		];
		const byId = await call(engine, "translations", { collection: "products", id: "pr_en_aloha" });
		assert.equal(byId.status, 200);
		assert.deepEqual(byId.body, { translationGroup: "grp_aloha", translations: expected });
		const bySlug = await call(engine, "translations", { collection: "products", id: "aloha-set" });
		assert.deepEqual(bySlug.body, { translationGroup: "grp_aloha", translations: expected });

		// EN published, ES draft: the draft is neither served nor listed, and a draft id is no source.
		assert.deepEqual((await call(engine, "translations", { collection: "products", id: "pr_en_draft_sib" })).body, {
			translationGroup: "grp_draft",
			translations: [{ id: "pr_en_draft_sib", locale: "en", slug: "draft-sibling" }],
		});
		assert.deepEqual((await call(engine, "translations", { collection: "products", id: "pr_es_draft_sib" })).body, {
			translationGroup: null,
			translations: [],
		});
		assert.deepEqual((await call(engine, "translations", { collection: "products", id: "pr_en_draft_only" })).body, {
			translationGroup: null,
			translations: [],
		});
		assert.deepEqual((await call(engine, "translations", { collection: "products", id: "no-such-entry" })).body, {
			translationGroup: null,
			translations: [],
		});

		const bad = await call(engine, "translations", { collection: "products", id: "" });
		assert.equal(bad.status, 400);
	});

	it("leaves content-v1 snapshot answers exactly as they were", async () => {
		const engine = await loadSnapshotReader(
			{
				settings: { title: "Standalone Check" },
				menus: { primary: { name: "primary", label: "Primary", items: [{ id: "m1", label: "Home", url: "/" }] } },
				entries: {
					pages: [
						{
							id: "pg_home",
							data: {
								slug: "home",
								title: "Standalone home",
								published_at: "2026-01-01T00:00:00.000Z",
							},
						},
						{ id: "pg_posts", data: { slug: "posts", title: "Posts", published_at: "2026-02-01T00:00:00.000Z" } },
					],
				},
			},
			"content-v1",
		);

		const site = await call(engine, "site", { menus: "all" });
		assert.deepEqual(Object.keys(site.body), ["settings", "menus"]);
		assert.equal(site.body.settings.title, "Standalone Check");
		assert.equal(site.body.menus.primary.items[0].url, "/");

		const entry = await call(engine, "entry", { collection: "pages", slug: "home" });
		assert.deepEqual(entry.body.entry.id, "pg_home");
		assert.equal(entry.body.entry.data.title, "Standalone home");
		assert.deepEqual(Object.keys(entry.body.entry), ["id", "data"]);

		const entries = await call(engine, "entries", { collection: "pages", limit: 1 });
		assert.deepEqual(Object.keys(entries.body), ["entries"]);
		assert.deepEqual(entries.body.entries.map((item) => item.id), ["pg_posts"]);
		assert.deepEqual(Object.keys(entries.body.entries[0]), ["id", "data"]);

		const translations = await call(engine, "translations", { collection: "pages", id: "pg_home" });
		assert.equal(translations.status, 400);
		assert.match(translations.body.error, /unknown function/);
	});
});
