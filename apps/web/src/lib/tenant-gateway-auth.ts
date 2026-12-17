/**
 * Verify the tenant gateway's caller identity for routes it calls.
 *
 * The bearer (`GATEWAY_ASSERTION_TOKEN`) proves the caller is the gateway; the short-lived
 * tenant assertion (`X-Tenant-Assertion`, ES256, aud `platform`) proves which tenant it acts for.
 * Same verification owner-context already performs.
 */
import { same } from "./autopilot-lane";
import { setting } from "./env";
import {
  scopeCovers,
  tenantJwksResponse,
  tenantSigningJwks,
  verifyTenantAssertion,
  type TenantAssertionClaims,
} from "./tenant-assertions";

export type GatewayAuth =
  | { ok: true; claims: TenantAssertionClaims }
  | { ok: false; status: number; message: string };

export async function verifyGatewayRequest(request: Request, requiredScope = "read"): Promise<GatewayAuth> {
  const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!bearer) return { ok: false, status: 401, message: "Unauthorized" };
  const expected = await setting("GATEWAY_ASSERTION_TOKEN");
  if (!expected || !same(bearer, expected)) return { ok: false, status: 403, message: "Forbidden" };
  const assertion = request.headers.get("x-tenant-assertion");
  if (!assertion) return { ok: false, status: 401, message: "Unauthorized" };
  const keys = await tenantSigningJwks()
    .then((jwks) => tenantJwksResponse(jwks).keys)
    .catch(() => null);
  if (!keys) return { ok: false, status: 500, message: "Tenant assertion key is not configured" };
  const verified = await verifyTenantAssertion(assertion, { audience: "platform", jwks: keys });
  if (!verified.ok) return { ok: false, status: 401, message: "Unauthorized" };
  if (!scopeCovers(verified.claims.scope, requiredScope)) return { ok: false, status: 403, message: "Forbidden" };
  return { ok: true, claims: verified.claims };
}
