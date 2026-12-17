/**
 * Connect a site that already exists, over HTTP.
 *
 *   POST /api/ops/site-connect   Authorization: Bearer <OPS_TOKEN>
 *   { "customerId": "…", "url": "https://www.example.com", "clientId": "…", "clientSecret": "…" }
 *
 * The owner's path is the connect screen (`/c/<id>/site/connect`); this is the same call for an
 * operator provisioning an account, with the same checks and the same writes.
 */
import { db } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { same } from "@/lib/autopilot-lane";
import { ConnectError, connectWixSite } from "@/lib/site-connect";

const EXTRA_CONFIG_KEYS = ["publicKey", "instanceId", "contactFormId", "cloudProvider", "cmsSource", "pageSwitch", "branch"] as const;

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as {
    customerId?: string;
    url?: string;
    clientId?: string;
    clientSecret?: string;
    siteId?: string;
    wixSiteId?: string;
    wixCliApiKey?: string;
    wixCliAccountId?: string;
    config?: unknown;
  } & Record<string, unknown>;
  if (!body.customerId || !body.url || !body.clientId || !body.clientSecret) {
    return Response.json({ error: "customerId, url, clientId and clientSecret are required" }, { status: 400 });
  }
  const flat: Record<string, unknown> = {};
  for (const key of EXTRA_CONFIG_KEYS) {
    if (body[key] !== undefined) flat[key] = body[key];
  }
  let config: unknown;
  if (body.config !== undefined) {
    if (body.config === null || typeof body.config !== "object" || Array.isArray(body.config)) {
      return Response.json({ error: "config must be an object of non-secret values" }, { status: 400 });
    }
    config = { ...flat, ...(body.config as Record<string, unknown>) };
  } else if (Object.keys(flat).length) {
    config = flat;
  }
  const wixSiteId =
    typeof body.wixSiteId === "string" ? body.wixSiteId : typeof body.siteId === "string" ? body.siteId : undefined;
  try {
    const result = await connectWixSite({
      database: await db(),
      customerId: body.customerId,
      url: body.url,
      clientId: body.clientId,
      clientSecret: body.clientSecret,
      connectedBy: "ops",
      ...(config !== undefined ? { config } : {}),
      ...(wixSiteId !== undefined ? { wixSiteId } : {}),
      ...(typeof body.wixCliApiKey === "string" && body.wixCliApiKey.trim() ? { wixCliApiKey: body.wixCliApiKey } : {}),
      ...(typeof body.wixCliAccountId === "string" && body.wixCliAccountId.trim()
        ? { wixCliAccountId: body.wixCliAccountId }
        : {}),
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof ConnectError) return Response.json({ error: error.code }, { status: 400 });
    console.error("[site-connect]", error);
    return Response.json({ error: "connect failed" }, { status: 500 });
  }
}
