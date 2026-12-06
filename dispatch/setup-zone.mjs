#!/usr/bin/env node
/**
 * Point a zone at the dispatch Worker, once.
 *
 *   node dispatch/setup-zone.mjs <zoneId> <domain> [--saas] [--no-platform]
 *
 * - `*.<domain>` (proxied wildcard record) and the route `*.<domain>/*` → wh-dispatch: every
 *   site's platform address <id>.<domain>.
 * Use it only on a zone that holds nothing but sites (weareheadless.site): a zone route wins
 * over Workers Custom Domains, so on weareheadless.com the catch-all took the app down.
 * - --saas (Cloudflare for SaaS must be switched on for the zone first): the fallback origin
 *   `domains.<domain>`, which owners' CNAMEs point at, and the catch-all route `*\/*` that sends
 *   their hostnames to the dispatcher.
 * Idempotent. Needs CLOUDFLARE_API_TOKEN with DNS, Workers Routes and SSL edit on the zone.
 */
import { cloudflare } from "../packages/sites/src/cloudflare.ts";

const [zone, domain, ...flags] = process.argv.slice(2);
if (!zone || !domain) throw new Error("usage: setup-zone.mjs <zoneId> <domain> [--saas]");
const cf = cloudflare({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_SITES_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN });
const SCRIPT = "wh-dispatch";

async function record(name) {
	const existing = await cf.call("GET", `/zones/${zone}/dns_records?name=${encodeURIComponent(name)}`);
	if (existing.length) return console.log(`dns ${name}: exists (${existing.map((r) => r.type).join(", ")})`);
	await cf.call("POST", `/zones/${zone}/dns_records`, { type: "AAAA", name, content: "100::", proxied: true, comment: "weareheadless sites → wh-dispatch" });
	console.log(`dns ${name}: created`);
}

async function route(pattern) {
	const routes = await cf.call("GET", `/zones/${zone}/workers/routes`);
	const found = routes.find((r) => r.pattern === pattern);
	if (found?.script === SCRIPT) return console.log(`route ${pattern}: exists`);
	if (found) await cf.call("PUT", `/zones/${zone}/workers/routes/${found.id}`, { pattern, script: SCRIPT });
	else await cf.call("POST", `/zones/${zone}/workers/routes`, { pattern, script: SCRIPT });
	console.log(`route ${pattern}: → ${SCRIPT}`);
}

if (!flags.includes("--no-platform")) {
	await record(`*.${domain}`);
	await route(`*.${domain}/*`);
}
if (flags.includes("--saas")) {
	await record(`domains.${domain}`);
	await cf.call("PUT", `/zones/${zone}/custom_hostnames/fallback_origin`, { origin: `domains.${domain}` });
	console.log(`fallback origin: domains.${domain}`);
	await route("*/*");
}
