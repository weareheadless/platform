/** Shared request guards and error mapping for `/api/ingest/v1/*` route handlers. */
import type { D1Database } from "../d1";
import type { SiteRow } from "../sites";
import type { IngestSource } from "./types";
import {
  authenticateIngestSource,
  authorizeIngestSite,
  failureResponse,
  sourceHasScope,
  type AuthFailure,
  type SiteAccessFailure,
} from "./auth";
import { EvidenceUnavailableError } from "./evidence";
import { IngestRateLimitError } from "./runner";
import { IngestLimitError, IngestValidationError } from "./schema";
import { IngestStorageError } from "./site-storage";
import { SiteWriteError } from "./site-writer";

export type SourceGuard = { ok: true; source: IngestSource } | { ok: false; response: Response };

function authFailure(failure: AuthFailure | SiteAccessFailure): Response {
  return failureResponse(failure.status, failure.error);
}

export async function requireSource(request: Request, database: D1Database): Promise<SourceGuard> {
  const auth = await authenticateIngestSource(request, database);
  if (!auth.ok) return { ok: false, response: authFailure(auth) };
  return { ok: true, source: auth.source };
}

export async function requireSiteAccess(
  request: Request,
  database: D1Database,
  source: IngestSource,
  siteId: string,
): Promise<{ ok: true; site: SiteRow } | { ok: false; response: Response }> {
  const access = await authorizeIngestSite(request, database, source, siteId);
  if (!access.ok) return { ok: false, response: authFailure(access) };
  return { ok: true, site: access.site };
}

export function requireScopes(source: IngestSource, scopes: string[]): Response | null {
  for (const scope of scopes) {
    if (!sourceHasScope(source, scope)) {
      return failureResponse(403, "insufficient_scope", { detail: `scope ${scope} is required` });
    }
  }
  return null;
}

export function errorResponseFor(error: unknown): Response {
  if (error instanceof IngestLimitError) {
    return failureResponse(error.status, error.reason, { detail: error.detail ?? undefined });
  }
  if (error instanceof IngestRateLimitError) {
    return failureResponse(429, error.reason, { retryAfterSeconds: error.retryAfterSeconds });
  }
  if (error instanceof IngestValidationError) {
    return failureResponse(400, error.reason, { detail: error.detail ?? undefined });
  }
  if (error instanceof EvidenceUnavailableError) {
    return failureResponse(503, "evidence_unavailable");
  }
  if (error instanceof SiteWriteError) {
    return failureResponse(502, "cms_write_failed", { detail: error.code });
  }
  if (error instanceof IngestStorageError) {
    return failureResponse(error.status === 429 ? 429 : 502, error.status === 429 ? "busy" : "storage_unavailable", {
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  console.error("[ingest] request failed", error instanceof Error ? error.message : error);
  return failureResponse(500, "internal_error");
}
