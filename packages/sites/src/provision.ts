/**
 * Create, update and delete a hosted site.
 *
 * A site is identity (its id, hence its Worker name and URL) and isolation (its own D1
 * database and R2 bucket). Everything else is the release, identical for every site.
 * Creating one: a database already migrated (imported from the release's empty.sql), a
 * bucket, the release uploaded as a Worker, one first request, EmDash's setup, the
 * platform signed in as administrator, and an API token for the site's MCP server.
 */
import { type Cloudflare, CloudflareError } from "./cloudflare.ts";
import type { Release } from "./release.ts";
import { siteToken, type SigningJwk } from "./token.ts";

export const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
export const WORKERS_SUBDOMAIN = "weareheadless";
export const PLATFORM_IDENTITY = { email: "platform@weareheadless.com", name: "weareheadless", role: 50 };

/** What the webmaster's site token may do. Publishing is enforced by the tool allowlist. */
export const WEBMASTER_SCOPES = [
	"content:read",
	"content:write",
	"media:read",
	"media:write",
	"schema:read",
	"taxonomies:manage",
	"menus:manage",
	"settings:read",
	"settings:manage",
];

export function siteNames(siteId: string) {
	if (!SITE_ID.test(siteId)) throw new Error(`invalid site id: ${siteId}`);
	const script = `wh-site-${siteId}`;
	return { script, database: script, bucket: `${script}-media`, url: `https://${script}.${WORKERS_SUBDOMAIN}.workers.dev` };
}

export type Step = { step: string; ms: number };
type Log = (step: Step) => void;

async function timed<T>(log: Log | undefined, step: string, run: () => Promise<T>): Promise<T> {
	const started = Date.now();
	const result = await run();
	log?.({ step, ms: Date.now() - started });
	return result;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------
// Database and bucket

async function md5Hex(text: string): Promise<string> {
	// D1's import wants an etag; MD5 is what Wrangler sends. Workers' WebCrypto supports MD5,
	// Node's does not, so fall back to node:crypto there.
	try {
		const digest = await crypto.subtle.digest("MD5", new TextEncoder().encode(text));
		return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
	} catch {
		const { createHash } = await import("node:crypto");
		return createHash("md5").update(text).digest("hex");
	}
}

export async function createDatabase(cf: Cloudflare, name: string): Promise<string> {
	const db = await cf.call<{ uuid: string }>("POST", "/d1/database", { name });
	return db.uuid;
}

export async function importSql(cf: Cloudflare, databaseId: string, sql: string): Promise<void> {
	const etag = await md5Hex(sql);
	type ImportResult = { status?: string; error?: string; at_bookmark?: string; upload_url?: string; filename?: string };
	const path = `/d1/database/${databaseId}/import`;
	const init = await cf.call<ImportResult>("POST", path, { action: "init", etag });
	const upload = await fetch(init.upload_url!, { method: "PUT", body: sql });
	if (!upload.ok) throw new Error(`D1 import upload → ${upload.status}`);
	let result = await cf.call<ImportResult>("POST", path, { action: "ingest", etag, filename: init.filename });
	for (let attempt = 0; result.status !== "complete"; attempt += 1) {
		if (result.error) throw new Error(`D1 import failed: ${result.error}`);
		if (attempt > 200) throw new Error("D1 import did not finish");
		await sleep(250);
		result = await cf.call<ImportResult>("POST", path, { action: "poll", current_bookmark: result.at_bookmark });
	}
}

export async function exportSql(cf: Cloudflare, databaseId: string): Promise<string> {
	type ExportResult = { status?: string; error?: string; at_bookmark?: string; result?: { signed_url?: string } };
	const path = `/d1/database/${databaseId}/export`;
	let result = await cf.call<ExportResult>("POST", path, { output_format: "polling" });
	for (let attempt = 0; !result.result?.signed_url; attempt += 1) {
		if (result.error) throw new Error(`D1 export failed: ${result.error}`);
		if (attempt > 200) throw new Error("D1 export did not finish");
		await sleep(500);
		result = await cf.call<ExportResult>("POST", path, { output_format: "polling", current_bookmark: result.at_bookmark });
	}
	return (await fetch(result.result.signed_url)).text();
}

export async function findDatabase(cf: Cloudflare, name: string): Promise<string | null> {
	const list = await cf.call<{ uuid: string; name: string }[]>("GET", `/d1/database?name=${encodeURIComponent(name)}&per_page=100`);
	return list.find((db) => db.name === name)?.uuid ?? null;
}

// ---------------------------------------------------------------------------------------
// Worker

/** The front version a site's Worker carries (its FRONT_VERSION binding), or null before the split. */
export async function siteFront(cf: Cloudflare, siteId: string): Promise<string | null> {
	const settings = await cf.call<{ bindings: { name: string; type: string; text?: string }[] }>("GET", `/workers/scripts/${siteNames(siteId).script}/settings`);
	return settings.bindings.find((binding) => binding.name === "FRONT_VERSION")?.text ?? null;
}

/** Upload the release as the site's Worker. Used for creation and for every template update. */
export async function uploadSiteScript(
	cf: Cloudflare,
	release: Release,
	site: { siteId: string; databaseId: string },
	log?: Log,
): Promise<void> {
	const { script, bucket, url } = siteNames(site.siteId);
	const { manifest } = release;

	// Static assets: the API answers with the hashes it does not already have.
	const completionJwt = await timed(log, "assets", async () => {
		const manifestBody = Object.fromEntries(Object.entries(manifest.assets).map(([path, a]) => [path, { hash: a.hash, size: a.size }]));
		const session = await cf.call<{ jwt: string; buckets?: string[][] }>("POST", `/workers/scripts/${script}/assets-upload-session`, {
			manifest: manifestBody,
		});
		const byHash = new Map(Object.values(manifest.assets).map((a) => [a.hash, a]));
		const buckets = session.buckets ?? [];
		log?.({ step: `assets to upload: ${buckets.flat().length} files in ${buckets.length} batches`, ms: 0 });
		let jwt = session.jwt;
		const queue = [...buckets];
		await Promise.all(
			Array.from({ length: Math.min(6, queue.length) }, async () => {
				for (let hashes = queue.shift(); hashes; hashes = queue.shift()) {
					const files = await Promise.all(
						hashes.map(async (hash) => {
							const bytes = await release.asset(hash);
							let binary = "";
							for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
							return new File([btoa(binary)], hash, { type: byHash.get(hash)?.contentType ?? "application/null" });
						}),
					);
					const form = new FormData();
					for (const file of files) form.append(file.name, file);
					const result = await cf.withJwt<{ jwt?: string }>("/workers/assets/upload?base64=true", session.jwt, form);
					if (result?.jwt) jwt = result.jwt;
				}
			}),
		);
		return jwt;
	});

	await timed(log, "worker", async () => {
		const modules = await release.modules();
		const metadata = {
			main_module: manifest.mainModule,
			compatibility_date: manifest.compatibilityDate,
			compatibility_flags: manifest.compatibilityFlags,
			bindings: [
				{ name: "SITE_ID", type: "plain_text", text: site.siteId },
				{ name: "EMDASH_SITE_URL", type: "plain_text", text: url },
				// The front this Worker carries; the fleet update reads it back and keeps it.
				...(manifest.front ? [{ name: "FRONT_VERSION", type: "plain_text", text: manifest.front }, { name: "ENGINE_VERSION", type: "plain_text", text: manifest.version }] : []),
				...Object.entries(manifest.exports)
					.filter(([, e]) => e.type === "durable-object")
					.map(([className]) => ({ name: "EMDASH_ROOMS", type: "durable_object_namespace", class_name: className })),
				{ name: "MEDIA", type: "r2_bucket", bucket_name: bucket },
				{ name: "DB", type: "d1", id: site.databaseId },
				{ name: "IMAGES", type: "images" },
				{ name: "ASSETS", type: "assets" },
			],
			exports: manifest.exports,
			assets: { jwt: completionJwt, config: manifest.headers ? { _headers: manifest.headers } : {} },
			observability: { enabled: true },
		};
		const form = new FormData();
		form.append("metadata", JSON.stringify(metadata));
		for (const [name, source] of Object.entries(modules)) {
			form.append(name, new File([source], name, { type: "application/javascript+module" }));
		}
		await cf.call("PUT", `/workers/scripts/${script}`, form);
		await Promise.all([
			cf.call("PUT", `/workers/scripts/${script}/schedules`, manifest.crons.map((cron) => ({ cron }))),
			cf.call("POST", `/workers/scripts/${script}/subdomain`, { enabled: true, previews_enabled: false }),
		]);
	});
}

// ---------------------------------------------------------------------------------------
// First request, setup, sign-in

/**
 * Wait until the Worker answers on its workers.dev name. Edge errors (the name is not
 * routed yet) never reached the Worker, so retrying them is safe. A response from the
 * Worker ends the wait: a new site must never receive two concurrent first requests,
 * because without an imported database the first one runs EmDash's migrations.
 */
async function firstRequest(url: string, timeoutMs: number): Promise<unknown> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const response = await fetch(`${url}/_emdash/api/setup/status`, { headers: { "cache-control": "no-store" } });
		const text = await response.text();
		const edge = /^error code: \d+/.test(text) || (response.status === 404 && !text.includes("success"));
		if (!edge) {
			if (!response.ok) throw new Error(`first request → ${response.status}: ${text.slice(0, 300)}`);
			return JSON.parse(text);
		}
		if (Date.now() > deadline) throw new Error(`site did not come up: ${response.status} ${text.slice(0, 120)}`);
		await sleep(400);
	}
}

/** EmDash's setup. The template accepts it only with a platform administrator token. */
async function runSetup(siteId: string, jwk: SigningJwk, title: string, tagline: string): Promise<void> {
	const { url } = siteNames(siteId);
	for (let step = 0; step < 30; step += 1) {
		const response = await fetch(`${url}/_emdash/api/setup`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-emdash-request": "1", "x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY) },
			body: JSON.stringify({ title, tagline, includeContent: true }),
		});
		if (response.status === 409) return; // already set up
		const body = (await response.json().catch(() => ({}))) as { data?: { complete?: boolean }; complete?: boolean };
		if (!response.ok) throw new Error(`setup → ${response.status}: ${JSON.stringify(body).slice(0, 300)}`);
		if (body.data?.complete !== false && body.complete !== false) return;
	}
	throw new Error("setup did not complete in 30 steps");
}

export async function siteApi<T>(siteId: string, jwk: SigningJwk, path: string, init: RequestInit = {}): Promise<T> {
	const { url } = siteNames(siteId);
	const response = await fetch(`${url}${path}`, {
		...init,
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY),
			...(init.headers ?? {}),
		},
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${response.status}: ${text.slice(0, 300)}`);
	const body = JSON.parse(text) as { data?: T };
	return (body.data ?? body) as T;
}

export async function mintMcpToken(siteId: string, jwk: SigningJwk): Promise<string> {
	const created = await siteApi<{ token?: string }>(siteId, jwk, "/_emdash/api/admin/api-tokens", {
		method: "POST",
		body: JSON.stringify({ name: "weareheadless webmaster", scopes: WEBMASTER_SCOPES }),
	});
	if (!created.token) throw new Error("the site returned no API token");
	return created.token;
}

/**
 * After a release is uploaded, add what the new template declares and the site lacks
 * (collections, fields, section types, their starting entries). Additive only; see
 * site/src/pages/wh-schema-sync.ts. Waits until the site serves the new version: until then
 * the route is missing (404).
 */
/** Put a design (src/designs/<id> in the template) on a site: theme, menus, pages, starter entries. */
export async function applyDesign(siteId: string, jwk: SigningJwk, design: string, attempt = 1): Promise<unknown> {
	const { url } = siteNames(siteId);
	// Straight after an upload the previous version can still answer; try again shortly.
	if (attempt > 1) await sleep(3000);
	const response = await fetch(`${url}/wh-apply-design`, {
		method: "POST",
		headers: { "x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY), "content-type": "application/json", "cache-control": "no-store" },
		body: JSON.stringify({ design }),
	});
	const text = await response.text();
	if (!response.ok && attempt < 3 && response.status >= 500) return applyDesign(siteId, jwk, design, attempt + 1);
	if (!response.ok) throw new Error(`apply design → ${response.status}: ${text.slice(0, 300)}`);
	return JSON.parse(text);
}

export async function syncSiteSchema(siteId: string, jwk: SigningJwk, timeoutMs = 90_000): Promise<unknown> {
	const { url } = siteNames(siteId);
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const response = await fetch(`${url}/wh-schema-sync`, {
			method: "POST",
			headers: { "x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY), "cache-control": "no-store" },
		});
		const text = await response.text();
		if (response.ok) return JSON.parse(text);
		if (response.status !== 404 || Date.now() > deadline) throw new Error(`schema sync → ${response.status}: ${text.slice(0, 300)}`);
		await sleep(1500);
	}
}

// ---------------------------------------------------------------------------------------
// The whole thing

export type CreateSiteInput = {
	siteId: string;
	title: string;
	tagline?: string;
	signingJwk: SigningJwk;
	/** Default true. False lets the first request migrate: only the release step does that. */
	importEmptyDb?: boolean;
	/** Default true. False stops after the first request (the release step's snapshot). */
	setUp?: boolean;
	log?: Log;
};

export type CreatedSite = { siteId: string; url: string; databaseId: string; mcpToken: string | null; ms: number };

export async function createSite(cf: Cloudflare, release: Release, input: CreateSiteInput): Promise<CreatedSite> {
	const started = Date.now();
	const { log } = input;
	const names = siteNames(input.siteId);
	const importDb = input.importEmptyDb !== false;
	if (importDb && !release.manifest.hasEmptyDb) throw new Error(`release ${release.manifest.version} has no empty database`);

	const [databaseId] = await Promise.all([
		timed(log, "database", async () => {
			const id = await createDatabase(cf, names.database);
			if (importDb) await importSql(cf, id, await release.emptyDb());
			return id;
		}),
		timed(log, "bucket", () => cf.call("POST", "/r2/buckets", { name: names.bucket })),
	]);
	await uploadSiteScript(cf, release, { siteId: input.siteId, databaseId }, log);
	await timed(log, "first request", () => firstRequest(names.url, importDb ? 60_000 : 180_000));
	if (input.setUp === false) return { siteId: input.siteId, url: names.url, databaseId, mcpToken: null, ms: Date.now() - started };

	await timed(log, "setup", () => runSetup(input.siteId, input.signingJwk, input.title, input.tagline ?? ""));
	await timed(log, "sign in", () => siteApi(input.siteId, input.signingJwk, "/_emdash/api/auth/me"));
	const mcpToken = await timed(log, "mcp token", () => mintMcpToken(input.siteId, input.signingJwk));
	return { siteId: input.siteId, url: names.url, databaseId, mcpToken, ms: Date.now() - started };
}

/** Remove a site's Worker, database and bucket. Irreversible: the caller confirms first. */
export async function deleteSite(cf: Cloudflare, siteId: string): Promise<void> {
	const names = siteNames(siteId);
	const ignoreMissing = (error: unknown) => {
		if (error instanceof CloudflareError && error.status === 404) return;
		throw error;
	};
	await cf.call("DELETE", `/workers/scripts/${names.script}?force=true`).catch(ignoreMissing);
	const databaseId = await findDatabase(cf, names.database);
	if (databaseId) await cf.call("DELETE", `/d1/database/${databaseId}`).catch(ignoreMissing);
	try {
		for (;;) {
			const objects = await cf.call<{ key: string }[]>("GET", `/r2/buckets/${names.bucket}/objects?per_page=1000`);
			if (!objects.length) break;
			await Promise.all(objects.map((o) => cf.call("DELETE", `/r2/buckets/${names.bucket}/objects/${encodeURIComponent(o.key)}`)));
		}
		await cf.call("DELETE", `/r2/buckets/${names.bucket}`);
	} catch (error) {
		ignoreMissing(error);
	}
}
