/**
 * The evidence provider, as it is deployed.
 *
 * Two calls, exactly as the route is frozen: `POST /v1/manifests` answers `201 {id, hash}` and
 * nothing else, and `GET /v1/manifests/{hash}?tenantId=` returns the whole `manifest/1`
 * document. Everything the platform needs — passage count, gaps, expiry — is derived from
 * the document, never asked for: the compose answer does not carry a count.
 *
 * The provider has no idempotency key on compose. It is content-addressed: the same inputs
 * compose the same `(id, hash)`, so a retry is safe without one.
 *
 * No research is started here: a job that needs a fresh evidence run gets no route in this
 * client. What it does do is ask the provider which finished runs exist for this brief and name
 * them, so a manifest pins evidence instead of reporting `research_unavailable` for work that was
 * never requested — and a provider that cannot answer that is a coded failure, not an empty set.
 */
import type {
  ContentKind,
  EvidenceGap,
  EvidenceManifest,
  EvidenceProviderClient,
  ManifestDocument,
  ManifestPassage,
  ManifestResult,
} from "./content-jobs";
import type { ContentJobMapping } from "./content-job-mapping";
import { readOwnerContentContext, scopeTopics, type OwnerContextRead } from "./content-job-context";
import type { D1Database } from "./d1";

const DEFAULT_TIMEOUT_MS = 15_000;
/** The provider's own ceiling on `scope.languages`. Above it, the remainder is a visible gap. */
export const PROVIDER_MAX_LANGUAGES = 4;

export type ProviderSettings = { baseUrl: string; token: string };

/** How old a finished market run may be and still be pinned by a content job. */
export const MARKET_RESEARCH_FRESH_MS = 8 * 24 * 60 * 60 * 1000;

/** The `research-run/1` start body, exactly as `POST /v1/research-runs` accepts it. */
export type ResearchRequestPayload = {
  schemaVersion: "research-run/1";
  kind: "research_request";
  tenantId: string;
  siteId: string | null;
  purpose: string;
  question: string;
  scope: {
    market: string | null;
    city: string | null;
    neighborhoods: string[];
    topics: string[];
    languages: string[];
    window: { from: string; to: string } | null;
    geography: string | null;
  };
  context: { profileRevision: number; profileHash: string };
  budget: { maxSources: number; maxCostUsd: number; maxWallSeconds: number };
  idempotencyKey: string;
  requestedBy: { appId: string; runId: string | null; actionId: string | null };
};

export type ResearchStartResult =
  | { state: "ok"; runId: string; status: string }
  | { state: "failed"; code: string; detail: string };

export type ResearchRunError = { code: string; message: string; retryable: boolean };

export type ResearchReadResult =
  | { state: "ok"; runId: string; status: string; finishedAt: string | null; error: ResearchRunError | null }
  | { state: "failed"; code: string; detail: string };

/** The raw `research-run/1` result document, read only once the provider says the run is finished. */
export type ResearchResultRead =
  | { state: "ok"; document: unknown }
  | { state: "failed"; code: string; detail: string };

type Options = {
  settings: () => Promise<ProviderSettings | null>;
  ownerContext?: (customerId: string) => Promise<OwnerContextRead>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type Attempt =
  | { state: "response"; status: number; body: unknown; elapsedMs: number }
  | { state: "timeout"; elapsedMs: number }
  | { state: "unreachable"; detail: string; elapsedMs: number };

/** The provider's own `deliverableKind` vocabulary. `collection_entry` awaits its branch. */
const PURPOSE: Record<ContentKind, string> = {
  article: "article",
  collection_entry: "collection_entry",
  social: "social_copy",
  newsletter: "newsletter_edition",
};

function safe(value: unknown, max = 300): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The provider's error body, `{schemaVersion:"error/1", error:{code,message,retryable}}`. */
function providerError(body: unknown): { code: string | null; message: string; retryable: boolean | null } {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
  if (!error || typeof error !== "object") return { code: null, message: "", retryable: null };
  const record = error as { code?: unknown; message?: unknown; retryable?: unknown };
  return {
    code: typeof record.code === "string" ? record.code : null,
    message: safe(record.message, 500),
    retryable: typeof record.retryable === "boolean" ? record.retryable : null,
  };
}

function isTimeout(error: unknown): boolean {
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : "";
  return name === "TimeoutError" || name === "AbortError";
}

function gapsOf(value: unknown): EvidenceGap[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const gap = item as { field?: unknown; why?: unknown };
    if (typeof gap.field !== "string" || !gap.field) return [];
    return [{ field: gap.field, why: typeof gap.why === "string" ? gap.why : "" }];
  });
}

/**
 * Wire locales: lowercase, and no more than the provider accepts. Anything beyond the fourth
 * is reported as a `locale_limit` gap instead of being dropped in silence.
 */
export function providerLanguages(locales: string[]): { languages: string[]; gap: EvidenceGap | null } {
  const all = [...new Set(locales.map((locale) => locale.trim().toLowerCase()).filter(Boolean))];
  const languages = all.slice(0, PROVIDER_MAX_LANGUAGES);
  const dropped = all.slice(PROVIDER_MAX_LANGUAGES);
  return {
    languages: languages.length ? languages : ["en"],
    gap: dropped.length
      ? {
          field: "locale_limit",
          why: `The evidence provider accepts at most ${PROVIDER_MAX_LANGUAGES} languages; ${dropped.join(", ")} were not submitted.`,
        }
      : null,
  };
}

export class HttpEvidenceProviderClient implements EvidenceProviderClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: Options) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /**
   * Start (or replay) one research run. The provider creates no duplicate when a response was
   * lost: the same idempotency key returns the existing run. Only `202`/`200` with a run id is
   * success; every other answer is a coded failure, never an empty result.
   */
  async startResearch(input: ResearchRequestPayload): Promise<ResearchStartResult> {
    const settings = await this.options.settings();
    if (!settings) {
      return {
        state: "failed",
        code: "evidence_provider_not_configured",
        detail: "The evidence provider URL or token is not configured.",
      };
    }
    const attempt = await this.call(settings, "/v1/research-runs", {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (attempt.state !== "response") return this.researchTransportFailure(attempt);
    const { status, body } = attempt;
    if (status === 401 || status === 403) {
      return {
        state: "failed",
        code: "provider_auth",
        detail: providerError(body).message || "The evidence provider refused the platform credential.",
      };
    }
    if (status === 400) {
      return {
        state: "failed",
        code: "provider_bad_request",
        detail: providerError(body).message || "The evidence provider rejected the research request.",
      };
    }
    if (status < 200 || status > 299) {
      const error = providerError(body);
      if (error.retryable === false) {
        const detail = [error.code, error.message].filter(Boolean).join(": ");
        return {
          state: "failed",
          code: "evidence_refused",
          detail: detail || `The evidence provider refused the research request with ${status}.`,
        };
      }
      return {
        state: "failed",
        code: "evidence_provider_failed",
        detail: error.message || `The evidence provider returned ${status} starting research.`,
      };
    }
    const record = body && typeof body === "object" ? (body as { runId?: unknown; status?: unknown }) : null;
    const runId = typeof record?.runId === "string" ? record.runId : "";
    const runStatus = typeof record?.status === "string" ? record.status : "";
    if (!runId || !runStatus) {
      return {
        state: "failed",
        code: "evidence_bad_response",
        detail: "The research start answer did not carry a runId and a status.",
      };
    }
    return { state: "ok", runId, status: runStatus };
  }

  /** Read one research run: a `200` finished document or a `202` in-progress summary. */
  async readResearch(runId: string, tenantId: string): Promise<ResearchReadResult> {
    const settings = await this.options.settings();
    if (!settings) {
      return {
        state: "failed",
        code: "evidence_provider_not_configured",
        detail: "The evidence provider URL or token is not configured.",
      };
    }
    const query = new URLSearchParams({ tenantId });
    const attempt = await this.call(settings, `/v1/research-runs/${encodeURIComponent(runId)}?${query}`, {
      method: "GET",
    });
    if (attempt.state !== "response") return this.researchTransportFailure(attempt);
    const { status, body } = attempt;
    if (status === 401 || status === 403) {
      return {
        state: "failed",
        code: "provider_auth",
        detail: providerError(body).message || "The evidence provider refused the platform credential.",
      };
    }
    if (status === 404) {
      return {
        state: "failed",
        code: "research_not_found",
        detail: `The evidence provider has no research run ${runId}.`,
      };
    }
    if (status < 200 || status > 299) {
      const error = providerError(body);
      return {
        state: "failed",
        code: "evidence_provider_failed",
        detail: error.message || `The evidence provider returned ${status} reading research.`,
      };
    }
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
    const runStatus = typeof record?.status === "string" ? record.status : "";
    if (!runStatus) {
      return {
        state: "failed",
        code: "evidence_bad_response",
        detail: "The research answer carried no status.",
      };
    }
    const rawError = record?.error;
    let error: ResearchRunError | null = null;
    if (rawError && typeof rawError === "object") {
      const recordError = rawError as { code?: unknown; message?: unknown; retryable?: unknown };
      if (typeof recordError.code === "string" && recordError.code) {
        error = {
          code: recordError.code,
          message: typeof recordError.message === "string" ? safe(recordError.message, 500) : "",
          retryable: recordError.retryable === true,
        };
      }
    }
    const bodyRunId = typeof record?.runId === "string" && record.runId ? record.runId : runId;
    const finishedAt = typeof record?.finishedAt === "string" ? record.finishedAt : null;
    return { state: "ok", runId: bodyRunId, status: runStatus, finishedAt, error };
  }

  /**
   * Read one finished research run's original `research-run/1` document.
   *
   * The provider requires the tenant on the read and answers 404 for another tenant's run;
   * `tenantId` is therefore always sent. A `202` is an unfinished status object, not a result
   * document, so it is a failure here: the caller must only project a finished run it can check.
   * This is a read only: it never starts or replays a run.
   */
  async readResearchResult(runId: string, tenantId: string): Promise<ResearchResultRead> {
    const settings = await this.options.settings();
    if (!settings) {
      return {
        state: "failed",
        code: "evidence_provider_not_configured",
        detail: "The evidence provider URL or token is not configured.",
      };
    }
    const query = new URLSearchParams({ tenantId });
    const attempt = await this.call(
      settings,
      `/v1/research-runs/${encodeURIComponent(runId)}?${query.toString()}`,
      { method: "GET" },
    );
    if (attempt.state !== "response") return this.researchTransportFailure(attempt);
    const { status, body } = attempt;
    if (status === 401 || status === 403) {
      return {
        state: "failed",
        code: "provider_auth",
        detail: providerError(body).message || "The evidence provider refused the platform credential.",
      };
    }
    if (status === 404) {
      return {
        state: "failed",
        code: "research_not_found",
        detail: `The evidence provider has no research run ${runId} for this tenant.`,
      };
    }
    if (status === 202) {
      return {
        state: "failed",
        code: "research_not_finished",
        detail: `The evidence provider still reports research run ${runId} as unfinished.`,
      };
    }
    if (status !== 200) {
      const error = providerError(body);
      return {
        state: "failed",
        code: "evidence_provider_failed",
        detail: error.message || `The evidence provider returned ${status} reading research.`,
      };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {
        state: "failed",
        code: "evidence_bad_response",
        detail: "The finished research answer was not a research-run/1 document.",
      };
    }
    return { state: "ok", document: body };
  }

  async compose(input: Parameters<EvidenceProviderClient["compose"]>[0]): Promise<ManifestResult> {
    const settings = await this.options.settings();
    if (!settings) {
      return {
        state: "gap",
        code: "evidence_provider_not_configured",
        detail: "The evidence provider URL or token is not configured.",
      };
    }

    const context = await this.ownerContext(input.mapping.tenantId);
    if (context.state === "hold") {
      // A record that stopped being confirmed mid-run is a visible hold, not an evidence
      // failure: no provider call is made and nothing is composed from a draft.
      return { state: "gap", code: context.code, detail: context.detail };
    }

    const languages = providerLanguages(input.locales);
    // Which finished runs may the manifest pin? The provider's own ledger answers that; a
    // platform that guessed would either cite nothing or cite a run it never had. A provider
    // that does not answer the question is a failure, not an empty evidence set.
    const research = await this.finishedResearch(settings, input);
    if (research.state === "failed") return research.result;
    const body = {
      schemaVersion: "manifest/1",
      kind: "manifest_request",
      tenantId: input.mapping.tenantId,
      siteId: input.mapping.siteId,
      projectId: input.mapping.projectId,
      purpose: PURPOSE[input.contentKind],
      // Named, never inferred: the compose request pins exactly these runs.
      ...(research.runIds.length ? { researchRunIds: research.runIds } : {}),
      scope: {
        // The owner record has a market and no city. An absent fact is null, which is what the
        // frozen scope allows; the provider's `city`-shaped gaps speak for themselves.
        market: context.context.market,
        city: null,
        topics: scopeTopics(context.context, input.subject),
        languages: languages.languages,
        window: null,
      },
    };

    const created = await this.call(settings, "/v1/manifests", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (created.state !== "response") return this.transportFailure(created, "composing the evidence set");

    if (created.status < 200 || created.status > 299) {
      const error = providerError(created.body);
      if (created.status === 429 || created.status >= 500) {
        return { state: "failed", code: "evidence_unavailable", detail: `The evidence provider returned ${created.status} while composing the evidence set.${error.message ? `: ${error.message}` : ""}` };
      }
      if (created.status === 401 || created.status === 403) {
        return {
          state: "failed",
          code: "provider_auth",
          detail: error.message || "The evidence provider refused the platform credential.",
        };
      }
      if (created.status === 409) {
        const code = error.code === "stale_context" ? "evidence_stale_context" : "evidence_provider_failed";
        return { state: "failed", code, detail: error.message || "The evidence provider refused the compose request." };
      }
      if (created.status === 400) {
        // The strict body names the offending field ("scope.languages: Array must contain at
        // most 4 element(s)"), so the detail keeps it.
        return {
          state: "failed",
          code: "provider_bad_request",
          detail: error.message || "The evidence provider rejected the manifest request.",
        };
      }
      return {
        state: "failed",
        code: "evidence_provider_failed",
        detail: error.message || `The evidence provider returned ${created.status}.`,
      };
    }

    const id = (created.body as { id?: unknown } | null)?.id;
    const hash = (created.body as { hash?: unknown } | null)?.hash;
    if (typeof id !== "string" || !id || typeof hash !== "string" || !hash) {
      return { state: "failed", code: "evidence_bad_response", detail: "The compose answer did not carry an id and a hash." };
    }

    const read = await this.call(
      settings,
      `/v1/manifests/${encodeURIComponent(hash)}?tenantId=${encodeURIComponent(input.mapping.tenantId)}`,
      { method: "GET" },
    );
    if (read.state !== "response") return this.transportFailure(read, "reading the evidence set");

    if (read.status === 401 || read.status === 403) {
      return { state: "failed", code: "provider_auth", detail: providerError(read.body).message || "The read was refused." };
    }
    if (read.status === 404) {
      return {
        state: "failed",
        code: "evidence_bad_response",
        detail: "The provider answered with a manifest hash it cannot read back.",
      };
    }
    if (read.status < 200 || read.status > 299) {
      const error = providerError(read.body);
      if (read.status === 429 || read.status >= 500) {
        return { state: "failed", code: "evidence_unavailable", detail: `The evidence provider returned ${read.status} while reading the evidence set.${error.message ? `: ${error.message}` : ""}` };
      }
      return {
        state: "failed",
        code: "evidence_provider_failed",
        detail: error.message || `The evidence provider returned ${read.status} reading the manifest.`,
      };
    }

    const document = read.body as ManifestDocument | null;
    if (!document || typeof document !== "object" || !Array.isArray((document as { passages?: unknown }).passages)) {
      return { state: "failed", code: "evidence_bad_response", detail: "The manifest document is not a manifest/1 body." };
    }
    if ((document as { schemaVersion?: unknown }).schemaVersion !== "manifest/1") {
      return { state: "failed", code: "evidence_bad_response", detail: "The manifest document is not schemaVersion manifest/1." };
    }
    if (typeof document.hash === "string" && document.hash !== hash) {
      return {
        state: "failed",
        code: "evidence_bad_response",
        detail: "The manifest document's hash is not the hash that was read.",
      };
    }

    const passages = document.passages as ManifestPassage[];
    const gaps = gapsOf(document.gaps);
    if (languages.gap) gaps.push(languages.gap);
    const manifest: EvidenceManifest = {
      id: typeof document.id === "string" && document.id ? document.id : id,
      hash: typeof document.hash === "string" && document.hash ? document.hash : hash,
      itemCount: passages.length,
      gaps,
      expiresAt: typeof document.expiresAt === "string" ? document.expiresAt : null,
      document,
    };
    // Zero passages is an empty-evidence result, not a crash: the executor holds it with
    // `evidence_empty`. Gaps with passages are carried and the generation proceeds.
    return { state: "ok", manifest };
  }

  private async listFinishedResearch(
    settings: ProviderSettings,
    mapping: ContentJobMapping,
    purpose: string,
    limit: number,
  ): Promise<{ state: "ok"; items: { runId: string; finishedAt: string | null }[] } | { state: "failed"; result: ManifestResult }> {
    const query = new URLSearchParams({
      tenantId: mapping.tenantId,
      purpose,
      limit: String(limit),
    });
    // A tenant with no site asks about its site-less runs; omitting the parameter is how the
    // provider is told that, and it refuses to equate the two.
    if (mapping.siteId) query.set("siteId", mapping.siteId);
    const listed = await this.call(settings, `/v1/research-runs?${query.toString()}`, { method: "GET" });
    if (listed.state !== "response") {
      return { state: "failed", result: this.transportFailure(listed, "listing finished research") };
    }
    if (listed.status === 401 || listed.status === 403) {
      return {
        state: "failed",
        result: {
          state: "failed",
          code: "provider_auth",
          detail: providerError(listed.body).message || "The evidence provider refused the platform credential.",
        },
      };
    }
    if (listed.status === 404) {
      return {
        state: "failed",
        result: {
          state: "failed",
          code: "research_list_unavailable",
          detail: "This evidence provider cannot list finished research, so no run could be named for the manifest.",
        },
      };
    }
    if (listed.status < 200 || listed.status > 299) {
      const error = providerError(listed.body);
      if (listed.status === 429 || listed.status >= 500) {
        return { state: "failed", result: { state: "failed", code: "evidence_unavailable", detail: `The evidence provider returned ${listed.status} while listing finished research.${error.message ? `: ${error.message}` : ""}` } };
      }
      return {
        state: "failed",
        result: {
          state: "failed",
          code: "evidence_provider_failed",
          detail: error.message || `The evidence provider returned ${listed.status} listing research.`,
        },
      };
    }
    const items = (listed.body as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) {
      return {
        state: "failed",
        result: {
          state: "failed",
          code: "evidence_bad_response",
          detail: "The research list answer carried no items array.",
        },
      };
    }
    return {
      state: "ok",
      items: items.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const record = item as { runId?: unknown; finishedAt?: unknown };
        if (typeof record.runId !== "string" || !record.runId) return [];
        return [{
          runId: record.runId,
          finishedAt: typeof record.finishedAt === "string" ? record.finishedAt : null,
        }];
      }),
    };
  }

  /**
   * The finished runs this brief may pin, newest first.
   *
   * The provider's own ledger is the only honest answer: a run id the platform guessed would
   * name evidence it never received. A provider without the list is a coded failure — treating
   * it as "no research" would put `research_unavailable` in a manifest that was never asked.
   * Alongside the purpose-specific runs, the newest finished `market` run from the last 8 days
   * is pinned; when there is none the manifest is still composed and the provider's own gap says
   * why no market evidence was supplied.
   */
  private async finishedResearch(
    settings: ProviderSettings,
    input: Parameters<EvidenceProviderClient["compose"]>[0],
  ): Promise<{ state: "ok"; runIds: string[] } | { state: "failed"; result: ManifestResult }> {
    const own = await this.listFinishedResearch(settings, input.mapping, PURPOSE[input.contentKind], 5);
    if (own.state === "failed") return { state: "failed", result: own.result };
    const market = await this.listFinishedResearch(settings, input.mapping, "market", 1);
    if (market.state === "failed") return { state: "failed", result: market.result };

    const cutoff = Date.now() - MARKET_RESEARCH_FRESH_MS;
    const newestMarket = market.items.find((item) => {
      if (!item.finishedAt) return true;
      const at = Date.parse(item.finishedAt);
      return !Number.isFinite(at) || at >= cutoff;
    });
    // The lists are capped by the provider too; a manifest pins at most 20.
    const runIds = [
      ...new Set([
        ...own.items.map((item) => item.runId),
        ...(newestMarket ? [newestMarket.runId] : []),
      ]),
    ].slice(0, 20);
    return { state: "ok", runIds };
  }

  private ownerContext(customerId: string): Promise<OwnerContextRead> {
    if (this.options.ownerContext) return this.options.ownerContext(customerId);
    return Promise.resolve({
      state: "hold",
      code: "owner_facts_missing",
      detail: "No owner record reader was configured.",
    });
  }

  private transportFailure(attempt: { state: "timeout"; elapsedMs: number } | { state: "unreachable"; detail: string; elapsedMs: number }, callName: string): ManifestResult {
    if (attempt.state === "timeout") {
      return { state: "failed", code: "evidence_timeout", detail: `The evidence provider did not answer in time (${callName}, ${attempt.elapsedMs} ms).` };
    }
    return { state: "failed", code: "evidence_unreachable", detail: `${attempt.detail} (${callName}, ${attempt.elapsedMs} ms)` };
  }

  private researchTransportFailure(
    attempt: { state: "timeout"; elapsedMs: number } | { state: "unreachable"; detail: string; elapsedMs: number },
    callName = "the research request",
  ): { state: "failed"; code: string; detail: string } {
    if (attempt.state === "timeout") {
      return { state: "failed", code: "evidence_timeout", detail: `The evidence provider did not answer in time (${callName}, ${attempt.elapsedMs} ms).` };
    }
    return { state: "failed", code: "evidence_unreachable", detail: `${attempt.detail} (${callName}, ${attempt.elapsedMs} ms)` };
  }

  private async call(
    settings: ProviderSettings,
    path: string,
    init: { method: "GET" | "POST"; body?: string },
  ): Promise<Attempt> {
    const startedAt = Date.now();
    const url = `${settings.baseUrl.replace(/\/$/, "")}${path}`;
    try {
      const response = await this.fetchImpl(url, {
        method: init.method,
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "application/json",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
        body: init.body,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        cache: "no-store",
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      return { state: "response", status: response.status, body, elapsedMs: Date.now() - startedAt };
    } catch (error) {
      const elapsedMs = Date.now() - startedAt;
      if (isTimeout(error)) return { state: "timeout", elapsedMs };
      return { state: "unreachable", detail: safe((error as Error)?.message, 300) || "The evidence provider could not be reached.", elapsedMs };
    }
  }
}

/** The production wiring: one credential for every tenant, read when a call is made. */
export function productionEvidenceProviderClient(
  database: D1Database,
  settings: () => Promise<ProviderSettings | null>,
): HttpEvidenceProviderClient {
  return new HttpEvidenceProviderClient({
    settings,
    ownerContext: (customerId) => readOwnerContentContext(database, customerId),
  });
}
