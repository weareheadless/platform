/**
 * The dispatch Worker: the one front door for every hosted site.
 *
 * A request's hostname names the site; the site's Worker (wh-site-<id>) lives in the
 * Workers for Platforms namespace bound as SITES. Two kinds of hostname:
 *   <id>.<SITES_DOMAIN>   the platform address every site has, parsed (no lookup, so a new
 *                         site answers the moment its Worker is uploaded)
 *   anything else         an owner's own domain, looked up in HOSTS (KV, hostname → site id),
 *                         written by the app when the owner connects it
 * When a site has its own domain, HOSTS also holds `canonical:<id>` → that hostname, and the
 * platform address redirects there, so search engines see one site.
 *
 * Public pages are cached here for visitors (a site's own Worker has no cache in the
 * namespace): HTML only, for at most PAGE_TTL seconds, never for a signed-in editor, an engine
 * path or the owner's view in the app (its frame asks with Sec-Fetch-Dest: iframe), so a change
 * shows at once in the app and reaches visitors within a minute. A request asking `no-cache`
 * (a browser's hard reload, the publish verifier) skips the stored copy and refreshes it.
 *
 * Holds no site state and no credentials; the same code for every site.
 */
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
/** A review host label: `r` plus 80 bits in lowercase base32. Reserved, never a site id. */
const REVIEW_LABEL = /^r[a-z2-7]{16}$/;
const REVIEW_VALUE = /^review:([A-Za-z0-9_-]{1,64}):(rev-(?:[0-9a-f]{12}|[0-9a-f]{16}))$/;
/** A working-copy host label: `w` plus 80 bits in lowercase base32. Reserved, never a site id. */
const WORKING_LABEL = /^w[a-z2-7]{16}$/;
const WORKING_VALUE = /^working:([A-Za-z0-9_-]{1,64}):([a-z0-9][a-z0-9-]{1,40}[a-z0-9])$/;
const FORWARD_HEADERS = ["accept", "accept-language", "range", "if-none-match", "if-modified-since", "user-agent"];
const LOOKUP_TTL = 300;
const PAGE_TTL = 60;
/**
 * Paths the engine serves for itself and for the app: the content manager, its sign-in and API,
 * and the built assets an engine page asks for by root-relative path. They are never
 * canonical-redirected (an asset is not a page; a redirect also leaves the admin's own origin,
 * which its `default-src 'self'` CSP then refuses) and never cached as visitor pages.
 */
const ENGINE = ["/_emdash", "/wh-", "/_image", "/_server-islands", "/_astro", "/_actions"];

/** A visitor's plain page view: the only kind of request answered from the cache. */
function cacheable(request, url) {
	if (request.method !== "GET") return false;
	if (ENGINE.some((prefix) => url.pathname.startsWith(prefix))) return false;
	if (request.headers.get("sec-fetch-dest") === "iframe" || request.headers.has("authorization")) return false;
	const cookie = request.headers.get("cookie") ?? "";
	return !/session|emdash|astro/i.test(cookie);
}

const MISSING_WORKER = /^Worker not found|has been deleted via a force-delete/i;

function notFound() {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No site here</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#04050a;color:#e8ecf4;font:16px/1.5 system-ui,sans-serif}p{color:#8a93a6}a{color:#22e6f0}</style><main><h1>No site here yet</h1><p>This address isn't connected to a site. <a href="https://weareheadless.com">weareheadless</a></p></main>`,
		{ status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);
}

/** The service token for the sandbox Worker, from a plain secret or a Secrets Store binding. */
async function sandboxToken(env) {
	const value = env.SANDBOX_TOKEN;
	if (typeof value === "string") return value.trim();
	if (value && typeof value.get === "function") {
		try {
			const resolved = await value.get();
			return typeof resolved === "string" ? resolved.trim() : "";
		} catch {
			return "";
		}
	}
	return "";
}

/**
 * Every answer from a review host is private, uncacheable and untransformed.
 *
 * `no-transform` keeps Cloudflare itself from rewriting the review's document — the same bytes
 * the staged build produced — and from injecting the zone's analytics beacon into a capability
 * host that operates inside an opaque-origin frame.
 */
function privateAnswer(response) {
	const wrapped = new Response(response.body, response);
	wrapped.headers.set("x-robots-tag", "noindex");
	wrapped.headers.set("cache-control", "no-store, no-transform");
	wrapped.headers.set("referrer-policy", "no-referrer");
	return wrapped;
}

/**
 * A held review's own host. Its label is a random capability, not a site id: the HOSTS entry
 * names the review's tenant and revision, and the request goes to the sandbox Worker over the
 * service binding with the platform's service credential. Dispatch never probes a site Worker
 * for a label it cannot find, and never caches a review answer.
 */
async function reviewHost(request, url, env) {
	const method = request.method.toUpperCase();
	if (method !== "GET" && method !== "HEAD") {
		return privateAnswer(
			new Response("A review host is read-only.", {
				status: 405,
				headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" },
			}),
		);
	}
	const mapped = (await env.HOSTS.get(url.hostname))?.trim() ?? "";
	const matched = REVIEW_VALUE.exec(mapped);
	if (!matched) return privateAnswer(notFound());
	const [, tenant, identity] = matched;
	const token = await sandboxToken(env);
	if (!token) {
		return privateAnswer(Response.json({ error: "review routing is not configured" }, { status: 503 }));
	}
	const headers = new Headers();
	for (const name of ["accept", "accept-language", "range", "if-none-match", "if-modified-since", "user-agent"]) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	headers.set("x-sandbox-token", token);
	headers.set("x-tenant", tenant);
	const target = `https://${url.hostname}/review-root/${identity}${url.pathname}${url.search}`;
	try {
		const answer = await env.SANDBOX.fetch(
			new Request(target, { method, headers, redirect: "manual" }),
		);
		return privateAnswer(answer);
	} catch (error) {
		console.error("[dispatch] review host request failed", error);
		return privateAnswer(Response.json({ error: "the review host could not be reached" }, { status: 502 }));
	}
}

/**
 * A site's working-copy host: the capability label points at one tenant and site in HOSTS, and
 * the request goes to the sandbox Worker which forwards it natively to the container's `/live`
 * dev server. Read-only, never cached, no path rewriting: root-relative references resolve on
 * the host that served the document.
 */
async function workingHost(request, url, env) {
	const method = request.method.toUpperCase();
	if (method !== "GET" && method !== "HEAD") {
		return privateAnswer(
			new Response("A working-copy host is read-only.", {
				status: 405,
				headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" },
			}),
		);
	}
	const mapped = (await env.HOSTS.get(url.hostname))?.trim() ?? "";
	const matched = WORKING_VALUE.exec(mapped);
	if (!matched) return privateAnswer(notFound());
	const [, tenant, siteId] = matched;
	const token = await sandboxToken(env);
	if (!token) {
		return privateAnswer(Response.json({ error: "working-copy routing is not configured" }, { status: 503 }));
	}
	const headers = new Headers();
	for (const name of FORWARD_HEADERS) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	headers.set("x-sandbox-token", token);
	headers.set("x-tenant", tenant);
	const target = `https://${url.hostname}/working-root/${siteId}${url.pathname}${url.search}`;
	try {
		const answer = await env.SANDBOX.fetch(
			new Request(target, { method, headers, redirect: "manual" }),
		);
		return privateAnswer(answer);
	} catch (error) {
		console.error("[dispatch] working host request failed", error);
		return privateAnswer(Response.json({ error: "the working copy could not be reached" }, { status: 502 }));
	}
}

async function siteFor(hostname, env) {
	const suffix = `.${env.SITES_DOMAIN}`;
	if (hostname.endsWith(suffix)) {
		const id = hostname.slice(0, -suffix.length);
		return { id, platform: true };
	}
	const host = hostname.startsWith("www.") ? hostname.slice(4) : hostname;
	const id = (await env.HOSTS.get(host, { cacheTtl: LOOKUP_TTL })) ?? (host !== hostname ? null : await env.HOSTS.get(`www.${host}`, { cacheTtl: LOOKUP_TTL }));
	return id ? { id, platform: false, host } : null;
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		// The sites domain itself is no site: it points at the product.
		if (url.hostname === env.SITES_DOMAIN || url.hostname === `www.${env.SITES_DOMAIN}`) return Response.redirect("https://weareheadless.com/", 301);
		// A review host is dispatched from its own label before any site lookup and before the page
		// cache, canonical redirects and engine-path rules: a review is never a site and is never cached.
		const suffix = `.${env.SITES_DOMAIN}`;
		if (url.hostname.endsWith(suffix)) {
			const label = url.hostname.slice(0, -suffix.length);
			if (REVIEW_LABEL.test(label)) return reviewHost(request, url, env);
			if (WORKING_LABEL.test(label)) return workingHost(request, url, env);
		}
		const site = await siteFor(url.hostname, env);
		if (!site || !SITE_ID.test(site.id)) return notFound();

		// One address per site: whichever host reached us (the platform address or the owner's
		// own domain), if the site declares a canonical host and this isn't it, send the visitor
		// there with the same path and query. Engine paths and their assets stay on the host that
		// asked, because the app and the editor use them (and the editor's assets are relative to
		// the page it is served from).
		if (!ENGINE.some((prefix) => url.pathname.startsWith(prefix))) {
			const canonical = await env.HOSTS.get(`canonical:${site.id}`, { cacheTtl: LOOKUP_TTL });
			if (canonical && canonical !== url.hostname) {
				// Never let a browser keep this redirect forever: a route that moved once (the
				// admin's assets did) must be able to move back without a user hard-reloading.
				return new Response(null, {
					status: 301,
					headers: { location: `https://${canonical}${url.pathname}${url.search}`, "cache-control": "no-store" },
				});
			}
		}

		let worker;
		try {
			worker = env.SITES.get(`wh-site-${site.id}`);
		} catch {
			return notFound();
		}
		const cache = caches.default;
		const useCache = cacheable(request, url);
		const skipCache = /no-cache/i.test(request.headers.get("cache-control") ?? "") || /no-cache/i.test(request.headers.get("pragma") ?? "");
		const key = new Request(url.toString(), { method: "GET" });
		if (useCache && !skipCache) {
			const hit = await cache.match(key);
			if (hit) {
				const response = new Response(hit.body, hit);
				response.headers.set("cache-control", "no-cache");
				response.headers.set("x-wh-cache", "HIT");
				return response;
			}
		}
		try {
			const response = await worker.fetch(request);
			if (!useCache || response.status !== 200 || response.headers.has("set-cookie") || !(response.headers.get("content-type") ?? "").includes("text/html")) return response;
			const stored = new Response(response.clone().body, response);
			stored.headers.set("cache-control", `public, max-age=${PAGE_TTL}`);
			ctx.waitUntil(cache.put(key, stored));
			const sent = new Response(response.body, response);
			sent.headers.set("x-wh-cache", "MISS");
			return sent;
		} catch (error) {
			// No Worker under that name: never made ("Worker not found") or removed by a site
			// deletion ("…has been deleted via a force-delete"). Either way it is no site.
			if (MISSING_WORKER.test(String(error?.message ?? error))) return notFound();
			throw error;
		}
	},
};
