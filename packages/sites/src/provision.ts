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
/**
 * Every site's Worker lives in this Workers for Platforms dispatch namespace (no 500-Worker cap);
 * the dispatch Worker (dispatch/) routes a hostname to it. Sites created before the move live as
 * account Workers on workers.dev until migrate-to-namespace.mjs moves them.
 */
export const SITES_NAMESPACE = "wh-sites";
/** One call to a site's own API: long enough for a design's worth of writes, short enough to fail. */
const SITE_API_MS = 60_000;
/**
 * The platform address of a site in the namespace: https://<id>.<SITES_DOMAIN>, served by the
 * dispatch Worker (its SITES_DOMAIN var must match). null until the domain is chosen: then
 * sites keep their workers.dev address.
 */
export const SITES_DOMAIN: string | null = "weareheadless.site";
export type Placement = "namespace" | "account";

/** The API path of a site's Worker script, wherever it lives. */
export function scriptPath(script: string, placement: Placement): string {
	return placement === "namespace" ? `/workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts/${script}` : `/workers/scripts/${script}`;
}

/** Where a site's Worker lives today: in the namespace, on the account, or nowhere. */
export async function sitePlacement(cf: Cloudflare, siteId: string): Promise<Placement | null> {
	const { script } = siteNames(siteId);
	for (const placement of ["namespace", "account"] as const) {
		try {
			await cf.call("GET", `${scriptPath(script, placement)}/settings`);
			return placement;
		} catch (error) {
			if (!(error instanceof CloudflareError && error.status === 404)) throw error;
		}
	}
	return null;
}

/**
 * Where a Worker script with this exact name lives, when it is not a platform `wh-site-*` Worker.
 * A worker-hosted site (provider `worker`) runs its own Worker named by its script (for example
 * `alaguillotine`), so a fleet engine update must recognise and skip it rather than treat the
 * missing `wh-site-*` Worker as an error or deploy the platform engine over it.
 */
export async function ownWorkerPlacement(cf: Cloudflare, script: string): Promise<Placement | null> {
	for (const placement of ["namespace", "account"] as const) {
		try {
			await cf.call("GET", `${scriptPath(script, placement)}/settings`);
			return placement;
		} catch (error) {
			if (!(error instanceof CloudflareError && error.status === 404)) throw error;
		}
	}
	return null;
}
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
	const legacyUrl = `https://${script}.${WORKERS_SUBDOMAIN}.workers.dev`;
	return { script, database: script, bucket: `${script}-media`, url: SITES_DOMAIN ? `https://${siteId}.${SITES_DOMAIN}` : legacyUrl, legacyUrl };
}

/** New sites go into the namespace once the platform domain is set. */
export const DEFAULT_PLACEMENT: Placement = SITES_DOMAIN ? "namespace" : "account";

/** A site's address where its Worker lives: workers.dev for an account Worker, else its platform address. */
export function siteUrl(siteId: string, placement: Placement): string {
	const names = siteNames(siteId);
	return placement === "account" ? names.legacyUrl : names.url;
}

/** Every site, with where its Worker lives (namespace first: a site mid-move counts once). */
export async function listSites(cf: Cloudflare): Promise<{ siteId: string; placement: Placement }[]> {
	const found = new Map<string, Placement>();
	const inNamespace = await cf.call<{ id: string }[]>("GET", `/workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts`);
	const onAccount = await cf.call<{ id: string }[]>("GET", "/workers/scripts");
	for (const [list, placement] of [[inNamespace, "namespace"], [onAccount, "account"]] as const) {
		for (const { id } of list) if (id.startsWith("wh-site-") && !found.has(id.slice(8))) found.set(id.slice(8), placement);
	}
	return [...found].map(([siteId, placement]) => ({ siteId, placement }));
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
export async function siteFront(cf: Cloudflare, siteId: string, placement?: Placement): Promise<string | null> {
	const where = placement ?? (await sitePlacement(cf, siteId)) ?? "namespace";
	const settings = await cf.call<{ bindings: { name: string; type: string; text?: string }[] }>("GET", `${scriptPath(siteNames(siteId).script, where)}/settings`);
	return settings.bindings.find((binding) => binding.name === "FRONT_VERSION")?.text ?? null;
}

/** The engine version a site's Worker carries (its ENGINE_VERSION binding), or null before the split. */
export async function siteEngine(cf: Cloudflare, siteId: string, placement?: Placement): Promise<string | null> {
	const where = placement ?? (await sitePlacement(cf, siteId)) ?? "namespace";
	const settings = await cf.call<{ bindings: { name: string; type: string; text?: string }[] }>("GET", `${scriptPath(siteNames(siteId).script, where)}/settings`);
	return settings.bindings.find((binding) => binding.name === "ENGINE_VERSION")?.text ?? null;
}

/** Upload the release as the site's Worker. Used for creation and for every template update. */
export async function uploadSiteScript(
	cf: Cloudflare,
	release: Release,
	site: { siteId: string; databaseId: string; placement?: Placement; url?: string },
	log?: Log,
): Promise<void> {
	const names = siteNames(site.siteId);
	const { script, bucket } = names;
	const placement = site.placement ?? DEFAULT_PLACEMENT;
	const url = site.url ?? siteUrl(site.siteId, placement);
	const path = scriptPath(script, placement);
	const { manifest } = release;

	// Static assets: the API answers with the hashes it does not already have.
	const completionJwt = await timed(log, "assets", async () => {
		const manifestBody = Object.fromEntries(Object.entries(manifest.assets).map(([path, a]) => [path, { hash: a.hash, size: a.size }]));
		const session = await cf.call<{ jwt: string; buckets?: string[][] }>("POST", `${path}/assets-upload-session`, {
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
				...(manifest.durableObjects ?? Object.entries(manifest.exports).filter(([, e]) => e.type === "durable-object").map(([className]) => ({ name: "EMDASH_ROOMS", class_name: className }))).map((binding) => ({
					name: binding.name,
					type: "durable_object_namespace",
					class_name: binding.class_name,
				})),
				{ name: "MEDIA", type: "r2_bucket", bucket_name: bucket },
				{ name: "DB", type: "d1", id: site.databaseId },
				{ name: "IMAGES", type: "images" },
				{ name: "ASSETS", type: "assets" },
			],
			exports: manifest.exports,
			assets: { jwt: completionJwt, config: manifest.headers ? { _headers: manifest.headers } : {} },
			observability: { enabled: true },
			// Namespace scripts are found by tag (site, engine, front); at most eight.
			...(placement === "namespace" ? { tags: [`site:${site.siteId}`, `engine:${manifest.version}`, ...(manifest.front ? [`front:${manifest.front}`] : [])] } : {}),
		};
		const form = new FormData();
		form.append("metadata", JSON.stringify(metadata));
		for (const [name, source] of Object.entries(modules)) {
			form.append(name, new File([source], name, { type: "application/javascript+module" }));
		}
		await cf.call("PUT", path, form);
		// A namespace script has no cron and no workers.dev: the site's clock (a Durable Object)
		// and the dispatch Worker replace them.
		if (placement === "account") {
			await Promise.all([
				cf.call("PUT", `${path}/schedules`, manifest.crons.map((cron) => ({ cron }))),
				cf.call("POST", `${path}/subdomain`, { enabled: true, previews_enabled: false }),
			]);
		}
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
async function runSetup(siteId: string, jwk: SigningJwk, title: string, tagline: string, url = siteNames(siteId).url): Promise<void> {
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

/**
 * A refusal from the site's own API, carrying the status so a caller can tell one kind of answer
 * from another. A collection the site does not have answers 404; without the status a reader can
 * only choose between "empty" and "failed" by guessing from the message.
 */
export class SiteApiError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
		this.name = "SiteApiError";
	}
}

export async function siteApi<T>(siteId: string, jwk: SigningJwk, path: string, init: RequestInit = {}, url = siteNames(siteId).url): Promise<T> {
	const response = await fetch(`${url}${path}`, {
		...init,
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY),
			...(init.headers ?? {}),
		},
		// A site that stops answering must fail this call, not hold whatever awaited it: a chat
		// turn or a first build waits on these, and an unanswered request there has no ceiling.
		signal: init.signal ?? AbortSignal.timeout(SITE_API_MS),
	});
	const text = await response.text();
	if (!response.ok) throw new SiteApiError(`${init.method ?? "GET"} ${path} → ${response.status}: ${text.slice(0, 300)}`, response.status);
	const body = JSON.parse(text) as { data?: T };
	return (body.data ?? body) as T;
}

export async function mintMcpToken(siteId: string, jwk: SigningJwk, url = siteNames(siteId).url): Promise<string> {
	const created = await siteApi<{ token?: string }>(
		siteId,
		jwk,
		"/_emdash/api/admin/api-tokens",
		{ method: "POST", body: JSON.stringify({ name: "weareheadless webmaster", scopes: WEBMASTER_SCOPES }) },
		url,
	);
	if (!created.token) throw new Error("the site returned no API token");
	return created.token;
}

/**
 * Wait until the site's Worker answers as the expected engine. Right after an upload the
 * previous version keeps answering for ~20 s and carries the same routes, so a request sent
 * too early would run the old engine's work. Every engine response carries its version in
 * x-wh-engine (compose/main.mjs), and the setup status route is on the engine and always
 * present.
 */
async function waitForEngine(url: string, engine: string, deadline: number): Promise<void> {
	for (;;) {
		const response = await fetch(`${url}/_emdash/api/setup/status`, { headers: { "cache-control": "no-store" } }).catch(() => null);
		if (response?.headers.get("x-wh-engine") === engine) return;
		if (Date.now() > deadline) throw new Error(`site did not serve engine ${engine} in time`);
		await sleep(1500);
	}
}

/**
 * After a release is uploaded, add what the new template declares and the site lacks
 * (collections, fields, section types, their starting entries). Additive only; see
 * site/src/pages/wh-schema-sync.ts. Waits until the site serves the new version: until then
 * the route is missing (404).
 */
/** Put a design (src/designs/<id> in the template) on a site: theme, menus, pages, starter entries. */
export async function applyDesign(siteId: string, jwk: SigningJwk, design: string, attempt = 1, url = siteNames(siteId).url, expectedEngine?: string): Promise<unknown> {
	// Straight after an upload the previous version can still answer; try again shortly.
	if (attempt > 1) await sleep(3000);
	// The old version carries the same route: wait for the release before asking for the design.
	else if (expectedEngine) await waitForEngine(url, expectedEngine, Date.now() + 90_000);
	const response = await fetch(`${url}/wh-apply-design`, {
		method: "POST",
		headers: { "x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY), "content-type": "application/json", "cache-control": "no-store" },
		body: JSON.stringify({ design }),
	});
	const text = await response.text();
	if (!response.ok && attempt < 3 && response.status >= 500) return applyDesign(siteId, jwk, design, attempt + 1, url, expectedEngine);
	if (!response.ok) throw new Error(`apply design → ${response.status}: ${text.slice(0, 300)}`);
	return JSON.parse(text);
}

export async function syncSiteSchema(siteId: string, jwk: SigningJwk, timeoutMs = 90_000, url = siteNames(siteId).url, expectedEngine?: string): Promise<unknown> {
	const deadline = Date.now() + timeoutMs;
	// The previous version keeps answering for ~20 s after an upload and carries the same
	// route; its seed would miss what the release adds. Wait for the release to answer first.
	if (expectedEngine) await waitForEngine(url, expectedEngine, deadline);
	for (;;) {
		const response = await fetch(`${url}/wh-schema-sync`, {
			method: "POST",
			headers: { "x-weareheadless-auth": await siteToken(jwk, siteId, PLATFORM_IDENTITY), "cache-control": "no-store" },
		});
		const text = await response.text();
		const engine = response.headers.get("x-wh-engine");
		// A different edge can still serve the old version after the wait; retry until the
		// response itself is from the expected engine.
		if (expectedEngine && engine !== expectedEngine) {
			if (Date.now() > deadline) throw new Error(`schema sync → engine ${engine ?? "(none)"} answered, expected ${expectedEngine}`);
			await sleep(1500);
			await waitForEngine(url, expectedEngine, deadline);
			continue;
		}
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
	/** Default DEFAULT_PLACEMENT. */
	placement?: Placement;
	/** Override the site's URL (a test hostname); default siteNames().url. */
	url?: string;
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
		// A rebuild or a retried creation keeps the site's bucket (its photos): reuse it.
		timed(log, "bucket", () =>
			cf.call("POST", "/r2/buckets", { name: names.bucket }).catch((error) => {
				if (!(error instanceof CloudflareError && error.status === 409 && /already exists/i.test(error.message))) throw error;
			}),
		),
	]);
	const url = input.url ?? siteUrl(input.siteId, input.placement ?? DEFAULT_PLACEMENT);
	await uploadSiteScript(cf, release, { siteId: input.siteId, databaseId, placement: input.placement ?? DEFAULT_PLACEMENT, url }, log);
	await timed(log, "first request", () => firstRequest(url, importDb ? 60_000 : 180_000));
	if (input.setUp === false) return { siteId: input.siteId, url, databaseId, mcpToken: null, ms: Date.now() - started };

	await timed(log, "setup", () => runSetup(input.siteId, input.signingJwk, input.title, input.tagline ?? "", url));
	await timed(log, "sign in", () => siteApi(input.siteId, input.signingJwk, "/_emdash/api/auth/me", {}, url));
	const mcpToken = await timed(log, "mcp token", () => mintMcpToken(input.siteId, input.signingJwk, url));
	return { siteId: input.siteId, url, databaseId, mcpToken, ms: Date.now() - started };
}

/**
 * Remove a site's Worker, database and bucket. Irreversible: the caller confirms first.
 * keepMedia keeps the bucket (the owner's photos, sessions): a rebuild or a retried creation
 * makes the site again around it. A deleted bucket's name is blocked for a minute anyway.
 */
export async function deleteSite(cf: Cloudflare, siteId: string, options: { keepMedia?: boolean } = {}): Promise<void> {
	const names = siteNames(siteId);
	const ignoreMissing = (error: unknown) => {
		if (error instanceof CloudflareError && error.status === 404) return;
		throw error;
	};
	await Promise.all((["namespace", "account"] as const).map((placement) => cf.call("DELETE", `${scriptPath(names.script, placement)}?force=true`).catch(ignoreMissing)));
	const databaseId = await findDatabase(cf, names.database);
	if (databaseId) await cf.call("DELETE", `/d1/database/${databaseId}`).catch(ignoreMissing);
	if (options.keepMedia) return;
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
