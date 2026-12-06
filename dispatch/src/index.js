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
 * Holds no site state and no credentials; the same code for every site.
 */
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
const LOOKUP_TTL = 300;

function notFound() {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No site here</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#04050a;color:#e8ecf4;font:16px/1.5 system-ui,sans-serif}p{color:#8a93a6}a{color:#22e6f0}</style><main><h1>No site here yet</h1><p>This address isn't connected to a site. <a href="https://weareheadless.com">weareheadless</a></p></main>`,
		{ status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);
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
	async fetch(request, env) {
		const url = new URL(request.url);
		const site = await siteFor(url.hostname, env);
		if (!site || !SITE_ID.test(site.id)) return notFound();

		// One address per site: the platform address yields to the owner's domain (its
		// engine paths stay reachable, the app and the editor use them).
		if (site.platform && !url.pathname.startsWith("/_emdash") && !url.pathname.startsWith("/wh-")) {
			const canonical = await env.HOSTS.get(`canonical:${site.id}`, { cacheTtl: LOOKUP_TTL });
			if (canonical) return Response.redirect(`https://${canonical}${url.pathname}${url.search}`, 301);
		}

		let worker;
		try {
			worker = env.SITES.get(`wh-site-${site.id}`);
		} catch {
			return notFound();
		}
		try {
			return await worker.fetch(request);
		} catch (error) {
			if (String(error?.message ?? error).startsWith("Worker not found")) return notFound();
			throw error;
		}
	},
};
