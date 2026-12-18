/**
 * Local D1 proof of request-id idempotency for form/booking submissions
 * (site/src/lib/submission-intake.ts).
 *
 * Checks that the submission carries the additive indexed `request_id` field, a retry with the
 * same requestId and payload returns the original receipt without storing a second submission,
 * a different payload under the same requestId is refused as a conflict, and concurrent
 * duplicates store exactly one submission.
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

const ROOT = join(__dirname, "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("form submissions are idempotent by requestId on a local D1", async (t) => {
	const seed = JSON.parse(readFileSync(join(ROOT, "seed", "base.json"), "utf8"));
	const collections = seed.collections.filter((collection) => collection.slug === "submissions");
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			script: "export default { fetch() { return new Response('ok') } }",
			modules: true,
			d1Databases: { DB: "form-idempotency-test" },
		}),
	);
	try {
		const d1 = await mf.getD1Database("DB");
		const { Kysely } = await import("kysely");
		const { D1Dialect } = await import("kysely-d1");
		const emdash = await import("emdash");
		const { runMigrations } = await import("emdash/db");
		const db = new Kysely({ dialect: new D1Dialect({ database: d1 }) });
		await runMigrations(db);
		await emdash.applySeed(
			db,
			{ $schema: seed.$schema, version: seed.version, collections, blockTypes: [] },
			{ onConflict: "skip", skipMediaDownload: true },
		);

		const { storeSubmission, submitOnce, fingerprintPayload } = await import(
			pathToFileURL(join(ROOT, "src", "lib", "submission-intake.ts")).href
		);

		await t.test("submissions.request_id is created indexed and stored with the submission", async () => {
			const registry = new emdash.SchemaRegistry(db);
			const submissions = await registry.getCollectionWithFields("submissions");
			const field = submissions.fields.find((item) => item.slug === "request_id");
			assert.equal(field?.type, "string");
			assert.equal(field?.indexed, true);

			const id = await storeSubmission(db, {
				form: "contact",
				page: "/contact",
				name: "Ada",
				email: "ada@example.test",
				message: "Hello",
				fields: { topic: "sales" },
				requestId: "req-store",
			});
			const row = await db.selectFrom("ec_submissions").selectAll().where("id", "=", id).executeTakeFirst();
			assert.equal(row?.request_id, "req-store");
			assert.equal(row?.form, "contact");
			assert.equal(row?.name, "Ada");
		});

		await t.test("fingerprint ignores object key order and changes with the payload", async () => {
			const left = await fingerprintPayload({ a: 1, nested: { y: true, x: "z" } });
			const right = await fingerprintPayload({ nested: { x: "z", y: true }, a: 1 });
			const different = await fingerprintPayload({ a: 2, nested: { y: true, x: "z" } });
			assert.equal(left, right);
			assert.notEqual(left, different);
		});

		await t.test("a retry returns the original receipt and a different payload conflicts", async () => {
			let calls = 0;
			const store = async () => {
				calls += 1;
				return storeSubmission(db, {
					form: "contact",
					page: "/contact",
					name: "Grace",
					email: "grace@example.test",
					message: "Retry me",
					requestId: "req-seq",
				});
			};
			const fingerprint = await fingerprintPayload({ name: "Grace", message: "Retry me" });
			const first = await submitOnce(db, { scope: "form:contact", requestId: "req-seq", fingerprint, store });
			const second = await submitOnce(db, { scope: "form:contact", requestId: "req-seq", fingerprint, store });
			assert.equal(first.ok, true);
			assert.equal(first.replayed, false);
			assert.equal(second.ok, true);
			assert.equal(second.replayed, true);
			assert.equal(second.id, first.id);
			assert.equal(calls, 1);

			const conflict = await submitOnce(db, {
				scope: "form:contact",
				requestId: "req-seq",
				fingerprint: await fingerprintPayload({ name: "Grace", message: "Changed" }),
				store,
			});
			assert.deepEqual(conflict, { ok: false, conflict: true });
			assert.equal(calls, 1);

			const rows = await db.selectFrom("ec_submissions").select("id").where("request_id", "=", "req-seq").execute();
			assert.equal(rows.length, 1);
			assert.equal(rows[0].id, first.id);

			// The same requestId in another form scope is independent.
			const other = await submitOnce(db, {
				scope: "form:other",
				requestId: "req-seq",
				fingerprint,
				store: () => storeSubmission(db, { form: "other", page: "/other", name: "Grace", email: "grace@example.test", message: "Other", requestId: "req-seq" }),
			});
			assert.equal(other.ok, true);
			assert.equal(other.replayed, false);
			assert.notEqual(other.id, first.id);
		});

		await t.test("concurrent duplicates store one submission and both get its receipt", async () => {
			let calls = 0;
			const fingerprint = await fingerprintPayload({ name: "Linus", message: "Concurrent" });
			const store = async () => {
				calls += 1;
				await sleep(60);
				return storeSubmission(db, {
					form: "booking",
					page: "/booking/consult",
					name: "Linus",
					email: "linus@example.test",
					message: "Concurrent",
					requestId: "req-concurrent",
				});
			};
			const [left, right] = await Promise.all([
				submitOnce(db, { scope: "booking:consult", requestId: "req-concurrent", fingerprint, store }),
				submitOnce(db, { scope: "booking:consult", requestId: "req-concurrent", fingerprint, store }),
			]);
			assert.equal(left.ok, true);
			assert.equal(right.ok, true);
			assert.equal(left.id, right.id);
			assert.equal(calls, 1);
			assert.deepEqual([left.replayed, right.replayed].sort(), [false, true]);
			const rows = await db.selectFrom("ec_submissions").select("id").where("request_id", "=", "req-concurrent").execute();
			assert.equal(rows.length, 1);
			assert.equal(rows[0].id, left.id);
		});

		await t.test("a failed store releases the claim so a later retry can store", async () => {
			const fingerprint = await fingerprintPayload({ name: "Alan", message: "Once" });
			await assert.rejects(
				() =>
					submitOnce(db, {
						scope: "form:contact",
						requestId: "req-failed",
						fingerprint,
						store: async () => {
							throw new Error("store failed");
						},
					}),
				/store failed/,
			);
			let calls = 0;
			const retry = await submitOnce(db, {
				scope: "form:contact",
				requestId: "req-failed",
				fingerprint,
				store: async () => {
					calls += 1;
					return storeSubmission(db, {
						form: "contact",
						page: "/contact",
						name: "Alan",
						email: "alan@example.test",
						message: "Once",
						requestId: "req-failed",
					});
				},
			});
			assert.equal(retry.ok, true);
			assert.equal(retry.replayed, false);
			assert.equal(calls, 1);
		});
	} finally {
		await mf.dispose();
	}
});
