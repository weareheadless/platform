#!/usr/bin/env node
/**
 * A0 proof, part 2, on one site: the theme as content (draft preview of a new look), an API
 * token for the site's MCP server, and single sign-on into the admin.
 *
 *   node scripts/proof-2.mjs <siteId>
 */
import { readFileSync } from "node:fs";
import { importJWK, SignJWT } from "jose";

const [siteId] = process.argv.slice(2);
const base = `https://wh-site-${siteId}.weareheadless.workers.dev`;
const key = JSON.parse(readFileSync(process.env.PLATFORM_SIGNING_KEY_FILE, "utf8")).private;
const signing = await importJWK(key, "ES256");
const token = (ttl = "5m", email = "platform@weareheadless.com", role = 50) =>
	new SignJWT({ email, name: "weareheadless", role })
		.setProtectedHeader({ alg: "ES256", kid: key.kid })
		.setIssuer("https://app.weareheadless.com")
		.setAudience(siteId)
		.setSubject(email)
		.setIssuedAt()
		.setExpirationTime(ttl)
		.sign(signing);

async function api(path, init = {}) {
	const response = await fetch(`${base}${path}`, {
		...init,
		headers: { "content-type": "application/json", "x-emdash-request": "1", "x-weareheadless-auth": await token(), ...(init.headers ?? {}) },
	});
	const body = await response.json().catch(async () => ({ text: (await response.text()).slice(0, 300) }));
	if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${response.status}: ${JSON.stringify(body).slice(0, 400)}`);
	return body.data ?? body;
}
const ms = (start) => `${Date.now() - start} ms`;

// Put the home page back if an earlier run unpublished it.
const home = await api("/_emdash/api/content/pages/home");
if ((home.item ?? home).status !== "published") await api(`/_emdash/api/content/pages/${(home.item ?? home).id}/publish`, { method: "POST", body: "{}" });

// 1. A new look as a draft: brand colour, fonts, corners. Preview it on the home page.
let start = Date.now();
const theme = await api("/_emdash/api/content/theme/site");
const item = theme.item ?? theme;
const brand = `#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}`;
await api(`/_emdash/api/content/theme/${item.id}`, {
	method: "PUT",
	body: JSON.stringify({ data: { brand_color: brand, brand_text_color: "#ffffff", font_pairing: "warm", corners: "round" }, _rev: theme._rev ?? item._rev }),
});
const preview = await api(`/_emdash/api/content/theme/${item.id}/preview-url`, { method: "POST", body: JSON.stringify({ expiresIn: "1h", pathPattern: "/" }) });
const previewUrl = new URL(preview.url, base).toString();
const previewHtml = await (await fetch(previewUrl)).text();
const liveHtml = await (await fetch(base)).text();
console.log(`theme draft saved and previewed in ${ms(start)}:`, {
	previewHasNewBrand: previewHtml.includes(`--color-brand: ${brand}`),
	previewUsesWarmFonts: previewHtml.includes("--font-display: var(--font-fraunces)"),
	liveUnchanged: !liveHtml.includes(brand),
});
console.log("theme preview link:", previewUrl);

// 2. An API token for the site's MCP server, minted by the platform identity.
start = Date.now();
const created = await api("/_emdash/api/admin/api-tokens", {
	method: "POST",
	body: JSON.stringify({ name: "weareheadless webmaster", scopes: ["content:read", "content:write", "media:read", "media:write", "schema:read", "settings:read"] }),
});
const pat = created.token ?? created.rawToken ?? created.value;
const mcp = await fetch(`${base}/_emdash/api/mcp`, {
	method: "POST",
	headers: { authorization: `Bearer ${pat}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
	body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});
const raw = await mcp.text();
let tools = null;
try { tools = JSON.parse(raw); } catch { const line = raw.split("\n").find((l) => l.startsWith("data:")); tools = line ? JSON.parse(line.slice(5)) : null; }
if (!tools?.result) console.log("MCP raw:", raw.slice(0, 400), "| token keys:", Object.keys(created));
console.log(`MCP token minted and tools listed in ${ms(start)}:`, mcp.status, (tools?.result?.tools ?? []).length, "tools");

// 3. Single sign-on: a link from the app opens the admin signed in.
const sso = await fetch(`${base}/wh-sso?t=${encodeURIComponent(await token("8h", "owner@example.com", 50))}`, { redirect: "manual" });
const cookie = sso.headers.get("set-cookie")?.split(";")[0];
const admin = await fetch(`${base}/_emdash/api/auth/me`, { headers: { cookie } });
console.log("single sign-on:", sso.status, sso.headers.get("location"), "→ /auth/me", admin.status, (await admin.json().catch(() => ({})))?.data?.email);
