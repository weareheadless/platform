/**
 * Unregistered authenticated service handler factory for Editorial's trusted context lookup.
 *
 * NOT wired: no route, Worker, scheduler, shared client or action imports this module. A host
 * mounts the returned handler at `POST /v1/research-assessment-lookups` when registration is
 * separately approved. The handler takes the dedicated service bearer credential by injection and
 * has no env, session, cookie, user-role or tenant-role fallback. Authorization is verified in
 * constant time over SHA-256 digests before the request body or any lookup producer read; a
 * missing/malformed bearer is 401, a wrong bearer is 403, and an unconfigured injected credential
 * is 500.
 *
 * Request contract: exactly `{"tenantId":"...","runId":"..."}` with both values as bounded
 * identifiers. Extra fields, malformed JSON/UTF-8, wrong methods/paths/queries and bodies larger
 * than 1 MiB are rejected before the injected producer runs. Successful responses are the
 * existing strict `research-assessment-lookup/1` object from the injected producer, but only
 * after the exact serialized bytes are parsed back and validated against the strict response
 * schema, requested tenant/run, nested coverage scope, target pins and one eligible assignment.
 * Serialization replacements (`toJSON`), extra fields, foreign/ambiguous/malformed values and
 * responses larger than 1 MiB become one generic 503. An absent lookup is a generic 404, while
 * producer failures and non-serializable values also become that generic 503. Every response,
 * including errors, is `no-store`; no request data, lookup content, credential or exception detail
 * is logged or echoed.
 */
import {
  parseResearchAssessmentLookupResponse,
  type PlatformResearchAssessmentLookup,
} from "./editorial-research-assessment-lookup";

export const RESEARCH_ASSESSMENT_LOOKUP_SERVICE_METHOD = "POST" as const;
export const RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH = "/v1/research-assessment-lookups" as const;
export const RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES = 1024 * 1024;
export const RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_RESPONSE_BYTES = 1024 * 1024;

const NO_STORE_HEADERS = {
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
} as const;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const IDENTIFIER_MAX_LENGTH = 120;

export type ResearchAssessmentLookupServiceDeps = {
  /** Existing Platform lookup producer; called only with the validated tenant/run scope. */
  producer: PlatformResearchAssessmentLookup;
  /**
   * Dedicated service bearer credential injected by the host. It is never read from env, a user
   * session or a tenant record, and is never included in a response or log.
   */
  serviceToken: string;
};

export type ResearchAssessmentLookupServiceHandler = (request: Request) => Promise<Response>;

function response(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...extraHeaders },
  });
}

function failure(status: number, error: string, extraHeaders: Record<string, string> = {}): Response {
  return response(status, { error }, extraHeaders);
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/** Fixed-length digest comparison: no prefix or length timing difference. */
async function bearerMatches(given: string, expected: string): Promise<boolean> {
  const left = await digest(given);
  const right = await digest(expected);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

type BoundedBody =
  | { ok: true; text: string }
  | { ok: false; status: 400 | 413; error: "invalid_request" | "request_too_large" };

async function readBoundedBody(request: Request): Promise<BoundedBody> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const trimmed = rawLength.trim();
    if (!/^\d+$/.test(trimmed)) return { ok: false, status: 400, error: "invalid_request" };
    const length = Number(trimmed);
    if (!Number.isSafeInteger(length)) return { ok: false, status: 400, error: "invalid_request" };
    if (length > RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES) {
      await request.body?.cancel().catch(() => undefined);
      return { ok: false, status: 413, error: "request_too_large" };
    }
  }

  const stream = request.body;
  if (!stream) return { ok: true, text: "" };
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: "request_too_large" };
      }
      try {
        text += decoder.decode(value, { stream: true });
      } catch {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 400, error: "invalid_request" };
      }
    }
    try {
      text += decoder.decode();
    } catch {
      return { ok: false, status: 400, error: "invalid_request" };
    }
    return { ok: true, text };
  } catch {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 400, error: "invalid_request" };
  } finally {
    reader.releaseLock();
  }
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= IDENTIFIER_MAX_LENGTH &&
    IDENTIFIER_PATTERN.test(value)
  );
}

function parseLookupRequest(text: string): { tenantId: string; runId: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(record, "tenantId") || !Object.prototype.hasOwnProperty.call(record, "runId")) {
    return null;
  }
  if (!isIdentifier(record.tenantId) || !isIdentifier(record.runId)) return null;
  return { tenantId: record.tenantId, runId: record.runId };
}

/**
 * Build the isolated lookup service handler. The returned function accepts only an authenticated
 * `POST /v1/research-assessment-lookups` with a strict `{ tenantId, runId }` body and returns the
 * injected producer's `research-assessment-lookup/1` JSON (or generic errors) with `no-store`.
 */
export function createResearchAssessmentLookupServiceHandler(
  deps: ResearchAssessmentLookupServiceDeps,
): ResearchAssessmentLookupServiceHandler {
  if (!deps || typeof deps.producer !== "function") {
    throw new TypeError("research assessment lookup service requires an injected producer");
  }
  const { producer, serviceToken } = deps;

  return async (request: Request): Promise<Response> => {
    if (typeof serviceToken !== "string" || serviceToken.length === 0) {
      return failure(500, "service_unavailable");
    }

    const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) return failure(401, "unauthorized");
    let authorized: boolean;
    try {
      authorized = await bearerMatches(bearer, serviceToken);
    } catch {
      return failure(500, "service_unavailable");
    }
    if (!authorized) return failure(403, "forbidden");

    if (request.method !== RESEARCH_ASSESSMENT_LOOKUP_SERVICE_METHOD) {
      return failure(405, "method_not_allowed", { allow: RESEARCH_ASSESSMENT_LOOKUP_SERVICE_METHOD });
    }
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return failure(400, "invalid_request");
    }
    if (url.pathname !== RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH) {
      return failure(404, "not_found");
    }
    if (url.search) return failure(400, "invalid_request");

    const body = await readBoundedBody(request);
    if (!body.ok) return failure(body.status, body.error);
    const lookupRequest = parseLookupRequest(body.text);
    if (!lookupRequest) return failure(400, "invalid_request");

    let lookup: unknown;
    try {
      lookup = await producer(lookupRequest.tenantId, lookupRequest.runId);
    } catch {
      return failure(503, "lookup_unavailable");
    }
    if (lookup === null) return failure(404, "not_found");

    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(lookup);
    } catch {
      return failure(503, "lookup_unavailable");
    }
    if (typeof serialized !== "string") return failure(503, "lookup_unavailable");
    if (
      new TextEncoder().encode(serialized).byteLength >
      RESEARCH_ASSESSMENT_LOOKUP_SERVICE_MAX_RESPONSE_BYTES
    ) {
      return failure(503, "lookup_unavailable");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized) as unknown;
    } catch {
      return failure(503, "lookup_unavailable");
    }
    const validated = parseResearchAssessmentLookupResponse(parsed, lookupRequest);
    if (!validated.ok) return failure(503, "lookup_unavailable");
    return new Response(serialized, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "content-type": "application/json; charset=utf-8",
      },
    });
  };
}
