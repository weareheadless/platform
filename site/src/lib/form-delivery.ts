/**
 * Shared pieces of the engine's public form and booking intake.
 *
 * Both surfaces follow the platform's existing contract: the visitor's message is stored in the
 * site's own `submissions` collection first, then the hub is told which stored entry to read
 * (`POST /api/hub/events`). The engine holds no mail credential and does not deliver anything
 * itself; the platform's notification path remains the only sender.
 */
import { env, waitUntil } from "cloudflare:workers";
import { ContentRepository, hashString } from "emdash";

export const HUB_URL = "https://app.weareheadless.com/api/hub/events";
export const SUBMISSIONS = "submissions";
export const HONEYPOT = "website";

export const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", "cache-control": "no-store", "x-robots-tag": "noindex" },
	});

export const fail = (error: string, status: number) => json({ error }, status);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (value: string) => value.length <= 254 && EMAIL_RE.test(value);

/** Same-origin browser requests only; a server-side request with no Origin/Referer is allowed. */
export function sameOrigin(request: Request): boolean {
	const check = (value: string | null) => {
		if (!value) return null;
		try {
			return new URL(value).origin === new URL(request.url).origin;
		} catch {
			return false;
		}
	};
	const origin = check(request.headers.get("origin"));
	if (origin !== null) return origin;
	const referer = check(request.headers.get("referer"));
	if (referer !== null) return referer;
	return true;
}

/** The same-origin page that sent the request, for the stored submission and the owner's copy. */
export function sourcePage(request: Request): string {
	const referer = request.headers.get("referer");
	if (referer) {
		try {
			const url = new URL(referer);
			if (url.origin === new URL(request.url).origin) return `${url.pathname}${url.search}`.slice(0, 500);
		} catch {
			/* ignore an unreadable referrer */
		}
	}
	return "/";
}

export function clean(value: unknown, max = 5000): string {
	return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max) : "";
}

export function runtimeDb(locals: App.Locals): ConstructorParameters<typeof ContentRepository>[0] | undefined {
	const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("emdash:runtime-holder")] as
		| { instance?: { db?: unknown } | null }
		| undefined;
	return (locals.emdash?.db ?? holder?.instance?.db) as ConstructorParameters<typeof ContentRepository>[0] | undefined;
}

// --- Rate limit (the site's own D1, same guard as wh-events-v1) -----------------------------

const IP_LIMIT = 10;
const IP_WINDOW_SECONDS = 10 * 60;
const SITE_LIMIT = 200;
const SITE_WINDOW_SECONDS = 24 * 60 * 60;
const RATE_TABLE = "wh_form_rate";
let tableReady = false;

export async function rateLimited(request: Request, scope: string): Promise<boolean> {
	const database = (env as unknown as Record<string, unknown>).DB as D1Database | undefined;
	if (!database) return false;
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
	const ipHits = ip ? await bump(`ip:${scope}:${await hashString(ip)}`, IP_WINDOW_SECONDS) : 0;
	const siteHits = await bump(`site:${scope}`, SITE_WINDOW_SECONDS);
	return ipHits > IP_LIMIT || siteHits > SITE_LIMIT;
}

// --- Store and notify ------------------------------------------------------------------------

export type SubmissionInput = {
	form: string;
	page: string;
	name: string;
	email: string;
	message: string;
	fields?: Record<string, string>;
};

export async function storeSubmission(db: NonNullable<ReturnType<typeof runtimeDb>>, input: SubmissionInput): Promise<string> {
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
		},
	});
	return entry.id;
}

export function notifyHub(submission: string): void {
	const siteId = String((env as unknown as Record<string, unknown>).SITE_ID ?? "");
	if (!siteId) return;
	waitUntil(
		(async () => {
			try {
				await fetch(HUB_URL, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ v: 1, site: siteId, submission }),
				});
			} catch (error) {
				// The message is stored already; the owner can still read it in the site and the feed.
				console.error("[form-delivery] hub notify failed", error);
			}
		})(),
	);
}

// --- Contact form definitions ----------------------------------------------------------------

export type FormFieldDefinition = {
	key: string;
	type: string;
	mapsTo: string;
	required: boolean;
	maxLength: number;
	label: string;
};

/** The `fields` column of a contact_forms entry: JSON text or an already-parsed array. */
export function parseFormFields(raw: unknown): FormFieldDefinition[] {
	let list: unknown = raw;
	if (typeof raw === "string") {
		try {
			list = JSON.parse(raw);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(list)) return [];
	return list
		.map((entry) => {
			if (!entry || typeof entry !== "object") return null;
			const row = entry as Record<string, unknown>;
			const key = typeof row.key === "string" ? row.key : "";
			if (!key) return null;
			const max = Number(row.max_length ?? row.maxLength ?? 500);
			return {
				key,
				type: String(row.type ?? "text"),
				mapsTo: String(row.maps_to ?? row.mapsTo ?? "none"),
				required: row.required === true || row.required === 1 || row.required === "1",
				maxLength: Number.isFinite(max) && max > 0 ? Math.min(Math.floor(max), 10_000) : 500,
				label: clean(row.label ?? row.name ?? "", 200) || key,
			};
		})
		.filter((field): field is FormFieldDefinition => Boolean(field));
}

export type ValidatedAnswers =
	| { ok: true; name: string; email: string; message: string; fields: Record<string, string> }
	| { ok: false; error: string };

/** Validate answers against the form definition and map them to the submission columns. */
export function validateAnswers(definitions: FormFieldDefinition[], answers: unknown): ValidatedAnswers {
	if (!answers || typeof answers !== "object" || Array.isArray(answers)) return { ok: false, error: "answers must be an object" };
	const input = answers as Record<string, unknown>;
	const byKey = new Map(definitions.map((field) => [field.key, field]));
	for (const key of Object.keys(input)) {
		if (!byKey.has(key)) return { ok: false, error: "This form request contains unsupported data." };
	}
	const mapped: Record<string, string> = {};
	const mappedLabels: Record<string, string> = {};
	const extras: Record<string, string> = {};
	for (const field of definitions) {
		const raw = input[field.key];
		if (raw === undefined || raw === null) {
			if (field.required) return { ok: false, error: `${field.label} is required.` };
			continue;
		}
		if (typeof raw !== "string") return { ok: false, error: `${field.label} must be text.` };
		const value = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
		if (!value) {
			if (field.required) return { ok: false, error: `${field.label} is required.` };
			continue;
		}
		if (value.length > field.maxLength) return { ok: false, error: `${field.label} is too long (max ${field.maxLength}).` };
		if (field.type === "email" && !isEmail(value)) return { ok: false, error: `${field.label} must be a valid email address.` };
		if (field.mapsTo === "name" || field.mapsTo === "email" || field.mapsTo === "message") {
			if (mapped[field.mapsTo] !== undefined) continue;
			mapped[field.mapsTo] = value;
			mappedLabels[field.mapsTo] = field.label;
		} else {
			extras[field.label] = value;
		}
	}
	if (mapped.email && !isEmail(mapped.email)) return { ok: false, error: `${mappedLabels.email ?? "Email"} must be a valid email address.` };
	let message = mapped.message ?? "";
	if (!message) {
		message = definitions
			.filter((field) => field.mapsTo !== "name" && field.mapsTo !== "email" && field.mapsTo !== "message")
			.map((field) => ({ field, value: input[field.key] }))
			.filter((entry): entry is { field: FormFieldDefinition; value: string } => typeof entry.value === "string" && entry.value.trim() !== "")
			.map((entry) => `${entry.field.label}: ${entry.value.trim()}`)
			.join("\n");
	}
	return {
		ok: true,
		name: mapped.name ?? "",
		email: mapped.email ?? "",
		message,
		fields: extras,
	};
}
