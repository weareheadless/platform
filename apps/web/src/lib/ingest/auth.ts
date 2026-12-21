/** Source credential and site/tenant authorization for `/api/ingest/v1/*`. */
import type { D1Database } from "../d1";
import { readSiteById, type SiteRow } from "../sites";
import { constantTimeEqual, isRecord, sha256Hex } from "./canonical";
import type { IngestSource } from "./types";

export type AuthFailure = { ok: false; status: number; error: string };
export type AuthSuccess = { ok: true; source: IngestSource };
export type SiteAccessFailure = { ok: false; status: number; error: string };
export type SiteAccess = { ok: true; site: SiteRow };

function parseStringArray(value: unknown): string[] {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function sourceFromRow(row: Record<string, unknown>): IngestSource {
  return {
    source: String(row.source ?? ""),
    tokenSha256: String(row.token_sha256 ?? ""),
    allowedTenants: parseStringArray(row.allowed_tenants_json),
    mediaAllowHosts: parseStringArray(row.media_allow_hosts_json),
    scopes: parseStringArray(row.scopes_json),
    status: row.status === "revoked" ? "revoked" : "active",
  };
}

function bearerOf(request: Request): string | null {
  const value = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  return value?.trim() ? value.trim() : null;
}

export async function authenticateIngestSource(request: Request, database: D1Database): Promise<AuthSuccess | AuthFailure> {
  const bearer = bearerOf(request);
  if (!bearer) return { ok: false, status: 401, error: "unauthorized" };
  const digest = await sha256Hex(bearer);
  const row = await database
    .prepare(
      `SELECT source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status
         FROM ingest_sources WHERE token_sha256 = ?1 LIMIT 1`,
    )
    .bind(digest)
    .first<Record<string, unknown>>();
  if (!row || !constantTimeEqual(String(row.token_sha256 ?? ""), digest) || row.status !== "active") {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  return { ok: true, source: sourceFromRow(row) };
}

export function sourceHasScope(source: IngestSource, scope: string): boolean {
  return source.scopes.includes(scope);
}

export async function authorizeIngestSite(
  request: Request,
  database: D1Database,
  source: IngestSource,
  siteId: string,
): Promise<SiteAccess | SiteAccessFailure> {
  const clean = siteId.trim();
  if (!clean) return { ok: false, status: 400, error: "invalid_site_id" };
  const site = await readSiteById(database, clean);
  if (!site) return { ok: false, status: 404, error: "site_not_found" };
  if (!source.allowedTenants.includes(site.customer_id)) {
    return { ok: false, status: 403, error: "source_not_allowed_for_site" };
  }
  const tenantHeader = request.headers.get("x-headless-tenant")?.trim();
  if (tenantHeader && tenantHeader !== site.customer_id) {
    return { ok: false, status: 403, error: "tenant_mismatch" };
  }
  return { ok: true, site };
}

/** Media paths name the site by header, never by a body field. */
export function siteIdHeaderOf(request: Request): string | null {
  const value = request.headers.get("x-headless-site")?.trim();
  return value ? value : null;
}

export function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store, max-age=0", pragma: "no-cache", ...extraHeaders },
  });
}

export function errorResponse(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  // `error` and `code` carry the same stable machine code; the contract names `code`, existing
  // platform routes name `error`, and both are always present on an ingest error.
  return jsonResponse({ error, code: error, ...extra }, status, headers);
}

export function failureResponse(
  status: number,
  code: string,
  options: { detail?: string | null; extra?: Record<string, unknown>; retryAfterSeconds?: number } = {},
): Response {
  const headers: Record<string, string> = {};
  if (status === 429) headers["retry-after"] = String(Math.max(1, Math.ceil(options.retryAfterSeconds ?? 60)));
  return errorResponse(status, code, { ...(options.detail ? { detail: options.detail } : {}), ...(options.extra ?? {}) }, headers);
}

export async function readRequestBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string }> {
  const declaredRaw = request.headers.get("content-length");
  if (declaredRaw !== null) {
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413, error: "body_limit_exceeded" };
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, status: 413, error: "body_limit_exceeded" };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export function recordFromUnknown(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
