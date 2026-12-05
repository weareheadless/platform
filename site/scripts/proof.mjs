#!/usr/bin/env node
/**
 * A0 proof: set up a fresh site, sign in as the platform, edit a draft through the REST API,
 * and time how long until the draft preview and then the published page show the change.
 *
 *   node scripts/proof.mjs <siteId> [--setup]
 *
 * Reads the platform's private signing key from PLATFORM_SIGNING_KEY_FILE. Prints timings.
 */
import { readFileSync } from "node:fs";
import { importJWK, SignJWT } from "jose";

const [siteId, ...flags] = process.argv.slice(2);
const base = `https://wh-site-${siteId}.weareheadless.workers.dev`;
const key = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
const signing = await importJWK(key, "ES256");

async function token(email = "platform@weareheadless.com", role = 50, ttl = "5m") {
	return new SignJWT({ email, name: "weareheadless", role })
		.setProtectedHeader({ alg: "ES256", kid: key.kid })
		.setIssuer("https://app.weareheadless.com")
		.setAudience(siteId)
		.setSubject(email)
		.setIssuedAt()
		.setExpirationTime(ttl)
		.sign(signing);
}

async function api(path, init = {}) {
	const response = await fetch(`${base}${path}`, {
		...init,
		headers: {
			"content-type": "application/json",
			"x-emdash-request": "1",
			"x-weareheadless-auth": await token(),
			...(init.headers ?? {}),
		},
	});
	const text = await response.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = text.slice(0, 300);
	}
	if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
	return body;
}

const ms = (start) => `${Date.now() - start} ms`;

async function waitFor(url, needle, headers = {}) {
	const start = Date.now();
	for (let attempt = 0; attempt < 60; attempt += 1) {
		const html = await (await fetch(url, { headers, cache: "no-store" })).text();
		if (html.includes(needle)) return Date.now() - start;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`"${needle}" never appeared at ${url}`);
}

if (flags.includes("--setup")) {
	let start = Date.now();
	// The first request runs EmDash's migrations; make exactly one and wait for it.
	let status = null;
	for (let attempt = 0; attempt < 30 && !status; attempt += 1) {
		const response = await fetch(`${base}/_emdash/api/setup/status`);
		if (response.ok) status = await response.json();
		else await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	console.log("setup status", JSON.stringify(status).slice(0, 200), ms(start));
	start = Date.now();
	// Setup applies the seed in budgeted steps; repeat until it reports completion.
	for (let step = 0; step < 20; step += 1) {
		const response = await fetch(`${base}/_emdash/api/setup`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-emdash-request": "1" },
			body: JSON.stringify({ title: `Proof ${siteId}`, tagline: "A disposable site", includeContent: true }),
		});
		const body = await response.json().catch(() => ({}));
		if (response.status === 409) break;
		if (!response.ok) throw new Error(`setup → ${response.status}: ${JSON.stringify(body).slice(0, 400)}`);
		if (body?.data?.complete !== false && body?.complete !== false) break;
	}
	console.log("setup applied", ms(start));
}

let start = Date.now();
const me = await api("/_emdash/api/auth/me");
console.log("signed in as", me?.data?.email ?? me?.email, "role", me?.data?.role ?? me?.role, ms(start));

// Find the home page, change its hero headline as a draft.
start = Date.now();
const home = await api("/_emdash/api/content/pages/home");
const item = home.data?.item ?? home.data ?? home.item ?? home;
const rev = home.data?._rev ?? item._rev;
const content = structuredClone(item.data?.content ?? item.content);
const marker = `Proof headline ${Date.now()}`;
content[0].headline = marker;
await api(`/_emdash/api/content/pages/${item.id}`, { method: "PUT", body: JSON.stringify({ data: { content }, _rev: rev }) });
console.log("draft saved", ms(start));

const preview = await api(`/_emdash/api/content/pages/${item.id}/preview-url`, { method: "POST", body: JSON.stringify({ expiresIn: "1h", pathPattern: "/" }) });
const previewUrl = new URL(preview.data?.url ?? preview.url, base).toString();
console.log("draft visible on preview after", `${await waitFor(previewUrl, marker)} ms`, "(from save)");
const live = await (await fetch(`${base}/`, { cache: "no-store" })).text();
console.log("live page still shows the old headline:", !live.includes(marker));

start = Date.now();
await api(`/_emdash/api/content/pages/${item.id}/publish`, { method: "POST", body: "{}" });
console.log("published in", ms(start), "; visible live after", `${await waitFor(`${base}/`, marker)} ms`);

start = Date.now();
await api(`/_emdash/api/content/pages/${item.id}/unpublish`, { method: "POST", body: "{}" }).catch((e) => console.log("unpublish:", e.message));
console.log("unpublish call", ms(start));
