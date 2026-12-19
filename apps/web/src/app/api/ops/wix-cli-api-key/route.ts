/**
 * Operator only: set the tenant's Wix CLI API key (owner-created, permission
 * "Wix CLI - Git Integration") in the sealed credential store.
 *
 *   POST /api/ops/wix-cli-api-key   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "key": "…", "accountId": "<uuid>", "connectedBy": "optional" }
 *
 * The key is verified on save with the same read-only account call `wix login --api-key` makes;
 * the sealed secret is `{key, accountId}` (provider wix, kind cli_api_key) and the non-secret
 * accountId is mirrored into the Wix connection config for the container placeholder. The
 * response carries a short fingerprint of the key, never the key itself.
 */
import { same } from "@/lib/autopilot-lane";
import { db, first } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { parseWixCliApiKeyInput, saveWixCliApiKey, WIX_CLI_KIND, WIX_CLI_PROVIDER } from "@/lib/wix-cli-api-key";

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
  for (const key of Object.keys(record)) {
    if (!["customerId", "key", "accountId", "connectedBy"].includes(key)) {
      return Response.json({ error: "unexpected_field" }, { status: 400 });
    }
  }
  const customerId = typeof record.customerId === "string" ? record.customerId.trim() : "";
  if (!customerId || customerId.length > 128) return Response.json({ error: "customerId_required" }, { status: 400 });
  const parsed = parseWixCliApiKeyInput({ key: record.key, accountId: record.accountId });
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const database = await db();
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(customerId));
  if (!customer) return Response.json({ error: "no_such_customer" }, { status: 404 });
  try {
    const saved = await saveWixCliApiKey({
      database,
      customerId,
      key: parsed.value.key,
      accountId: parsed.value.accountId,
      connectedBy: typeof record.connectedBy === "string" ? record.connectedBy.trim().slice(0, 120) : "ops",
    });
    return Response.json({
      customerId,
      provider: WIX_CLI_PROVIDER,
      kind: WIX_CLI_KIND,
      status: saved.record.status,
      verifiedAt: saved.record.verifiedAt,
      lastError: saved.record.lastError,
      fingerprint: await fingerprint(parsed.value.key),
    });
  } catch (error) {
    console.error("[wix-cli-api-key] save failed", error instanceof Error ? error.message.slice(0, 160) : "unknown");
    return Response.json({ error: "save_failed" }, { status: 500 });
  }
}
