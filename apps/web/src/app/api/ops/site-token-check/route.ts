import { siteApi, siteNames, type SigningJwk } from "@platform/sites";
import { same } from "@/lib/autopilot-lane";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { openSecretValue } from "@/lib/sealed-secrets";
import { mcp } from "@/lib/site-mcp";
import { assertManagedTokenIdentity, TokenIdentityError } from "@/lib/site-token-identity";

type TokenInfo = { id: string; name: string; prefix: string; createdAt: string };

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

// Read-only inventory. siteMcpToken() would mint a credential on an empty row.
export async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ") || !same(auth.slice(7), await requireSetting("OPS_TOKEN"))) {
    return reply({ error: "forbidden" }, 403);
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.siteId !== "string" || Object.keys(body).length !== 1 || !/^[a-z0-9-]{1,63}$/.test(body.siteId)) {
    return reply({ error: "invalid_request" }, 400);
  }
  const siteId = body.siteId;
  let step = "lookup";
  try {
    const database = await db();
    const row = await first<{ mcp_token: string | null }>(database.prepare(
      "SELECT mcp_token FROM sites WHERE id=?1 AND provider='emdash' AND status='ready'",
    ).bind(siteId));
    if (!row?.mcp_token) return reply({ error: "no_stored_site_token" }, 409);
    const url = siteNames(siteId).url;
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    step = "inventory";
    const { items } = await siteApi<{ items: TokenInfo[] }>(siteId, key, "/_emdash/api/admin/api-tokens", { redirect: "manual" });
    step = "storage";
    const token = await openSecretValue(row.mcp_token);
    step = "metadata";
    // EmDash displays the PAT type plus four characters. Never use this hint alone to revoke.
    const matches = items.filter(item => item.prefix.length === 11 && token.startsWith(item.prefix));
    const managed = items.filter(item => item.name === "weareheadless webmaster");
    const dates = managed.map(item => new Date(item.createdAt).toISOString()).sort();
    if (matches.length !== 1 || !managed.includes(matches[0]!)) {
      return reply({ error: "ambiguous_or_unmanaged", issued: dates }, 409);
    }
    // A prefix is four characters of the token; only the site's own row proves which token it is.
    step = "identity";
    try {
      await assertManagedTokenIdentity(siteId, token, matches[0]!.id);
    } catch (error) {
      if (error instanceof TokenIdentityError && error.code !== "lookup_failed") {
        return reply({ error: "ambiguous_or_unmanaged", issued: dates }, 409);
      }
      throw error;
    }
    step = "mcp";
    const result = await mcp(url, token, "tools/list", {});
    if (!Array.isArray(result?.tools)) return reply({ error: "invalid_mcp_response" }, 502);
    return reply({ authenticated: true, matchedIssuedAt: new Date(matches[0]!.createdAt).toISOString(), issued: dates });
  } catch (error) {
    const status = step === "inventory" && error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : undefined;
    return reply({ error: "site_token_check_failed", step, status }, 502);
  }
}
