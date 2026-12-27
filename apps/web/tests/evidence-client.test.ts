import { afterEach, describe, expect, it } from "vitest";

import { HttpEvidenceProviderClient, providerLanguages, type ResearchRequestPayload } from "@/lib/evidence-client";
import type { ContentJobMapping } from "@/lib/content-job-mapping";
import type { OwnerContentContext } from "@/lib/content-job-context";
import type { ContentKind } from "@/lib/content-jobs";
import { startStub, type Stub, type StubReply } from "./fixtures/http-stub";

/**
 * The evidence provider client against recorded `manifest/1` bodies.
 *
 * The provider has two routes and one answer each: compose returns only `{id, hash}`, and
 * everything the platform needs is in the document the second call returns.
 */

const OWNER: OwnerContentContext = {
  revision: 3,
  name: "Fixture Bakery",
  market: "Bristol",
  audience: "People who live nearby",
  topics: ["bread", "seasonal produce"],
  services: ["baking"],
  language: "en",
  brief: "A small neighbourhood bakery.",
  facts: ["Open Tuesday to Sunday"],
};

const MAPPING: ContentJobMapping = {
  tenantId: "cust_fixture",
  editorialTenant: "fixture-editorial",
  siteId: "crawl-site-1",
  projectId: "crawl-project-1",
  destinationSiteId: "wix-site-1",
  domain: "fixture.invalid",
};

const HASH = "sha256:2f83cc8d";

const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

async function stubFor(
  handler: Parameters<typeof startStub>[0],
  research: StubReply = { status: 200, json: { schemaVersion: "research-runs/1", items: [] } },
): Promise<Stub> {
  // Every compose asks which finished runs exist first. A test that cares answers for itself;
  // one that does not gets the honest empty ledger, so its handler only sees the compose calls.
  const stub = await startStub(async (request) => {
    if (request.method === "GET" && request.pathname === "/v1/research-runs") return research;
    return handler(request);
  });
  other.push(stub);
  return stub;
}

function clientFor(
  stub: Stub,
  options: { owner?: OwnerContentContext; timeoutMs?: number; fetch?: typeof fetch } = {},
): HttpEvidenceProviderClient {
  return new HttpEvidenceProviderClient({
    settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
    ownerContext: async () => ({ state: "ok", context: options.owner ?? OWNER }),
    timeoutMs: options.timeoutMs ?? 1000,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

function composeInput(overrides: Partial<Parameters<HttpEvidenceProviderClient["compose"]>[0]> = {}) {
  return {
    jobId: "job-1",
    runId: "run-1",
    customerId: "cust_fixture",
    definitionRevision: 1,
    occurrenceKey: "manual:request-1",
    destinationRef: "fixture-site",
    contentKind: "article" as ContentKind,
    subject: "The winter menu",
    instruction: "Write about the winter menu",
    locales: ["en-US", "es-419"],
    contextRevision: 3,
    mapping: MAPPING,
    ...overrides,
  };
}

function passage(index: number) {
  return {
    passageId: `p_${index}`,
    runId: null,
    sourceId: `src_${index}`,
    kind: "crawl",
    url: `https://fixture.invalid/${index}`,
    title: `Page ${index}`,
    publisher: "Fixture",
    publishedAt: null,
    fetchedAt: "2026-12-01T00:00:00Z",
    contentHash: `sha256:passage${index}`,
    language: "en",
    quote: `A quoted passage ${index}.`,
    internalUseOnly: false,
  };
}

function manifestDocument(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "manifest/1",
    id: "m_7afbdf4a80e6a60f952a9014",
    hash: HASH,
    tenantId: "cust_fixture",
    siteId: "crawl-site-1",
    purpose: "article",
    scope: { market: "Bristol", city: null, topics: ["bread"], languages: ["en-us", "es-419"], window: null },
    pins: { context: {}, knowledge: null, crawl: [], research: [] },
    business: {},
    withdrawn: [],
    passages: [passage(1), passage(2)],
    conflicts: [],
    gaps: [{ field: "research_unavailable", why: 'a "article" needs a finished research run, and none was supplied' }],
    createdAt: "2026-12-08T00:00:00Z",
    expiresAt: "2027-01-07T00:00:00Z",
    ...overrides,
  };
}

describe("compose", () => {
  it("composes a manifest and derives the count and gaps from the document", async () => {
    const stub = await stubFor((request) => {
      if (request.method === "POST") {
        expect(request.pathname).toBe("/v1/manifests");
        expect(request.headers.authorization).toBe("Bearer provider-token");
        return { status: 201, json: { id: "m_7afbdf4a80e6a60f952a9014", hash: HASH } };
      }
      expect(request.pathname).toBe(`/v1/manifests/${encodeURIComponent(HASH)}`);
      expect(request.query.get("tenantId")).toBe("cust_fixture");
      return { status: 200, json: manifestDocument() };
    });

    const result = await clientFor(stub).compose(composeInput());
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    expect(result.manifest).toMatchObject({
      id: "m_7afbdf4a80e6a60f952a9014",
      hash: HASH,
      itemCount: 2,
      expiresAt: "2027-01-07T00:00:00Z",
    });
    expect(result.manifest.gaps).toEqual([
      { field: "research_unavailable", why: 'a "article" needs a finished research run, and none was supplied' },
    ]);
    expect(result.manifest.document?.passages).toHaveLength(2);

    const body = stub.requests.find((request) => request.method === "POST")!.body as Record<string, unknown>;
    expect(body).toEqual({
      schemaVersion: "manifest/1",
      kind: "manifest_request",
      tenantId: "cust_fixture",
      siteId: "crawl-site-1",
      projectId: "crawl-project-1",
      purpose: "article",
      scope: {
        market: "Bristol",
        city: null,
        topics: ["bread", "seasonal produce", "The winter menu"],
        languages: ["en-us", "es-419"],
        window: null,
      },
    });
  });

  it("sends the service's purpose for each content kind", async () => {
    const expected: Record<string, string> = {
      article: "article",
      collection_entry: "collection_entry",
      social: "social_copy",
      newsletter: "newsletter_edition",
    };
    for (const [kind, purpose] of Object.entries(expected)) {
      const stub = await stubFor((request) =>
        request.method === "POST" ? { status: 201, json: { id: "m_1", hash: HASH } } : { status: 200, json: manifestDocument({ purpose }) },
      );
      const result = await clientFor(stub).compose(composeInput({ contentKind: kind as ContentKind }));
      expect(result.state).toBe("ok");
      expect((stub.requests.find((request) => request.method === "POST")!.body as { purpose?: string }).purpose).toBe(purpose);
    }
  });

  it("treats zero passages as an empty-evidence result, not a crash", async () => {
    const stub = await stubFor((request) =>
      request.method === "POST"
        ? { status: 201, json: { id: "m_empty", hash: HASH } }
        : { status: 200, json: manifestDocument({ id: "m_empty", passages: [], gaps: [{ field: "passages_unavailable", why: "nothing was crawled" }] }) },
    );
    const result = await clientFor(stub).compose(composeInput());
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    expect(result.manifest.itemCount).toBe(0);
    expect(result.manifest.gaps).toEqual([{ field: "passages_unavailable", why: "nothing was crawled" }]);
  });

  it("does not invent a city when the owner record has no location or audience", async () => {
    const stub = await stubFor((request) =>
      request.method === "POST" ? { status: 201, json: { id: "m_1", hash: HASH } } : { status: 200, json: manifestDocument({ passages: [] }) },
    );
    const result = await clientFor(stub, {
      owner: { ...OWNER, market: null, audience: null, topics: [] },
    }).compose(composeInput({ subject: null }));
    expect(result.state).toBe("ok");
    const scope = (stub.requests.find((request) => request.method === "POST")!.body as { scope: Record<string, unknown> }).scope;
    expect(scope.market).toBeNull();
    expect(scope.city).toBeNull();
    expect(scope.topics).toEqual([]);
  });

  it("submits the first four languages and reports the rest as a locale_limit gap", async () => {
    const stub = await stubFor((request) =>
      request.method === "POST" ? { status: 201, json: { id: "m_1", hash: HASH } } : { status: 200, json: manifestDocument({ passages: [] }) },
    );
    const result = await clientFor(stub).compose(
      composeInput({ locales: ["en-US", "fr", "de", "es-419", "pt-BR"] }),
    );
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;
    const scope = (stub.requests.find((request) => request.method === "POST")!.body as { scope: { languages: string[] } }).scope;
    expect(scope.languages).toEqual(["en-us", "fr", "de", "es-419"]);
    expect(result.manifest.gaps).toContainEqual(expect.objectContaining({ field: "locale_limit" }));
    expect(result.manifest.gaps.find((gap) => gap.field === "locale_limit")!.why).toContain("pt-br");
  });

  it("never asks for the count the provider does not carry", () => {
    expect(providerLanguages(["en-US", "es-419"]).languages).toEqual(["en-us", "es-419"]);
    expect(providerLanguages([]).languages).toEqual(["en"]);
  });

  it("maps a 401 to provider_auth", async () => {
    const stub = await stubFor(() => ({ status: 401, json: { schemaVersion: "error/1", error: { code: "UNAUTHORIZED", message: "missing bearer", retryable: false } } }));
    const result = await clientFor(stub).compose(composeInput());
    expect(result).toMatchObject({ state: "failed", code: "provider_auth" });
  });

  it("maps a 409 stale_context to evidence_stale_context", async () => {
    const stub = await stubFor(() => ({
      status: 409,
      json: { schemaVersion: "error/1", error: { code: "stale_context", message: "the platform moved to revision 4", retryable: false } },
    }));
    const result = await clientFor(stub).compose(composeInput());
    expect(result).toMatchObject({ state: "failed", code: "evidence_stale_context", detail: "the platform moved to revision 4" });
  });

  it("maps a 400 to provider_bad_request with the offending field", async () => {
    const stub = await stubFor(() => ({
      status: 400,
      json: { schemaVersion: "error/1", error: { code: "BAD_REQUEST", message: "purpose: Invalid option: collection_entry", retryable: false } },
    }));
    const result = await clientFor(stub).compose(composeInput({ contentKind: "collection_entry" }));
    expect(result).toMatchObject({ state: "failed", code: "provider_bad_request" });
    if (result.state !== "failed") return;
    expect(result.detail).toContain("purpose");
  });

  it("maps a 5xx to evidence_unavailable and a timeout to evidence_timeout", async () => {
    const failed = await stubFor(() => ({ status: 503, json: { schemaVersion: "error/1", error: { code: "ENQUEUE_FAILED", message: "queue down", retryable: true } } }));
    expect(await clientFor(failed).compose(composeInput())).toMatchObject({ state: "failed", code: "evidence_unavailable" });

    const slow = await stubFor(() => ({ status: 201, json: { id: "m_1", hash: HASH }, delayMs: 300 }));
    expect(await clientFor(slow, { timeoutMs: 40 }).compose(composeInput())).toMatchObject({
      state: "failed",
      code: "evidence_timeout",
    });
  });

  it("maps a compose answer without a hash to evidence_bad_response", async () => {
    const stub = await stubFor(() => ({ status: 201, json: { id: "m_1" } }));
    expect(await clientFor(stub).compose(composeInput())).toMatchObject({ state: "failed", code: "evidence_bad_response" });
  });

  it("refuses a document that is not manifest/1", async () => {
    const stub = await stubFor((request) =>
      request.method === "POST" ? { status: 201, json: { id: "m_1", hash: HASH } } : { status: 200, json: manifestDocument({ schemaVersion: "manifest/2" }) },
    );
    expect(await clientFor(stub).compose(composeInput())).toMatchObject({ state: "failed", code: "evidence_bad_response" });
  });

  it("holds when its settings are absent, without a request", async () => {
    const stub = await stubFor(() => ({ status: 201, json: { id: "m_1", hash: HASH } }));
    const result = await new HttpEvidenceProviderClient({
      settings: async () => null,
      ownerContext: async () => ({ state: "ok", context: OWNER }),
    }).compose(composeInput());
    expect(result).toMatchObject({ state: "gap", code: "evidence_provider_not_configured" });
    expect(stub.requests).toHaveLength(0);
  });

  it("holds before any request when the owner record is missing", async () => {
    const stub = await stubFor(() => ({ status: 201, json: { id: "m_1", hash: HASH } }));
    const result = await new HttpEvidenceProviderClient({
      settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
      ownerContext: async () => ({ state: "hold", code: "owner_facts_missing", detail: "no record" }),
    }).compose(composeInput());
    expect(result).toMatchObject({ state: "gap", code: "owner_facts_missing" });
    expect(stub.requests).toHaveLength(0);
  });
});

describe("research runs named in the manifest request", () => {
  it("sends the ids the provider lists, and only those", async () => {
    const stub = await stubFor(
      (request) => {
        if (request.method === "POST") {
          return { status: 201, json: { id: "m_7afbdf4a80e6a60f952a9014", hash: HASH } };
        }
        return { status: 200, json: manifestDocument() };
      },
      {
        status: 200,
        json: {
          schemaVersion: "research-runs/1",
          items: [{ runId: "run_new" }, { runId: "run_old" }, { runId: "" }],
        },
      },
    );

    const result = await clientFor(stub).compose(composeInput());
    expect(result.state).toBe("ok");
    const list = stub.requests.find((request) => request.pathname === "/v1/research-runs")!;
    expect(list.query.get("tenantId")).toBe("cust_fixture");
    expect(list.query.get("siteId")).toBe("crawl-site-1");
    expect(list.query.get("purpose")).toBe("article");
    const body = stub.requests.find((request) => request.method === "POST")!.body as {
      researchRunIds?: string[];
    };
    // An empty id is not a run: the client drops it instead of naming nothing.
    expect(body.researchRunIds).toEqual(["run_new", "run_old"]);
  });

  it("fails with a coded reason when the provider cannot list research", async () => {
    const stub = await stubFor(
      () => ({ status: 500, json: {} }),
      { status: 404, json: {} },
    );

    const result = await clientFor(stub).compose(composeInput());
    expect(result).toEqual({
      state: "failed",
      code: "research_list_unavailable",
      detail: expect.any(String),
    });
    expect(stub.requests.some((request) => request.method === "POST")).toBe(false);
  });
});

function startInput(): ResearchRequestPayload {
  return {
    schemaVersion: "research-run/1",
    kind: "research_request",
    tenantId: "cust_fixture",
    siteId: "crawl-site-1",
    purpose: "market",
    question: "What do people in Bristol need?",
    scope: {
      market: "Bristol",
      city: null,
      neighborhoods: [],
      topics: ["bread"],
      languages: ["en"],
      window: { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z" },
      geography: null,
    },
    context: { profileRevision: 1, profileHash: `sha256:${"0".repeat(64)}` },
    budget: { maxSources: 30, maxCostUsd: 1, maxWallSeconds: 900 },
    idempotencyKey: "market:cust_fixture:2026-W51",
    requestedBy: { appId: "headless-platform", runId: null, actionId: null },
  };
}

describe("research run start", () => {
  it("maps a non-retryable refusal to evidence_refused with the provider's code and message", async () => {
    const stub = await stubFor((request) => {
      expect(request.method).toBe("POST");
      expect(request.pathname).toBe("/v1/research-runs");
      return {
        status: 409,
        json: {
          schemaVersion: "error/1",
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "idempotency key already used for a different request",
            retryable: false,
          },
        },
      };
    });
    const result = await clientFor(stub).startResearch(startInput());
    expect(result).toEqual({
      state: "failed",
      code: "evidence_refused",
      detail: "IDEMPOTENCY_CONFLICT: idempotency key already used for a different request",
    });
  });

  it("keeps a 409 or 503 without retryable:false as evidence_provider_failed", async () => {
    const conflict = await stubFor(() => ({
      status: 409,
      json: {
        schemaVersion: "error/1",
        error: { code: "IDEMPOTENCY_CONFLICT", message: "request still in flight", retryable: true },
      },
    }));
    expect(await clientFor(conflict).startResearch(startInput())).toMatchObject({
      state: "failed",
      code: "evidence_provider_failed",
      detail: "request still in flight",
    });

    const down = await stubFor(() => ({
      status: 503,
      json: {
        schemaVersion: "error/1",
        error: { code: "ENQUEUE_FAILED", message: "queue down" },
      },
    }));
    expect(await clientFor(down).startResearch(startInput())).toMatchObject({
      state: "failed",
      code: "evidence_provider_failed",
      detail: "queue down",
    });
  });
});

describe("research result detail read", () => {
  it("sends the tenant on the read and returns the finished document", async () => {
    const result = { schemaVersion: "research-run/1", kind: "research_result", runId: "run_1" };
    const stub = await stubFor((request) => {
      expect(request.method).toBe("GET");
      expect(request.pathname).toBe("/v1/research-runs/run_1");
      expect(request.query.get("tenantId")).toBe("cust_fixture");
      return { status: 200, json: result };
    });
    const read = await clientFor(stub).readResearchResult("run_1", "cust_fixture");
    expect(read).toEqual({ state: "ok", document: result });
    expect(stub.requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("fails on a 202 status object and on a provider 404", async () => {
    const pending = await stubFor(() => ({
      status: 202,
      json: { runId: "run_1", status: "running", error: null },
    }));
    expect(await clientFor(pending).readResearchResult("run_1", "cust_fixture")).toMatchObject({
      state: "failed",
      code: "research_not_finished",
    });
    const missing = await stubFor(() => ({ status: 404, json: { error: "not found" } }));
    expect(await clientFor(missing).readResearchResult("run_1", "other_tenant")).toMatchObject({
      state: "failed",
      code: "research_not_found",
    });
  });
});

describe("transient evidence provider failures", () => {
  it.each([429, 503])("marks create status %i unavailable with its call name", async (status) => {
    const stub = await stubFor(() => ({ status, json: { error: { message: "temporary" } } }));
    expect(await clientFor(stub).compose(composeInput())).toMatchObject({
      state: "failed", code: "evidence_unavailable", detail: expect.stringContaining("composing the evidence set"),
    });
  });

  it.each([429, 503])("marks read status %i unavailable with its call name", async (status) => {
    const stub = await stubFor((request) => request.method === "POST"
      ? { status: 201, json: { id: "m1", hash: HASH } }
      : request.pathname.startsWith("/v1/manifests/")
        ? { status, json: { error: { message: "temporary" } } }
        : { status: 200, json: { schemaVersion: "research-runs/1", items: [] } });
    expect(await clientFor(stub).compose(composeInput())).toMatchObject({
      state: "failed", code: "evidence_unavailable", detail: expect.stringContaining("reading the evidence set"),
    });
  });

  it.each([429, 503])("marks list status %i unavailable with its call name", async (status) => {
    const stub = await stubFor(() => ({ status: 200, json: { id: "m1", hash: HASH } }),
      { status, json: { error: { message: "temporary" } } });
    expect(await clientFor(stub).compose(composeInput())).toMatchObject({
      state: "failed", code: "evidence_unavailable", detail: expect.stringContaining("listing finished research"),
    });
  });

  it("names the timed-out call and includes elapsed milliseconds", async () => {
    // Deterministic transport, no wall clock: the double answers the two finished-research
    // list reads and rejects the compose POST with the same `TimeoutError` the client's
    // abort signal produces. A loaded machine can therefore only ever fail the POST call.
    const calls: { method: string; path: string }[] = [];
    const timedOutPost: typeof fetch = async (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : String(input));
      const method = init?.method ?? request?.method ?? "GET";
      calls.push({ method, path: url.pathname });
      if (method === "POST") throw new DOMException("The operation timed out.", "TimeoutError");
      return new Response(JSON.stringify({ schemaVersion: "research-runs/1", items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const stub = await stubFor(() => ({ status: 201, json: { id: "m1", hash: HASH } }));
    const result = await clientFor(stub, { fetch: timedOutPost }).compose(composeInput());
    expect(result).toMatchObject({ state: "failed", code: "evidence_timeout" });
    if (result.state !== "failed") throw new Error("expected timeout failure");
    expect(result.detail).toMatch(/composing the evidence set, \d+ ms/);
    expect(calls).toEqual([
      { method: "GET", path: "/v1/research-runs" },
      { method: "GET", path: "/v1/research-runs" },
      { method: "POST", path: "/v1/manifests" },
    ]);
  });

  it.each([[400, "provider_bad_request"], [401, "provider_auth"], [409, "evidence_provider_failed"]] as const)(
    "keeps create status %i mapped to %s", async (status, code) => {
      const stub = await stubFor(() => ({ status, json: { error: { message: "unchanged" } } }));
      expect(await clientFor(stub).compose(composeInput())).toMatchObject({ state: "failed", code });
    },
  );
});
