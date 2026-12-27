/**
 * Local D1 check of the additive media lookup index (site/src/lib/media-index.ts).
 *
 * The engine (EmDash MediaRepository.findByContentHash) deduplicates uploads with
 * `SELECT * FROM media WHERE content_hash = ? AND status = ?`. This index is added on two
 * release paths from one static statement: appended to the release's exported empty.sql for a
 * new site, and run by syncSchema for an existing engine. Both must be idempotent, and the
 * lookup must actually use the index.
 *
 *   node --experimental-transform-types --test site/tests/media-index.test.cjs
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const MEDIA_LOOKUP = "SELECT * FROM media WHERE content_hash = ? AND status = ?";

async function localD1(name) {
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: name },
		}),
	);
	const d1 = await mf.getD1Database("DB");
	const { Kysely } = await import("kysely");
	const { D1Dialect } = await import("kysely-d1");
	const db = new Kysely({ dialect: new D1Dialect({ database: d1 }) });
	return { mf, d1, db };
}

async function indexOf(d1, name) {
	return d1.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = ?").bind(name).first();
}

async function plan(d1) {
	const rows = await d1.prepare(`EXPLAIN QUERY PLAN ${MEDIA_LOOKUP}`).bind("some-hash", "ready").all();
	return rows.results.map((row) => row.detail).join(" | ");
}

test("the index is one static statement usable as an empty.sql addition", async () => {
	const { MEDIA_CONTENT_HASH_STATUS_INDEX_SQL } = await import(pathToFileURL(join(__dirname, "..", "src", "lib", "media-index.ts")).href);
	assert.equal(MEDIA_CONTENT_HASH_STATUS_INDEX_SQL, "CREATE INDEX IF NOT EXISTS wh_media_content_hash_status ON media(content_hash, status)");
	// Static, so sql.raw cannot be given interpolated input; one statement, so release.mjs can
	// append it to empty.sql with a single terminator.
	assert.equal(MEDIA_CONTENT_HASH_STATUS_INDEX_SQL.includes(";"), false);
	assert.equal(MEDIA_CONTENT_HASH_STATUS_INDEX_SQL.includes("$"), false);
});

test("the release snapshot addition selects the composite index and may run twice", async () => {
	const { withMediaIndex } = await import(pathToFileURL(join(__dirname, "..", "src", "lib", "media-index.ts")).href);
	const { mf, d1, db } = await localD1("media-index-empty-sql");
	try {
		const { runMigrations } = await import("emdash/db");
		await runMigrations(db);
		const snapshot = withMediaIndex("CREATE TABLE snapshot_marker(id INTEGER);\n");
		await d1.exec(snapshot.replace("\n\n", "\n"));
		assert.ok(await d1.prepare("SELECT name FROM sqlite_master WHERE name='snapshot_marker'").first());
		await d1.prepare(withMediaIndex("").trim()).run();

		const index = await indexOf(d1, "wh_media_content_hash_status");
		assert.ok(index, "the index exists after importing empty.sql");
		assert.match(index.sql, /content_hash,\s*status/);
		// The single-column core index is still there: this is additive, nothing was dropped.
		assert.ok(await indexOf(d1, "idx_media_content_hash"));

		const detail = await plan(d1);
		assert.match(detail, /wh_media_content_hash_status/);
		assert.match(detail, /content_hash=\? AND status=\?/);
	} finally {
		await db.destroy();
		await mf.dispose();
	}
});

test("syncSchema creates the index twice without error and leaves it in place", async () => {
	const seed = JSON.parse(readFileSync(join(__dirname, "..", "seed", "base.json"), "utf8"));
	const { syncSchema } = await import(pathToFileURL(join(__dirname, "..", "src", "lib", "schema-sync.ts")).href);
	const { mf, d1, db } = await localD1("media-index-schema-sync");
	try {
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		await runMigrations(db);
		const schemaOnly = (value) => ({ $schema: value.$schema, version: value.version, collections: value.collections, blockTypes: value.blockTypes });
		await emdash.applySeed(db, schemaOnly(seed), { onConflict: "skip", skipMediaDownload: true });
		assert.equal(await indexOf(d1, "wh_media_content_hash_status"), null, "an existing engine starts without the index");

		await syncSchema(db, seed);
		const first = await indexOf(d1, "wh_media_content_hash_status");
		assert.ok(first, "the first sync adds the index");
		assert.equal(first.sql.replaceAll(/\s+/g, " "), "CREATE INDEX wh_media_content_hash_status ON media(content_hash, status)");

		await syncSchema(db, seed);
		const second = await indexOf(d1, "wh_media_content_hash_status");
		assert.deepEqual(second, first, "the second sync is a no-op");
		const detail = await plan(d1);
		assert.match(detail, /wh_media_content_hash_status/);
		assert.match(detail, /content_hash=\? AND status=\?/);
	} finally {
		await db.destroy();
		await mf.dispose();
	}
});
