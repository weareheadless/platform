/**
 * Real EmDash content validation for the listings date fields (step 11 phase 4 follow-up).
 *
 * Uses EmDash's own `validateContentData` (the same validator MCP/REST content writes call)
 * against the template seed on a migrated local D1 — never the test FakeSiteMcp, which does
 * not validate field types. Date fields (`price_sheet_date_min`, `price_sheet_date_max`,
 * `last_activity_at`) are calendar dates, so `YYYY-MM-DD` passes and an ISO instant fails;
 * deprecated `price_sheet_date` is a plain string that keeps accepting legacy instants;
 * `withdrawn_at` / `updated_from_source_at` remain datetimes.
 *
 *   node --experimental-transform-types --test site/tests/date-field-validation.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");

/** Locate EmDash's built validation chunk without pinning its content hash. */
function emdashChunk(prefix) {
	const dir = join(ROOT, "node_modules", "emdash", "dist");
	const file = readdirSync(dir).find((name) => name.startsWith(`${prefix}-`) && name.endsWith(".mjs"));
	assert.ok(file, `EmDash dist chunk "${prefix}-*.mjs" not found`);
	return pathToFileURL(join(dir, file)).href;
}

test("EmDash validates listings calendar dates as YYYY-MM-DD strings and keeps datetimes strict", async () => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "date-field-validation-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		const { validateContentData } = await import(emdashChunk("validation"));
		const db = new Kysely({ dialect: new D1Dialect({ database: d1 }) });
		await runMigrations(db);
		await emdash.applySeed(
			db,
			{ $schema: seed.$schema, version: seed.version, collections: seed.collections, blockTypes: seed.blockTypes },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const check = async (data, ok, label) => {
			const result = await validateContentData(db, "listings", data, { partial: true });
			assert.equal(result.ok, ok, `${label}: ${JSON.stringify(result)}`);
			return result;
		};

		// Writer values: calendar dates and legacy-compatible strings pass the real validator.
		await check(
			{
				price_sheet_date: "2026-12-15",
				price_sheet_date_min: "2026-11-30",
				price_sheet_date_max: "2026-12-15",
				last_activity_at: "2026-12-15",
				withdrawn_at: "2026-12-21T14:40:27.000Z",
				updated_from_source_at: "2026-12-20T18:00:00Z",
			},
			true,
			"calendar date strings and ISO datetimes",
		);
		await check(
			{ price_sheet_date: "2026-06-11T16:58:38.000Z" },
			true,
			"deprecated price_sheet_date keeps accepting a legacy instant",
		);
		await check({ price_sheet_date: "2026-12-15" }, true, "deprecated price_sheet_date accepts YYYY-MM-DD");

		// Date-only fields must not silently accept instants again (the original bug was the
		// opposite mismatch: a date-only value sent to a datetime field).
		for (const slug of ["price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			const result = await check({ [slug]: "2026-12-15T10:00:00Z" }, false, `${slug} rejects an instant`);
			assert.equal(result.error.code, "VALIDATION_ERROR", `${slug} reports VALIDATION_ERROR`);
			assert.ok(
				(result.error.details?.issues ?? []).some((issue) => issue.path === slug),
				`${slug} issue carries the field path: ${JSON.stringify(result.error.details)}`,
			);
			await check({ [slug]: "15-12-2026" }, false, `${slug} rejects non-YYYY-MM-DD text`);
			await check({ [slug]: "" }, false, `${slug} rejects empty string`);
		}
		await check({ withdrawn_at: "2026-12-21" }, false, "withdrawn_at stays a datetime");
		await check({ updated_from_source_at: "2026-12-20" }, false, "updated_from_source_at stays a datetime");

		// The seed schema itself carries the date-only type and pattern.
		const registry = new emdash.SchemaRegistry(db);
		const listings = await registry.getCollectionWithFields("listings");
		for (const slug of ["price_sheet_date", "price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(listings.fields.find((field) => field.slug === slug)?.type, "string", `${slug} is a string date field`);
		}
		for (const slug of ["price_sheet_date_min", "price_sheet_date_max", "last_activity_at"]) {
			assert.equal(
				listings.fields.find((field) => field.slug === slug)?.validation?.pattern,
				"^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
				`${slug} carries the YYYY-MM-DD pattern`,
			);
		}
		assert.equal(listings.fields.find((field) => field.slug === "price_sheet_date")?.validation?.pattern, undefined);
	} finally {
		await mf.dispose();
	}
});
