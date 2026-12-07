/**
 * Events, version 1 (frozen): the one endpoint a hosted site's public pages post to.
 *
 * A visitor submits the contact form. The browser sends a same-origin POST here, as JSON from
 * the front's small script, or as a plain form post (no JavaScript) that this endpoint answers
 * with a redirect back to the page and `?sent=1`.
 *
 * The endpoint validates the event (known type, a bounded number of bounded string fields, an
 * email that looks like one, an empty honeypot, and a per-site rate limit), stores the message
 * in the owner's own content — the `submissions` collection — and only then tells the hub which
 * stored entry to read. The hub does the delivery; the engine never holds a credential for it.
 *
 * Version 1 never changes meaning: a new need is a new version beside it.
 */
import type { APIRoute } from "astro";
import { env, waitUntil } from "cloudflare:workers";
import { ContentRepository, hashString } from "emdash";

export const prerender = false;

/** The hub that delivers a stored message; the engine only tells it which entry to read. */
const HUB_URL = "https://app.weareheadless.com/api/hub/events";
const EVENT_TYPE = "form.submitted";
const COLLECTION = "submissions";

/** The honeypot input the front renders; a value here means a bot filled it. */
const HONEYPOT = "_gotcha";
/** Keys of the envelope; everything else in a plain form post is a message field. */
const RESERVED = new Set(["v", "type", "form", "page"]);

const MAX_FIELDS = 20;
const MAX_FIELD_NAME = 100;
const MAX_VALUE = 5_000;
const MAX_FORM = 100;
const MAX_PAGE = 500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 10 messages per 10 minutes from one address; 200 per day for the whole site. */
const IP_LIMIT = 10;
const IP_WINDOW_SECONDS = 10 * 60;
const SITE_LIMIT = 200;
const SITE_WINDOW_SECONDS = 24 * 60 * 60;
const RATE_TABLE = "wh_form_rate";

type Valid = { form: string; page: string; fields: Record<string, string> };

const headers = { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });

const isFormPost = (request: Request) => (request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded");

/** Only a same-origin path is a safe place to send the visitor back to. */
function safePath(value: string): string {
	const path = value.trim();
	return path.startsWith("/") && !path.startsWith("//") ? path : "/";
}

function redirectBack(page: string, params: string): Response {
	const target = safePath(page);
	const join = target.includes("?") ? "&" : "?";
	return new Response(null, {
		status: 303,
		headers: { location: `${target}${join}${params}`, "cache-control": "no-store", "x-robots-tag": "noindex" },
	});
}

/** The envelope plus a plain object of string fields, from either a JSON body or a form post. */
async function readInput(request: Request): Promise<Record<string, unknown> | null> {
	if (isFormPost(request)) {
		const form = await request.formData();
		const fields: Record<string, string> = {};
		for (const [key, value] of form.entries()) {
			if (typeof value === "string" && !RESERVED.has(key)) fields[key] = value;
		}
		return { v: Number(form.get("v")), type: form.get("type"), form: form.get("form"), page: form.get("page"), fields };
	}
	try {
		return (await request.json()) as Record<string, unknown>;
	} catch {
		return null;
	}
}

/** Contract shape and bounds; a failure is a rejection, never a guess. */
function validate(input: Record<string, unknown>): { ok: true; value: Valid } | { ok: false; error: string } {
	if (input.v !== 1) return { ok: false, error: "unsupported event version" };
	if (input.type !== EVENT_TYPE) return { ok: false, error: "unknown event type" };
	const form = typeof input.form === "string" ? input.form.trim() : "";
	if (!form) return { ok: false, error: "form is required" };
	if (form.length > MAX_FORM) return { ok: false, error: "form name is too long" };
	const page = typeof input.page === "string" ? input.page : "";
	if (page.length > MAX_PAGE) return { ok: false, error: "page is too long" };
	const raw = input.fields;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields must be an object" };
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length > MAX_FIELDS) return { ok: false, error: `too many fields (max ${MAX_FIELDS})` };
	const fields: Record<string, string> = {};
	for (const [name, value] of entries) {
		if (!name || name.length > MAX_FIELD_NAME) return { ok: false, error: "a field name is too long" };
		if (typeof value !== "string") return { ok: false, error: `field "${name}" must be a string` };
		if (value.length > MAX_VALUE) return { ok: false, error: `field "${name}" is too long (max ${MAX_VALUE})` };
		fields[name] = value;
	}
	if ((fields[HONEYPOT] ?? "").trim() !== "") return { ok: false, error: "rejected" };
	const emailKey = Object.keys(fields).find((name) => name.toLowerCase() === "email");
	if (!emailKey || !EMAIL_RE.test(fields[emailKey] ?? "")) return { ok: false, error: "a valid email is required" };
	return { ok: true, value: { form, page: safePath(page), fields } };
}

/** Every field but the honeypot, the mapped columns and the email, as the JSON column. */
function otherFields(fields: Record<string, string>): string {
	const emailKey = Object.keys(fields).find((name) => name.toLowerCase() === "email") ?? "";
	const known = new Set([HONEYPOT, emailKey, "name", "message"]);
	return JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([name]) => !known.has(name))));
}

/** EmDash's database, from the runtime its middleware started for this request. */
function runtimeDb(locals: App.Locals): ConstructorParameters<typeof ContentRepository>[0] | undefined {
	const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("emdash:runtime-holder")] as
		| { instance?: { db?: unknown } | null }
		| undefined;
	return (locals.emdash?.db ?? holder?.instance?.db) as ConstructorParameters<typeof ContentRepository>[0] | undefined;
}

// --- Rate limit (the site's own D1) -------------------------------------------------------

let tableReady = false;

async function rateLimited(request: Request): Promise<boolean> {
	const database = (env as unknown as Record<string, unknown>).DB as D1Database | undefined;
	if (!database) return false; // no database: the endpoint still stores; the limit is a guard, not a gate
	if (!tableReady) {
		await database
			.prepare(`CREATE TABLE IF NOT EXISTS ${RATE_TABLE} (bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires_at INTEGER NOT NULL)`)
			.run();
		tableReady = true;
	}
	const now = Math.floor(Date.now() / 1000);
	await database.prepare(`DELETE FROM ${RATE_TABLE} WHERE expires_at < ?1`).bind(now).run();
	const bump = async (bucket: string, windowSeconds: number): Promise<number> => {
		const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
		const key = `${bucket}:${windowStart}`;
		await database
			.prepare(`INSERT INTO ${RATE_TABLE} (bucket, hits, expires_at) VALUES (?1, 1, ?2) ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1`)
			.bind(key, windowStart + windowSeconds)
			.run();
		const row = await database.prepare(`SELECT hits FROM ${RATE_TABLE} WHERE bucket = ?1`).bind(key).first<{ hits: number }>();
		return row?.hits ?? 1;
	};
	const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "";
	const ipHits = ip ? await bump(`ip:${await hashString(ip)}`, IP_WINDOW_SECONDS) : 0;
	const siteHits = await bump("site", SITE_WINDOW_SECONDS);
	return ipHits > IP_LIMIT || siteHits > SITE_LIMIT;
}

// --- Tell the hub ------------------------------------------------------------------------

async function notifyHub(siteId: string, submission: string): Promise<void> {
	try {
		await fetch(HUB_URL, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ v: 1, site: siteId, submission }),
		});
	} catch (error) {
		// The message is already stored; a failed notification is a retry the owner can trigger,
		// never a lost message.
		console.error("[wh-events-v1] hub notify failed", error);
	}
}

export const POST: APIRoute = async ({ request, locals }) => {
	const form = isFormPost(request);
	const input = await readInput(request);
	if (!input) return form ? redirectBack("/", "error=1") : json({ error: "a JSON body is required" }, 400);

	const checked = validate(input);
	if (!checked.ok) {
		const page = typeof input.page === "string" ? input.page : "/";
		return form ? redirectBack(page, "error=1") : json({ error: checked.error }, 400);
	}
	const { form: formName, page: pagePath, fields } = checked.value;

	if (await rateLimited(request)) {
		return form ? redirectBack(pagePath, "error=1") : json({ error: "too many messages; please try again later" }, 429);
	}

	const db = runtimeDb(locals);
	if (!db) return form ? redirectBack(pagePath, "error=1") : json({ error: "the site's database is not ready" }, 500);

	const emailKey = Object.keys(fields).find((name) => name.toLowerCase() === "email")!;
	let entryId: string;
	try {
		const repo = new ContentRepository(db as never);
		const entry = await repo.create({
			type: COLLECTION,
			status: "published",
			data: {
				form: formName,
				page: pagePath,
				name: (fields.name ?? "").trim(),
				email: (fields[emailKey] ?? "").trim(),
				message: fields.message ?? "",
				fields: otherFields(fields),
				received_at: new Date().toISOString(),
				state: "new",
			},
		});
		entryId = entry.id;
	} catch (error) {
		console.error("[wh-events-v1] store failed", error);
		return form ? redirectBack(pagePath, "error=1") : json({ error: "the message could not be stored" }, 500);
	}

	const siteId = String((env as unknown as Record<string, unknown>).SITE_ID ?? "");
	if (siteId) waitUntil(notifyHub(siteId, entryId));

	return form ? redirectBack(pagePath, "sent=1") : json({ ok: true, id: entryId }, 200);
};
