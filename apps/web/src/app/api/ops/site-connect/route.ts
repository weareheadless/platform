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

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { customerId?: string; url?: string; clientId?: string; clientSecret?: string };
  if (!body.customerId || !body.url || !body.clientId || !body.clientSecret) {
    return Response.json({ error: "customerId, url, clientId and clientSecret are required" }, { status: 400 });
  }
  try {
    const result = await connectWixSite({
      database: await db(),
      customerId: body.customerId,
      url: body.url,
      clientId: body.clientId,
      clientSecret: body.clientSecret,
      connectedBy: "ops",
    });
    return Response.json(result);
  } catch (error) {
    if (error instanceof ConnectError) return Response.json({ error: error.code }, { status: 400 });
    console.error("[site-connect]", error);
    return Response.json({ error: "connect failed" }, { status: 500 });
  }
}
