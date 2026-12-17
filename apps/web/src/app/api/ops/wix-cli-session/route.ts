/**
 * Operator only: import the Wix CLI account session into a tenant's sealed credential store.
 *
 *   POST /api/ops/wix-cli-session   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "refreshToken": "…", "userInfo": { "userId": "…", "email": "…" } }
 *
 * Only the account refresh token and userInfo are accepted and stored; the access token, expiry and
 * site tokens in `account.json` are refused as unexpected fields. The response carries a short
 * fingerprint of the stored refresh token, never the token itself. The CLI session is account-wide
 * and belongs to the customer (provider wix, kind cli_session), not to one site row.
 */
import { same } from "@/lib/autopilot-lane";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { putTenantCredential } from "@/lib/tenant-credentials";
import { parseWixCliSessionInput, WIX_CLI_KIND, WIX_CLI_PROVIDER } from "@/lib/wix-cli-session";

async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].slice(0, 8).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });
  const raw = (await request.json().catch(() => null)) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "bad_request" }, { status: 400 });
  const record = raw as Record<string, unknown>;
  const customerId = typeof record.customerId === "string" ? record.customerId.trim() : "";
  if (!customerId) return Response.json({ error: "customerId_required" }, { status: 400 });
  const parsed = parseWixCliSessionInput(raw);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const database = await db();
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return Response.json({ error: "no_such_customer" }, { status: 404 });
  // The account session targets the customer's Wix connection when it has one; ref is non-secret.
  const site = await first<{ id: string; external_ref: string | null }>(
    database
      .prepare("SELECT id, external_ref FROM sites WHERE customer_id = ?1 AND provider = 'wix' ORDER BY created_at, id LIMIT 1")
      .bind(customerId),
  );
  await putTenantCredential(database, {
    customerId,
    provider: WIX_CLI_PROVIDER,
    kind: WIX_CLI_KIND,
    ref: site?.external_ref?.trim() || site?.id || "",
    secret: parsed.value,
    connectedBy: typeof record.connectedBy === "string" ? record.connectedBy.trim().slice(0, 120) : "ops",
  });
  return Response.json({
    customerId,
    provider: WIX_CLI_PROVIDER,
    kind: WIX_CLI_KIND,
    fingerprint: await fingerprint(parsed.value.refreshToken),
  });
}
