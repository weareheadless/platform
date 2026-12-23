/**
 * Short-lived signed statements of who a tenant container is: the issuer half of the tenant gateway.
 *
 * The sandbox Worker holds the only `GATEWAY_ASSERTION_TOKEN` and asks this dashboard for an
 * assertion naming one customer, one audience and the scopes the call needs. The assertion is an
 * ES256 JWT signed with `TENANT_ASSERTION_JWK`; a callee verifies it against
 * `/.well-known/tenant-assertions/jwks.json` and enforces the tenant itself (rule 3 of the
 * architecture). Nothing here is per tenant: the customer id is a parameter and the mappings are
 * the ones the dashboard already stores for it.
 *
 * The mapping claims use the same rule content jobs already apply (`content-job-mapping.ts`): a
 * site connection's own explicit Editorial tenant wins over the customer-level binding, and a
 * value that is missing or ambiguous is not stood in for by something else.
 */
import type { SigningJwk } from "@platform/sites";

import { crawlseoProjectRef, crawlseoSiteRef } from "./crawlseo-refs";
import { all, first } from "./db";
import type { D1Database } from "./d1";
import { setting } from "./env";

export const TENANT_ASSERTION_ISSUER = "https://app.weareheadless.com";
export const TENANT_ASSERTION_TTL_SECONDS = 300;
/** The clock leeway a callee allows on `exp`, and the verifier here uses the same rule. */
export const TENANT_ASSERTION_SKEW_SECONDS = 60;

export const TENANT_AUDIENCES = ["editorial", "crawlseo", "evidence", "platform"] as const;
export type TenantAudience = (typeof TENANT_AUDIENCES)[number];

export type TenantAssertionClaims = {
  iss: string;
  sub: string;
  aud: TenantAudience;
  scope: string;
  iat: number;
  exp: number;
  jti: string;
  editorial_tenant: string;
  crawlseo_projects: string[];
  crawlseo_sites: string[];
};

export type PrivateJwk = SigningJwk & {
  d?: string;
  alg?: string;
  key_ops?: string[];
  ext?: boolean;
  use?: string;
};

export type PublicJwk = JsonWebKey & { kid?: string };

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function b64url(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(text: string): Uint8Array | null {
  try {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function parseJwk(raw: string, label: string, requirePrivate: boolean): PrivateJwk {
  let jwk: unknown;
  try {
    jwk = JSON.parse(raw);
  } catch {
    throw new Error(`${label} is not a JSON JWK`);
  }
  if (!jwk || typeof jwk !== "object") throw new Error(`${label} is not a JSON JWK`);
  const candidate = jwk as PrivateJwk;
  const validPublic =
    candidate.kty === "EC" &&
    candidate.crv === "P-256" &&
    typeof candidate.x === "string" &&
    candidate.x.length > 0 &&
    typeof candidate.y === "string" &&
    candidate.y.length > 0;
  if (!validPublic || (requirePrivate && (typeof candidate.d !== "string" || !candidate.d))) {
    throw new Error(
      requirePrivate ? `${label} is not an EC P-256 private key` : `${label} is not an EC P-256 public key`,
    );
  }
  if (typeof candidate.kid !== "string" || !candidate.kid) {
    throw new Error(`${label} has no kid`);
  }
  return candidate;
}

/**
 * The current signing key and, when one is set for rotation, the previous one. The JWKS publishes
 * both so assertions minted before a rotation still verify until they expire.
 */
export async function tenantSigningJwks(): Promise<PrivateJwk[]> {
  const raw = await setting("TENANT_ASSERTION_JWK");
  if (!raw) throw new Error("TENANT_ASSERTION_JWK is not configured on the Worker");
  const current = parseJwk(raw, "TENANT_ASSERTION_JWK", true);
  const jwks = [current];
  const previousRaw =
    (await setting("TENANT_ASSERTION_JWK_PREVIOUS")) ?? (await setting("TENANT_ASSERTION_PREVIOUS_JWK"));
  if (previousRaw) {
    // The previous key only publishes its public half, so it never needs a private `d`.
    const previous = parseJwk(previousRaw, "TENANT_ASSERTION_JWK_PREVIOUS", false);
    if (previous.kid !== current.kid) jwks.push(previous);
  }
  return jwks;
}

/** The public half of a private JWK, as JWKS publishes it. */
export function publicJwk(jwk: PrivateJwk): PublicJwk {
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    kid: jwk.kid,
    alg: "ES256",
    use: "sig",
  };
}

export function tenantJwksResponse(keys: PrivateJwk[]): { keys: PublicJwk[] } {
  return { keys: keys.map(publicJwk) };
}

async function signingKey(jwk: PrivateJwk): Promise<CryptoKey> {
  const cacheKey = `${jwk.kid}:${jwk.x}`;
  let key = keys.get(cacheKey);
  if (!key) {
    const { kid: _kid, alg: _alg, key_ops: _ops, ext: _ext, use: _use, ...material } = jwk;
    key = crypto.subtle.importKey("jwk", material, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    keys.set(cacheKey, key);
  }
  return key;
}

export type TenantMappingValues = {
  editorialTenant: string;
  projects: string[];
  sites: string[];
};

function distinct(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

async function readCrawlseoStepRows(database: D1Database, customerId: string): Promise<{ project: string | null; sites: string[] }> {
  const rows = await all<{ step: string }>(
    database
      .prepare(
        `SELECT step FROM tenant_provisioning
          WHERE customer_id = ?1 AND state = 'done' AND (step = 'crawlseo_project' OR substr(step, 1, 14) = 'crawlseo_site:')
          ORDER BY step`,
      )
      .bind(customerId),
  );
  if (!rows.some((row) => row.step === "crawlseo_project")) return { project: null, sites: [] };
  return {
    project: crawlseoProjectRef(customerId),
    sites: rows.filter((row) => row.step.startsWith("crawlseo_site:")).map((row) => crawlseoSiteRef(customerId, row.step.slice(14))),
  };
}

/**
 * The tenant's mappings as the dashboard holds them.
 *
 * `crawlseo_projects` and `crawlseo_sites` carry the customer's platform refs
 * (`platform:<customerId>`, and `platform:<customerId>:<siteId>` per registered site): an
 * assertion is checked membership-wise by the callee. The Editorial tenant is one string, resolved the way a
 * content job resolves a site: an explicit `site_connections.editorial_tenant` (for the
 * customer's non-revoked connections) wins over the customer-level `editorial_tenant` binding
 * when the sites agree on one value; otherwise the unique binding is used. No value is computed
 * from the customer id here.
 */
export async function tenantMappings(database: D1Database, customerId: string): Promise<TenantMappingValues> {
  const bindings = await all<{ system: string; value: string }>(
    database
      .prepare("SELECT system, value FROM bindings WHERE customer_id = ?1 ORDER BY system, value")
      .bind(customerId),
  );
  // CrawlSEO is named by the platform's own ids; CrawlSEO resolves them and also grants the
  // subject's own project, so nothing CrawlSEO issued is copied into the assertion.
  const crawlseo = await readCrawlseoStepRows(database, customerId);
  const projects = crawlseo.project ? [crawlseo.project] : [];
  const sites = crawlseo.project ? distinct([crawlseo.project, ...crawlseo.sites]) : [];

  const siteOverrides = await all<{ value: string }>(
    database
      .prepare(
        `SELECT DISTINCT sc.editorial_tenant AS value
           FROM site_connections sc
           JOIN sites s ON s.id = sc.site_id
          WHERE s.customer_id = ?1
            AND sc.status != 'revoked'
            AND sc.editorial_tenant IS NOT NULL
            AND TRIM(sc.editorial_tenant) != ''
          ORDER BY sc.editorial_tenant`,
      )
      .bind(customerId),
  );
  const overrideValues = distinct(siteOverrides.map((row) => row.value));
  const bindingValues = distinct(bindings.filter((binding) => binding.system === "editorial_tenant").map((binding) => binding.value));
  const editorialTenant =
    overrideValues.length === 1 ? overrideValues[0]! : bindingValues.length === 1 ? bindingValues[0]! : "";

  return { editorialTenant, projects, sites };
}

export type IssuedAssertion = { assertion: string; expiresAt: string };

/** Mint one assertion for an active customer, or null when the customer is unknown or not active. */
export async function issueTenantAssertion(
  database: D1Database,
  input: { customerId: string; audience: TenantAudience; scopes: string[] },
  now = Date.now(),
): Promise<IssuedAssertion | null> {
  const customer = await first<{ status: string }>(
    database.prepare("SELECT status FROM customers WHERE id = ?1").bind(input.customerId),
  );
  if (!customer || customer.status !== "active") return null;

  const mapping = await tenantMappings(database, input.customerId);
  const [jwk] = await tenantSigningJwks();
  if (!jwk) throw new Error("TENANT_ASSERTION_JWK is not configured on the Worker");
  const key = await signingKey(jwk);

  const iat = Math.floor(now / 1000);
  const exp = iat + TENANT_ASSERTION_TTL_SECONDS;
  const claims: TenantAssertionClaims = {
    iss: TENANT_ASSERTION_ISSUER,
    sub: input.customerId,
    aud: input.audience,
    scope: input.scopes.join(" "),
    iat,
    exp,
    jti: crypto.randomUUID(),
    editorial_tenant: mapping.editorialTenant,
    crawlseo_projects: mapping.projects,
    crawlseo_sites: mapping.sites,
  };
  const header = b64url(JSON.stringify({ alg: "ES256", kid: jwk.kid }));
  const payload = b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(`${header}.${payload}`));
  return { assertion: `${header}.${payload}.${b64url(new Uint8Array(signature))}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export type AssertionFailure =
  | "malformed"
  | "unknown_key"
  | "bad_signature"
  | "wrong_issuer"
  | "wrong_audience"
  | "expired";

export type AssertionVerification =
  | { ok: true; claims: TenantAssertionClaims }
  | { ok: false; reason: AssertionFailure };

/**
 * Verify an assertion against a set of public JWKs. Signature and registered claims only; the
 * caller enforces scope and the tenant binding this service owns.
 */
export async function verifyTenantAssertion(
  token: string,
  options: { audience: string; jwks: PublicJwk[]; now?: number },
): Promise<AssertionVerification> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const headerBytes = unb64url(headerPart);
  const payloadBytes = unb64url(payloadPart);
  const signature = unb64url(signaturePart);
  if (!headerBytes || !payloadBytes || !signature) return { ok: false, reason: "malformed" };

  let header: { alg?: unknown; kid?: unknown };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown; kid?: unknown };
    claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (header.alg !== "ES256" || typeof header.kid !== "string" || !header.kid) {
    return { ok: false, reason: "malformed" };
  }
  const jwk = options.jwks.find((candidate) => candidate.kid === header.kid);
  if (!jwk) return { ok: false, reason: "unknown_key" };

  let verified = false;
  try {
    const material = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
    const key = await crypto.subtle.importKey("jwk", material, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      encoder.encode(`${headerPart}.${payloadPart}`),
    );
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, reason: "bad_signature" };

  if (claims.iss !== TENANT_ASSERTION_ISSUER) return { ok: false, reason: "wrong_issuer" };
  if (claims.aud !== options.audience) return { ok: false, reason: "wrong_audience" };
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return { ok: false, reason: "malformed" };
  if (nowSeconds > claims.exp + TENANT_ASSERTION_SKEW_SECONDS) return { ok: false, reason: "expired" };
  if (
    typeof claims.sub !== "string" ||
    typeof claims.scope !== "string" ||
    typeof claims.iat !== "number" ||
    typeof claims.jti !== "string"
  ) {
    return { ok: false, reason: "malformed" };
  }
  const projects = Array.isArray(claims.crawlseo_projects)
    ? claims.crawlseo_projects.filter((value): value is string => typeof value === "string")
    : [];
  const sites = Array.isArray(claims.crawlseo_sites)
    ? claims.crawlseo_sites.filter((value): value is string => typeof value === "string")
    : [];
  return {
    ok: true,
    claims: {
      iss: TENANT_ASSERTION_ISSUER,
      sub: claims.sub,
      aud: claims.aud as TenantAudience,
      scope: claims.scope,
      iat: claims.iat,
      exp: claims.exp,
      jti: claims.jti,
      editorial_tenant: typeof claims.editorial_tenant === "string" ? claims.editorial_tenant : "",
      crawlseo_projects: projects,
      crawlseo_sites: sites,
    },
  };
}

export function scopeCovers(scope: string, required: string): boolean {
  return scope.split(/\s+/).includes(required);
}

/** Parse the body of POST /api/internal/tenant-assertions; null when anything is invalid. */
export function parseAssertionRequest(
  body: unknown,
): { customerId: string; audience: TenantAudience; scopes: string[] } | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => !["customerId", "audience", "scope"].includes(key))) return null;
  if (typeof record.customerId !== "string" || !record.customerId.trim()) return null;
  if (typeof record.audience !== "string" || !(TENANT_AUDIENCES as readonly string[]).includes(record.audience)) return null;
  if (!Array.isArray(record.scope)) return null;
  if (record.scope.some((item) => item !== "read" && item !== "write")) return null;
  const requested = new Set(record.scope);
  if (requested.size !== record.scope.length) return null;
  if (!requested.has("read")) return null;
  const scopes = requested.has("write") ? ["read", "write"] : ["read"];
  return { customerId: record.customerId.trim(), audience: record.audience as TenantAudience, scopes };
}
