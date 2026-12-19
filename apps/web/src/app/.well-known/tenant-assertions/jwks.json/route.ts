/**
 * Public verification keys for tenant assertions.
 *
 *   GET /.well-known/tenant-assertions/jwks.json
 *
 * Holds the current signing key and, during a rotation, the previous one so assertions minted
 * before the switch still verify until they expire. Public by construction: only the public half
 * of each JWK leaves here.
 */
import { setting } from "@/lib/env";
import { tenantJwksResponse, tenantSigningJwks } from "@/lib/tenant-assertions";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(): Promise<Response> {
  if (!(await setting("TENANT_ASSERTION_JWK"))) {
    return Response.json({ error: "Not configured" }, { status: 500 });
  }
  try {
    const keys = await tenantSigningJwks();
    return Response.json(tenantJwksResponse(keys), {
      headers: { "cache-control": "public, max-age=600" },
    });
  } catch {
    return Response.json({ error: "Not configured" }, { status: 500 });
  }
}
