/**
 * The site's Worker, composed of two parts that are built and versioned apart:
 *   engine/  EmDash, the content manager, MCP and the platform's endpoints (updated by releases)
 *   front/   the owner's public site (never rebuilt or replaced by an engine release)
 * The front reads content only through the engine's content contract, called in process.
 * This file belongs to the engine release.
 */
import Engine from "./engine/entry.mjs";
import front from "./front/entry.mjs";
import { handleStagedServing, loadStagedManifest, serveStagedBlob } from "./staged.mjs";
import { handleWithdrawnGate } from "./withdrawn-gate.mjs";

// Durable Object classes and anything else the engine exports.
export * from "./engine/entry.mjs";

const ENGINE = Symbol.for("weareheadless:engine");
// The public form intake and booking-request surface (`/api/forms/<slug>`, `/booking/<id>`) are
// platform engine mechanisms: they read the site's own content and keep the legacy URLs working
// after a switch.
const ENGINE_PATHS = ["/_emdash", "/_astro/", "/_image", "/_server-islands", "/wh-", "/sitemap", "/robots.txt", "/.well-known/", "/api/forms/", "/booking/"];
// Compatibility until 2027-01-01 (14 days after the 2026-12-18 rename): a form page cached before
// the generic path answers 308 to `/api/forms/<slug>`. A 308 keeps the method and body, so a
// cached POST still reaches the new endpoint. Delete this block after that date.
const COMPAT_FORM_PREFIX = "/api/helloada/forms/";
const CONTRACT = "/wh-content-";

// /favicon.ico is the site's own icon, taken from the front's static files (the owner's repo can
// carry a favicon.ico, favicon.png, favicon.svg or icon.svg under /_front/). Only a site whose
// front carries none gets the engine's neutral placeholder — never the platform's own mark.
// The engine placeholder is stored under /_engine/ so it can never answer /favicon.ico directly.
const FRONT_ICONS = ["/_front/favicon.ico", "/_front/favicon.png", "/_front/favicon.svg", "/_front/icon.svg"];
const FALLBACK_ICON = "/_engine/favicon.ico";

async function siteIcon(request, env) {
	const url = new URL(request.url);
	const method = request.method === "HEAD" ? "HEAD" : "GET";
	const assets = env.ASSETS;
	const manifest = await loadStagedManifest(env);
	if (manifest) {
		for (const path of FRONT_ICONS) {
			const entry = manifest.byPath.get(path);
			if (!entry || !entry.contentType.startsWith("image/")) continue;
			const response = await serveStagedBlob(request, env, entry, { immutable: false });
			if (response.status === 200 || response.status === 304) return response;
			await response.body?.cancel?.();
		}
	}
	if (assets) {
		for (const path of FRONT_ICONS) {
			const response = await assets.fetch(new Request(new URL(path, url), { method }));
			const type = response.headers.get("content-type") ?? "";
			if (response.status === 200 && type.startsWith("image/")) return response;
			await response.body?.cancel?.();
		}
		const fallback = await assets.fetch(new Request(new URL(FALLBACK_ICON, url), { method }));
		if (fallback.status === 200) return fallback;
	}
	return new Response("Not found", { status: 404 });
}

/** Which engine and front answered (headers only; the page bytes are the front's). */
function stamp(response, env) {
	if (response.status === 101 || response.webSocket) return response;
	const headers = new Headers(response.headers);
	headers.set("x-wh-engine", env.ENGINE_VERSION ?? "");
	headers.set("x-wh-front", env.FRONT_VERSION ?? "");
	// Reconstructing a response resets Workers' encodeBody option to automatic; a response that
	// already declares Content-Encoding carries its stored bytes and must stay manual.
	const init = { status: response.status, statusText: response.statusText, headers };
	if (headers.has("content-encoding")) init.encodeBody = "manual";
	return new Response(response.body, init);
}

export default class SiteWorker extends Engine {
	async fetch(request) {
		const url = new URL(request.url);
		const { pathname } = url;
		// The contract is called in process only.
		if (pathname.startsWith(CONTRACT)) return new Response("Not found", { status: 404 });
		if (pathname.startsWith(COMPAT_FORM_PREFIX)) {
			const target = `/api/forms/${pathname.slice(COMPAT_FORM_PREFIX.length)}${url.search}`;
			return stamp(new Response(null, { status: 308, headers: { location: target, "cache-control": "no-store" } }), this.env);
		}
		// Staged assets (and the media-route refusal): resolved against the installed release in
		// the site's own R2 before any front/engine route, so staging is invisible.
		const staged = await handleStagedServing(request, this.env);
		if (staged) return stamp(staged, this.env);
		if (pathname === "/favicon.ico" && (request.method === "GET" || request.method === "HEAD")) {
			return stamp(await siteIcon(request, this.env), this.env);
		}
		if (ENGINE_PATHS.some((prefix) => pathname.startsWith(prefix))) return stamp(await super.fetch(request), this.env);
		// A withdrawn listing's declared detail route answers 410 before the front's 404; every
		// other path (and every site without a collection declaration) falls through untouched.
		const withdrawn = await handleWithdrawnGate(request, this.env);
		if (withdrawn) return stamp(withdrawn, this.env);
		globalThis[ENGINE] = (inner) => super.fetch(inner);
		const response = await front.fetch(request, this.env, this.ctx);
		// A redirect the site configured (EmDash's redirects table) must reach front paths too,
		// but the engine's redirect middleware only runs on engine routes. So when the front has
		// no page, ask the engine once: a 3xx from its middleware is the redirect, anything else
		// leaves the front's own 404 untouched (byte-identical — the release gate compares 404
		// pages). GET/HEAD only, so a request body is never read twice.
		if (response.status === 404 && (request.method === "GET" || request.method === "HEAD")) {
			const redirected = await super.fetch(request);
			if (redirected.status >= 300 && redirected.status < 400) return stamp(redirected, this.env);
		}
		return stamp(response, this.env);
	}
}
