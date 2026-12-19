/**
 * Storing public form/booking submissions with optional request-id idempotency.
 *
 * A visitor's message is stored in the site's own `submissions` collection. When the request
 * carries a `requestId`, the same id may arrive twice (a retry after a lost response, or a
 * double-click). A small per-site ledger claims `(scope, requestId)` atomically and remembers
 * the stored submission id and a fingerprint of the payload, so:
 *   - a retry with the same payload returns the original receipt without storing another
 *     submission (and therefore without a second owner notification);
 *   - a different payload under the same requestId is refused as a conflict;
 *   - concurrent duplicates wait for the first request to finish and return its receipt.
 *
 * The ledger is a plain table created on first use (`wh_form_rate` does the same), never a
 * dashboard migration. The submission itself also carries `request_id`, an additive indexed
 * field of the `submissions` collection (seed/base.json, added by syncSiteSchema on existing
 * sites), so the id is visible with the stored message.
 */
import { ContentRepository } from "emdash";
import { sql, type Kysely } from "kysely";

export const SUBMISSIONS = "submissions";

export type SubmissionInput = {
	form: string;
	page: string;
	name: string;
	email: string;
	message: string;
	fields?: Record<string, string>;
	/** When present, stored on the submission as `request_id` and used for idempotency. */
	requestId?: string;
};

export async function storeSubmission(
	db: NonNullable<ConstructorParameters<typeof ContentRepository>[0]>,
	input: SubmissionInput,
): Promise<string> {
	const repo = new ContentRepository(db as never);
	const entry = await repo.create({
		type: SUBMISSIONS,
		status: "published",
		data: {
			form: input.form.slice(0, 100),
			page: input.page,
			name: input.name.slice(0, 500),
			email: input.email.slice(0, 500),
			message: input.message.slice(0, 10_000),
			fields: JSON.stringify(input.fields ?? {}),
			received_at: new Date().toISOString(),
			state: "new",
			...(input.requestId ? { request_id: input.requestId.slice(0, 100) } : {}),
		},
	});
	return entry.id;
}

const REQUEST_TABLE = "wh_form_requests";
const ready = new WeakSet<object>();

async function ensureRequestTable(db: Kysely<unknown>): Promise<void> {
	if (ready.has(db as object)) return;
	await sql`
		CREATE TABLE IF NOT EXISTS wh_form_requests (
			scope TEXT NOT NULL,
			request_id TEXT NOT NULL,
			fingerprint TEXT NOT NULL,
			owner TEXT NOT NULL,
			state TEXT NOT NULL,
			submission_id TEXT,
			created_at INTEGER NOT NULL,
			PRIMARY KEY (scope, request_id)
		)
	`.execute(db);
	ready.add(db as object);
}

/** Stable SHA-256 hex of any JSON-shaped value (object keys sorted). */
export async function fingerprintPayload(value: unknown): Promise<string> {
	const canonical = canonicalJson(value);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value: unknown): string {
	if (value === null || value === undefined) return "null";
	if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
	if (typeof value === "object") {
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record)
			.filter((key) => record[key] !== undefined)
			.sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(String(value));
}

export type SubmitOnceResult = { ok: true; id: string; replayed: boolean } | { ok: false; conflict: true };

const WAIT_STEP_MS = 25;
const WAIT_DEFAULT_MS = 10_000;

/**
 * Store one submission at most once for `(scope, requestId)`.
 * `store` runs only for the request that wins the claim; retries return its stored id.
 */
export async function submitOnce(
	db: Kysely<unknown>,
	options: {
		scope: string;
		requestId: string;
		fingerprint: string;
		store: () => Promise<string>;
		waitMs?: number;
	},
): Promise<SubmitOnceResult> {
	const { scope, requestId, fingerprint, store } = options;
	const deadline = Date.now() + (options.waitMs ?? WAIT_DEFAULT_MS);
	const owner = crypto.randomUUID();
	await ensureRequestTable(db);
	let claimed = false;
	while (Date.now() <= deadline) {
		if (!claimed) {
			await sql`
				INSERT INTO wh_form_requests (scope, request_id, fingerprint, owner, state, created_at)
				VALUES (${scope}, ${requestId}, ${fingerprint}, ${owner}, 'pending', ${Date.now()})
				ON CONFLICT(scope, request_id) DO NOTHING
			`.execute(db);
			claimed = true;
		}
		const result = await sql<{ fingerprint: string; owner: string; state: string; submission_id: string | null }>`
			SELECT fingerprint, owner, state, submission_id
			FROM wh_form_requests
			WHERE scope = ${scope} AND request_id = ${requestId}
			LIMIT 1
		`.execute(db);
		const row = result.rows[0];
		if (!row) {
			// The claim owner failed before storing and released the row: try to claim it.
			claimed = false;
			continue;
		}
		if (row.fingerprint !== fingerprint) return { ok: false, conflict: true };
		if (row.owner === owner) {
			let id: string;
			try {
				id = await store();
			} catch (error) {
				await sql`
					DELETE FROM wh_form_requests
					WHERE scope = ${scope} AND request_id = ${requestId} AND owner = ${owner}
				`
					.execute(db)
					.catch(() => {});
				throw error;
			}
			await sql`
				UPDATE wh_form_requests
				SET submission_id = ${id}, state = 'completed'
				WHERE scope = ${scope} AND request_id = ${requestId} AND owner = ${owner}
			`.execute(db);
			return { ok: true, id, replayed: false };
		}
		if (row.state === "completed" && row.submission_id) return { ok: true, id: row.submission_id, replayed: true };
		await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
	}
	throw new Error("timed out waiting for a duplicate request to finish");
}
