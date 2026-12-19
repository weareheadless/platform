import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  HttpEditorialResearchAssessmentClient,
  MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES,
  RESEARCH_ASSESSMENT_REQUEST_SCHEMA,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  type EditorialResearchAssessmentResult,
  type ResearchAssessmentRequest,
} from "@/lib/editorial-research-assessment-client";
import {
  HttpMarketIntelligenceClient,
  type MarketIntelligenceExpectedAssignment,
} from "@/lib/market-intelligence";
import type { MarketIntelligenceEditorialHandoff } from "@/lib/market-intelligence-editorial-handoff";

/**
 * Offline proof for the standalone Platform client of Editorial's opt-in
 * `POST /v1/research-assessments` contract.
 *
 * Standalone tests always run against fetch doubles and cover strict request/response validation,
 * provider-identity preflight, handoff/response consistency, the bounded response stream,
 * redaction, no redirects and no retries. Cross-repo tests are opt-in through the test-only
 * EDITORIAL_CHECKOUT environment variable: unset skips only those tests, and an invalid path
 * fails them. They read the two provider fixtures with Platform's real
 * `readCompletedRunForEditorial` (two GETs), then send the handoff to Editorial's real FastAPI
 * application through `TestClient` in the existing isolated stdio bridge — no sockets and only a
 * minimal subprocess environment. Editorial's trusted context, including the expected companion
 * digest, comes from independent synthetic fixture pins supplied outside the HTTP request.
 */

type FixtureScenario =
  | "findings"
  | "findings_independent_provenance"
  | "no_material_change"
  | "needs_research"
  | "missing_companion";
type Fixture = {
  schemaVersion: string;
  scenario: FixtureScenario;
  tenantId: string;
  runId: string;
  requests: {
    legacy: { method: "GET"; path: string };
    companion: { method: "GET"; path: string };
  };
  legacy: { status: number; body: unknown };
  companion: { status: number; body: unknown };
};

type TrustedCoverage = {
  snapshot_id: string;
  revision: string;
  complete: boolean;
  items?: Array<{
    canonical_id: string;
    revision: string;
    topic_identity: string;
    facts: Array<{
      key: string;
      value: string;
      scope?: string;
      qualification?: string;
    }>;
    aliases?: string[];
    locales?: string[];
    adapters?: string[];
  }>;
};

type TrustedContext = {
  scenario: FixtureScenario;
  tenant: string;
  site_id: string;
  run_id: string;
  expected_companion_digest: string | null;
  profile_id: string;
  profile_revision: number;
  profile_hash: string;
  as_of: string;
  context_expiry: string;
  change_led: boolean;
  assignment_id: string;
  purpose: string;
  topic_identity: string;
  other_tenant: string;
  coverage: TrustedCoverage;
};

type CapturedProviderRequest = { method: string; url: URL; authorization: string | null };
type CapturedEditorialRequest = {
  method: string;
  url: URL;
  authorization: string | null;
  accept: string | null;
  contentType: string | null;
  redirect: RequestInit["redirect"];
  cache: RequestInit["cache"];
  body: string | null;
  hasSignal: boolean;
};
type BridgeAssessmentResponse = {
  status: number;
  body: unknown;
  resolver_calls: Array<[string, string]>;
  environment_keys: string[];
};

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const HARNESS = fileURLToPath(
  new URL("./helpers/editorial_research_commissioning_harness.py", import.meta.url),
);
const PROVIDER_BASE_URL = "http://provider.test";
const PROVIDER_TOKEN = "provider-secret-token";
const EDITORIAL_BASE_URL = "http://editorial.test";
const EDITORIAL_WRITE_TOKEN = "write-token";
const EDITORIAL_CHECKOUT = process.env.EDITORIAL_CHECKOUT?.trim() ?? "";
const describeCrossRepo = EDITORIAL_CHECKOUT ? describe : describe.skip;

const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const PROFILE_ID = "p_northport_desk";
const ASSIGNMENT_ID = "post_api_fixture";
const TOPIC_IDENTITY = "northport:market-stall-fees:2027";
const FRESH_AS_OF = "2027-04-05T10:00:00Z";
const EXPIRED_AS_OF = "2027-04-06T10:00:01Z";
const CONTEXT_EXPIRY = "2027-04-06T10:00:00Z";
const SAFE_MISSING_COMPANION_MESSAGE = "market intelligence companion is not available";

const INDEPENDENT_RUN_ID = "run_api_fixture_findings_independent_provenance";
const INDEPENDENT_FIXTURE_SHA256 =
  "ed3a132e525c932df7de9147fe2dd1d074154d38ca88f087fc2ee9f62e393678";
const INDEPENDENT_COMPANION_DIGEST =
  "sha256:e9aa95c17b600100f8f0cde781b637cba524f961ba61861d509048d0793f157c";
const INDEPENDENT_LEGACY_DIGEST =
  "sha256:f4123fc2ce5de0fc2939253d91187be3af44a2ada9726e62a319424319266c36";
const INDEPENDENT_TOPIC_IDENTITY = "cinderport:commercial-berthing-fees:2027";
const INDEPENDENT_FACT_KEY = "mkt_find:0f70465864574202efa1b132";
const PRIOR_LEGACY_FACT_KEY = "mkt_find:5a1f0c3d7e9b2468ac13579b";
const INDEPENDENT_FACT_VALUE =
  "Cinderport's 2027 inner harbour commercial berthing fee for visiting cargo barges rises from £48 to £56 per metre per day from 1 May 2027, and the separate £12 weekly waste-handling charge is withdrawn from the same date.";
const INDEPENDENT_STALE_FACT_VALUE =
  "Cinderport's 2026 inner harbour commercial berthing fee for visiting cargo barges is £48 per metre per day.";
const INDEPENDENT_UNRESOLVED_EDGE =
  "Whether Cinderport's outer waiting-pontoon berths are covered by the £56 inner-harbour fee remains unresolved";

/**
 * Trusted synthetic pins matching Editorial's `tests/test_research_assessment_api.py`.
 * They are asserted here and passed to the bridge as trusted context; they are never read from
 * the handoff or request.
 */
const TRUSTED_COMPANION_DIGESTS: Record<FixtureScenario, string | null> = {
  findings: "sha256:8be59406f47d607804c2968d0777695929354c1cb16aba2e719d08da0a3eee3d",
  findings_independent_provenance: INDEPENDENT_COMPANION_DIGEST,
  needs_research: "sha256:c2994c425993f805ad43a82373227cd3d5afe648f9e552d1d58f82084bc90a90",
  no_material_change: "sha256:15e3d170bbd069a1896fb91b9ec006d2a286702398b561091a49525b0d36e18f",
  missing_companion: null,
};

/** Actionable `needs_reporting` reasons from Editorial's actual commission.py. */
const KNOWN_COMMISSION_NEEDS_REPORTING_REASONS = [
  "ambiguous_target",
  "contradictory_coverage",
  "contradictory_reporting",
  "contradictory_requirements",
  "cross_tenant_input",
  "duplicate_observation_id",
  "fact_scope_mismatch",
  "inconsistent_provenance_root",
  "ineligible_source",
  "insufficient_independent_provenance",
  "invalid_authority",
  "invalid_fact",
  "invalid_identity",
  "invalid_required_fact_ownership",
  "invalid_scope",
  "incorrect_authority",
  "missing_passage_refs",
  "missing_provenance_root",
  "missing_reporting",
  "missing_required_facts",
  "missing_source_identity",
  "missing_topic_identity",
  "scope_mismatch",
  "snapshot_mismatch",
  "stale_reporting",
  "target_revision_mismatch",
  "target_topic_mismatch",
  "unknown_coverage",
  "unknown_target",
] as const;

function loadFixture(scenario: FixtureScenario): Fixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, `${scenario}.json`), "utf8")) as Fixture;
}

function handoffFor(fixture: Fixture): MarketIntelligenceEditorialHandoff {
  const companionBody =
    fixture.scenario === "missing_companion"
      ? {
          schemaVersion: "error/1",
          error: {
            code: "NOT_FOUND",
            message: SAFE_MISSING_COMPANION_MESSAGE,
            retryable: false,
          },
        }
      : structuredClone(fixture.companion.body);
  return {
    schemaVersion: "platform-market-intelligence-handoff/1",
    legacyResponse: { status: 200, body: structuredClone(fixture.legacy.body) },
    companionResponse: {
      status: fixture.scenario === "missing_companion" ? 404 : 200,
      body: companionBody,
    },
    envelopeDigest: TRUSTED_COMPANION_DIGESTS[fixture.scenario],
  };
}

function stoppedHandoffFor(fixture: Fixture): MarketIntelligenceEditorialHandoff {
  const handoff = handoffFor(fixture);
  const body = handoff.companionResponse.body as Record<string, unknown>;
  body.investigation = {
    id: "inv_stopped_fixture",
    status: "stopped",
    outcome: "needs_research",
    stopReason: "budget_exhausted",
    rounds: 2,
    unresolvedQuestions: [],
  };
  body.report = null;
  body.readSources = [];
  return handoff;
}

function independentCoverage(kind: "empty" | "stale" | "current" | "prior_legacy"): TrustedCoverage {
  const base = { snapshot_id: "cov_cinderport_1", revision: "cov_rev_1", complete: true };
  if (kind === "empty") return { ...base, items: [] };
  return {
    ...base,
    items: [
      {
        canonical_id: "guide_cinderport_berthing",
        revision: "r7",
        topic_identity: INDEPENDENT_TOPIC_IDENTITY,
        facts: [
          {
            key: kind === "prior_legacy" ? PRIOR_LEGACY_FACT_KEY : INDEPENDENT_FACT_KEY,
            value: kind === "stale" ? INDEPENDENT_STALE_FACT_VALUE : INDEPENDENT_FACT_VALUE,
          },
        ],
      },
    ],
  };
}

function requestFor(fixture: Fixture): ResearchAssessmentRequest {
  return { tenantId: TENANT, runId: fixture.runId, handoff: handoffFor(fixture) };
}

function assessmentClient(
  fetchImpl: typeof fetch,
  settings: () => Promise<{ baseUrl: string; token: string } | null> = async () => ({
    baseUrl: EDITORIAL_BASE_URL,
    token: EDITORIAL_WRITE_TOKEN,
  }),
): HttpEditorialResearchAssessmentClient {
  return new HttpEditorialResearchAssessmentClient({ settings, fetch: fetchImpl, timeoutMs: 1000 });
}

function serveEditorialReply(reply: {
  status?: number;
  body?: unknown;
  text?: string;
  error?: unknown;
  redirected?: boolean;
}): { fetchImpl: typeof fetch; requests: CapturedEditorialRequest[] } {
  const requests: CapturedEditorialRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    requests.push({
      method: init?.method ?? "GET",
      url,
      authorization: headers.get("authorization"),
      accept: headers.get("accept"),
      contentType: headers.get("content-type"),
      redirect: init?.redirect,
      cache: init?.cache,
      body: typeof init?.body === "string" ? init.body : null,
      hasSignal: init?.signal instanceof AbortSignal,
    });
    if (reply.error !== undefined) throw reply.error;
    const response = new Response(
      reply.text !== undefined ? reply.text : JSON.stringify(reply.body ?? null),
      { status: reply.status ?? 200, headers: { "content-type": "application/json" } },
    );
    if (reply.redirected) Object.defineProperty(response, "redirected", { value: true });
    return response;
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function acceptedBody(fixture: Fixture, decision: string, reason: string): Record<string, unknown> {
  return {
    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
    tenantId: TENANT,
    runId: fixture.runId,
    decision,
    reason,
  };
}

function expectBadResponse(
  result: EditorialResearchAssessmentResult,
  secret?: string,
): void {
  expect(result).toEqual({
    state: "unavailable",
    code: "editorial_bad_response",
    detail: "Editorial answered with an invalid research assessment response.",
  });
  if (secret) expect(JSON.stringify(result)).not.toContain(secret);
}

function isAssessment(
  result: EditorialResearchAssessmentResult,
): asserts result is Extract<EditorialResearchAssessmentResult, { state: "assessed" }> {
  expect(result.state).toBe("assessed");
}

describe("Platform Editorial research assessment client (standalone)", () => {
  it("copies the independent-provenance fixture byte-identically from provider 37fc358", () => {
    const raw = readFileSync(join(FIXTURE_DIR, "findings_independent_provenance.json"), "utf8");
    expect(createHash("sha256").update(raw, "utf8").digest("hex")).toBe(
      INDEPENDENT_FIXTURE_SHA256,
    );
    const fixture = loadFixture("findings_independent_provenance");
    expect(fixture.schemaVersion).toBe("research-api-fixture/1");
    expect(fixture.runId).toBe(INDEPENDENT_RUN_ID);
    expect(fixture.requests.legacy.path).toBe(
      `/v1/research-runs/${INDEPENDENT_RUN_ID}?tenantId=${TENANT}`,
    );
    expect(fixture.requests.companion.path).toBe(
      `/v1/research-runs/${INDEPENDENT_RUN_ID}?tenantId=${TENANT}&view=market-intelligence`,
    );
  });

  it("sends only the strict contract request with Editorial transport conventions", async () => {
    const fixture = loadFixture("findings");
    const request = requestFor(fixture);
    const cases: Array<[string, string]> = [
      ["needs_reporting", "insufficient_independent_provenance"],
      ["skip", "skip_coverage_current"],
      ["hold", "context_expired"],
      ["new", "new_topic_uncovered"],
      ["update_existing", "update_existing_fact_differs"],
    ];
    for (const [decision, reason] of cases) {
      expect(RESEARCH_ASSESSMENT_REQUEST_SCHEMA).toBe("research-assessment/1");
      const { fetchImpl, requests } = serveEditorialReply({
        body: acceptedBody(fixture, decision!, reason!),
      });
      const result = await assessmentClient(fetchImpl).assess(request);
      isAssessment(result);
      expect(result.assessment).toEqual({
        schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        tenantId: TENANT,
        runId: fixture.runId,
        decision,
        reason,
      });
      expect(requests).toHaveLength(1);
      const captured = requests[0]!;
      expect(captured.method).toBe("POST");
      expect(captured.url.toString()).toBe(`${EDITORIAL_BASE_URL}/v1/research-assessments`);
      expect(captured.authorization).toBe(`Bearer ${EDITORIAL_WRITE_TOKEN}`);
      expect(captured.accept).toBe("application/json");
      expect(captured.contentType).toBe("application/json");
      expect(captured.redirect).toBe("error");
      expect(captured.cache).toBe("no-store");
      expect(captured.hasSignal).toBe(true);
      const parsed = JSON.parse(captured.body ?? "null") as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(["handoff", "runId", "schemaVersion", "tenantId"]);
      expect(parsed).toEqual({
        schemaVersion: RESEARCH_ASSESSMENT_REQUEST_SCHEMA,
        tenantId: TENANT,
        runId: fixture.runId,
        handoff: request.handoff,
      });
      for (const forbidden of [
        "profileId",
        "profileRevision",
        "profileHash",
        "asOf",
        "contextExpiry",
        "expectedCompanionDigest",
        "scope",
        "assignmentId",
      ]) {
        expect(parsed).not.toHaveProperty(forbidden);
      }
    }
    expect(Object.getOwnPropertyNames(HttpEditorialResearchAssessmentClient.prototype).sort()).toEqual([
      "assess",
      "constructor",
    ]);
  });

  it("rejects invalid input and missing settings before making any request", async () => {
    const fixture = loadFixture("findings");
    const valid = requestFor(fixture);
    const handoff = valid.handoff;
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new Error("fetch must not be called for invalid input");
    }) as typeof fetch;

    const invalidInputs: unknown[] = [
      null,
      {},
      { ...valid, extra: "SECRET-EXTRA" },
      { ...valid, tenantId: "" },
      { ...valid, tenantId: "bad tenant!" },
      { ...valid, tenantId: `${TENANT}\n` },
      { ...valid, tenantId: "a".repeat(121) },
      { ...valid, runId: "" },
      { ...valid, runId: "run secret" },
      { ...valid, handoff: { ...handoff, schemaVersion: "platform-market-intelligence-handoff/2" } },
      { ...valid, handoff: { ...handoff, legacyResponse: { status: 201, body: {} } } },
      { ...valid, handoff: { ...handoff, companionResponse: { status: 500, body: {} } } },
      { ...valid, handoff: { ...handoff, envelopeDigest: null } },
      {
        ...valid,
        handoff: {
          ...handoff,
          legacyResponse: { ...handoff.legacyResponse, headers: "SECRET-HEADERS" },
        },
      },
      { ...valid, handoff: { ...handoff, extra: "SECRET-HANDOFF" } },
      {
        ...valid,
        handoff: {
          ...handoff,
          companionResponse: {
            status: 404,
            body: {
              schemaVersion: "error/1",
              error: { code: "NOT_FOUND", message: "missing", retryable: false },
            },
          },
          envelopeDigest: TRUSTED_COMPANION_DIGESTS.findings,
        },
      },
    ];
    for (const input of invalidInputs) {
      const result = await assessmentClient(fetchImpl).assess(input as ResearchAssessmentRequest);
      expect(result).toEqual({
        state: "unavailable",
        code: "editorial_invalid_input",
        detail: "The Editorial research assessment input is invalid.",
      });
      expect(JSON.stringify(result)).not.toContain("SECRET");
    }
    expect(calls).toBe(0);

    const unconfigured: Array<() => Promise<{ baseUrl: string; token: string } | null>> = [
      async () => null,
      async () => ({ baseUrl: "", token: EDITORIAL_WRITE_TOKEN }),
      async () => ({ baseUrl: EDITORIAL_BASE_URL, token: "" }),
      async () => ({ baseUrl: "   ", token: EDITORIAL_WRITE_TOKEN }),
    ];
    for (const settings of unconfigured) {
      const result = await assessmentClient(fetchImpl, settings).assess(valid);
      expect(result).toEqual({
        state: "unavailable",
        code: "editorial_not_configured",
        detail: "The Editorial URL or token is not configured.",
      });
    }
    expect(calls).toBe(0);
  });

  it("rejects returned scope, schema, decision, reason and extra-field drift", async () => {
    const fixture = loadFixture("findings");
    const request = requestFor(fixture);
    const base = acceptedBody(fixture, "needs_reporting", "insufficient_independent_provenance");
    const badBodies: Array<{ label: string; body: unknown; secret?: string }> = [
      { label: "wrong tenant", body: { ...base, tenantId: OTHER_TENANT }, secret: OTHER_TENANT },
      { label: "wrong run", body: { ...base, runId: "run_other" }, secret: "run_other" },
      { label: "wrong schema", body: { ...base, schemaVersion: "research-assessment-result/2" } },
      { label: "missing reason", body: { ...base, reason: undefined } },
      { label: "extra approval", body: { ...base, approval: "SECRET-APPROVAL" }, secret: "SECRET-APPROVAL" },
      { label: "extra artifact", body: { ...base, artifact: "SECRET-ARTIFACT" }, secret: "SECRET-ARTIFACT" },
      { label: "unknown approve decision", body: { ...base, decision: "approve" } },
      { label: "unknown publish decision", body: { ...base, decision: "publish" } },
      { label: "non-string decision", body: { ...base, decision: 1 } },
      { label: "empty reason", body: { ...base, reason: "" } },
      { label: "prose reason", body: { ...base, reason: "Insufficient Provenance" } },
      { label: "hyphenated reason", body: { ...base, reason: "secret-detail" }, secret: "secret-detail" },
      { label: "control reason", body: { ...base, reason: "insufficient\nprovenance" } },
      { label: "long reason", body: { ...base, reason: "a".repeat(121) } },
      { label: "non-string reason", body: { ...base, reason: 42 } },
      { label: "array body", body: [] },
      { label: "null body", body: null },
      { label: "string body", body: "SECRET-STRING", secret: "SECRET-STRING" },
    ];
    for (const variant of badBodies) {
      const { fetchImpl, requests } = serveEditorialReply({ body: variant.body });
      const result = await assessmentClient(fetchImpl).assess(request);
      expectBadResponse(result, variant.secret);
      expect(requests, variant.label).toHaveLength(1);
    }

    const redirected = serveEditorialReply({
      status: 200,
      body: base,
      redirected: true,
    });
    expectBadResponse(await assessmentClient(redirected.fetchImpl).assess(request));
    expect(redirected.requests).toHaveLength(1);
  });

  it("rejects mismatched nested provider identities before any POST", async () => {
    const findingsFixture = loadFixture("findings");
    const missingFixture = loadFixture("missing_companion");
    const findings = requestFor(findingsFixture);
    const missing = requestFor(missingFixture);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new Error("fetch must not be called for mismatched provider identity");
    }) as typeof fetch;

    const clone = (request: ResearchAssessmentRequest) => structuredClone(request);
    const mutateLegacy = (
      request: ResearchAssessmentRequest,
      mutate: (legacy: Record<string, unknown>) => void,
    ): ResearchAssessmentRequest => {
      const next = clone(request);
      mutate(next.handoff.legacyResponse.body as Record<string, unknown>);
      return next;
    };
    const mutateCompanionIdentity = (
      request: ResearchAssessmentRequest,
      mutate: (body: { assignment: { identity: Record<string, unknown> } }) => void,
    ): ResearchAssessmentRequest => {
      const next = clone(request);
      mutate(
        next.handoff.companionResponse.body as {
          assignment: { identity: Record<string, unknown> };
        },
      );
      return next;
    };

    const cases: Array<{ label: string; request: ResearchAssessmentRequest }> = [
      {
        label: "request tenant differs from handoff",
        request: { ...clone(findings), tenantId: OTHER_TENANT },
      },
      {
        label: "request run differs from handoff",
        request: { ...clone(findings), runId: "run_other" },
      },
      {
        label: "legacy tenant mismatch",
        request: mutateLegacy(findings, (legacy) => {
          legacy.tenantId = OTHER_TENANT;
        }),
      },
      {
        label: "legacy run mismatch",
        request: mutateLegacy(findings, (legacy) => {
          legacy.runId = "run_other";
        }),
      },
      {
        label: "companion nested tenant mismatch",
        request: mutateCompanionIdentity(findings, (body) => {
          body.assignment.identity.tenantId = OTHER_TENANT;
        }),
      },
      {
        label: "companion nested run mismatch",
        request: mutateCompanionIdentity(findings, (body) => {
          body.assignment.identity.runId = "run_other";
        }),
      },
      {
        label: "missing companion legacy tenant mismatch",
        request: mutateLegacy(missing, (legacy) => {
          legacy.tenantId = OTHER_TENANT;
        }),
      },
      {
        label: "missing companion legacy run mismatch",
        request: mutateLegacy(missing, (legacy) => {
          legacy.runId = "run_other";
        }),
      },
    ];
    for (const variant of cases) {
      const result = await assessmentClient(fetchImpl).assess(variant.request);
      expect(result, variant.label).toEqual({
        state: "unavailable",
        code: "editorial_invalid_input",
        detail: "The Editorial research assessment input is invalid.",
      });
    }
    expect(calls).toBe(0);
  });

  it("enforces decision/reason consistency with the validated handoff outcome", async () => {
    const findings = requestFor(loadFixture("findings"));
    const noChange = requestFor(loadFixture("no_material_change"));
    const needs = requestFor(loadFixture("needs_research"));
    const missing = requestFor(loadFixture("missing_companion"));
    const needsFixture = loadFixture("needs_research");
    const stopped: ResearchAssessmentRequest = {
      ...requestFor(needsFixture),
      handoff: stoppedHandoffFor(needsFixture),
    };
    const responseFor = (
      request: ResearchAssessmentRequest,
      decision: string,
      reason: string,
    ): Record<string, unknown> => ({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      tenantId: request.tenantId,
      runId: request.runId,
      decision,
      reason,
    });
    type Case = {
      label: string;
      request: ResearchAssessmentRequest;
      decision: string;
      reason: string;
      allowed: boolean;
    };
    const cases: Case[] = [
      { label: "findings hold", request: findings, decision: "hold", reason: "context_expired", allowed: true },
      { label: "findings digest hold", request: findings, decision: "hold", reason: "envelope_digest_mismatch", allowed: true },
      { label: "findings skip coverage", request: findings, decision: "skip", reason: "skip_coverage_current", allowed: true },
      { label: "findings new", request: findings, decision: "new", reason: "new_topic_uncovered", allowed: true },
      { label: "findings update missing", request: findings, decision: "update_existing", reason: "update_existing_missing_facts", allowed: true },
      { label: "findings update differs", request: findings, decision: "update_existing", reason: "update_existing_fact_differs", allowed: true },
      { label: "no change hold", request: noChange, decision: "hold", reason: "context_expired", allowed: true },
      { label: "no change change-led hold", request: noChange, decision: "hold", reason: "no_material_change_not_change_led", allowed: true },
      { label: "no change skip", request: noChange, decision: "skip", reason: "no_material_change", allowed: true },
      { label: "needs hold", request: needs, decision: "hold", reason: "needs_research", allowed: true },
      { label: "stopped hold", request: stopped, decision: "hold", reason: "needs_research", allowed: true },
      { label: "missing hold", request: missing, decision: "hold", reason: "companion_missing", allowed: true },
      { label: "findings skip no_material_change", request: findings, decision: "skip", reason: "no_material_change", allowed: false },
      { label: "findings skip unknown", request: findings, decision: "skip", reason: "unknown_actionable_reason", allowed: false },
      { label: "findings new wrong reason", request: findings, decision: "new", reason: "skip_coverage_current", allowed: false },
      { label: "findings new unknown", request: findings, decision: "new", reason: "unknown_actionable_reason", allowed: false },
      { label: "findings update wrong reason", request: findings, decision: "update_existing", reason: "new_topic_uncovered", allowed: false },
      { label: "findings update unknown", request: findings, decision: "update_existing", reason: "unknown_actionable_reason", allowed: false },
      { label: "findings needs_reporting hold reason", request: findings, decision: "needs_reporting", reason: "missing_envelope_digest", allowed: false },
      { label: "findings needs_reporting no-change reason", request: findings, decision: "needs_reporting", reason: "no_material_change", allowed: false },
      { label: "findings needs_reporting unknown", request: findings, decision: "needs_reporting", reason: "unknown_actionable_reason", allowed: false },
      { label: "no change skip coverage", request: noChange, decision: "skip", reason: "skip_coverage_current", allowed: false },
      { label: "no change skip unknown", request: noChange, decision: "skip", reason: "unknown_actionable_reason", allowed: false },
      { label: "no change new", request: noChange, decision: "new", reason: "new_topic_uncovered", allowed: false },
      { label: "no change update", request: noChange, decision: "update_existing", reason: "update_existing_fact_differs", allowed: false },
      { label: "no change needs_reporting", request: noChange, decision: "needs_reporting", reason: "insufficient_independent_provenance", allowed: false },
      { label: "needs skip", request: needs, decision: "skip", reason: "no_material_change", allowed: false },
      { label: "needs skip coverage", request: needs, decision: "skip", reason: "skip_coverage_current", allowed: false },
      { label: "needs new", request: needs, decision: "new", reason: "new_topic_uncovered", allowed: false },
      { label: "needs update", request: needs, decision: "update_existing", reason: "update_existing_missing_facts", allowed: false },
      { label: "needs needs_reporting", request: needs, decision: "needs_reporting", reason: "insufficient_independent_provenance", allowed: false },
      { label: "stopped skip", request: stopped, decision: "skip", reason: "no_material_change", allowed: false },
      { label: "stopped new", request: stopped, decision: "new", reason: "new_topic_uncovered", allowed: false },
      { label: "stopped needs_reporting", request: stopped, decision: "needs_reporting", reason: "insufficient_independent_provenance", allowed: false },
      { label: "missing skip", request: missing, decision: "skip", reason: "no_material_change", allowed: false },
      { label: "missing skip coverage", request: missing, decision: "skip", reason: "skip_coverage_current", allowed: false },
      { label: "missing new", request: missing, decision: "new", reason: "new_topic_uncovered", allowed: false },
      { label: "missing update", request: missing, decision: "update_existing", reason: "update_existing_missing_facts", allowed: false },
      { label: "missing needs_reporting", request: missing, decision: "needs_reporting", reason: "insufficient_independent_provenance", allowed: false },
    ];
    for (const reason of KNOWN_COMMISSION_NEEDS_REPORTING_REASONS) {
      cases.push({
        label: `findings needs_reporting/${reason}`,
        request: findings,
        decision: "needs_reporting",
        reason,
        allowed: true,
      });
    }
    for (const variant of cases) {
      const { fetchImpl, requests } = serveEditorialReply({
        body: responseFor(variant.request, variant.decision, variant.reason),
      });
      const result = await assessmentClient(fetchImpl).assess(variant.request);
      if (variant.allowed) {
        expect(result, variant.label).toEqual({
          state: "assessed",
          assessment: {
            schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
            tenantId: variant.request.tenantId,
            runId: variant.request.runId,
            decision: variant.decision,
            reason: variant.reason,
          },
        });
      } else {
        expect(result, variant.label).toEqual({
          state: "unavailable",
          code: "editorial_bad_response",
          detail: "Editorial answered with an invalid research assessment response.",
        });
      }
      expect(requests, variant.label).toHaveLength(1);
    }
  });

  it("bounds the assessment response stream at 16 KiB and cancels overflow", async () => {
    const fixture = loadFixture("findings");
    const request = requestFor(fixture);
    const body = acceptedBody(
      fixture,
      "needs_reporting",
      "insufficient_independent_provenance",
    );
    expect(MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES).toBe(16 * 1024);
    const small = await assessmentClient(serveEditorialReply({ body }).fetchImpl).assess(request);
    isAssessment(small);

    const raw = JSON.stringify(body);
    const boundary =
      raw +
      " ".repeat(MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES - new TextEncoder().encode(raw).byteLength);
    expect(new TextEncoder().encode(boundary).byteLength).toBe(
      MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES,
    );
    const exact = await assessmentClient(serveEditorialReply({ text: boundary }).fetchImpl).assess(
      request,
    );
    isAssessment(exact);

    let canceled = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(raw));
        controller.enqueue(encoder.encode(" ".repeat(MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES)));
      },
      cancel() {
        canceled = true;
      },
    });
    let calls = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      expect(init?.method).toBe("POST");
      expect(new URL(rawUrl).pathname).toBe("/v1/research-assessments");
      expect(headers.get("authorization")).toBe(`Bearer ${EDITORIAL_WRITE_TOKEN}`);
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const result = await assessmentClient(fetchImpl).assess(request);
    expect(result).toEqual({
      state: "unavailable",
      code: "editorial_response_too_large",
      detail: "Editorial answered with an oversized research assessment response.",
    });
    expect(canceled).toBe(true);
    expect(calls).toBe(1);
    expect(JSON.stringify(result)).not.toContain("insufficient_independent_provenance");
  });

  it("maps HTTP errors and transport failures to fixed redacted errors with one attempt", async () => {
    const fixture = loadFixture("findings");
    const request = requestFor(fixture);
    const cases: Array<{
      status?: number;
      body?: unknown;
      text?: string;
      error?: unknown;
      code: string;
      detail: string;
    }> = [
      {
        status: 401,
        body: { detail: "SECRET-AUTH", token: "SECRET-TOKEN" },
        code: "editorial_auth",
        detail: "Editorial refused the research assessment.",
      },
      {
        status: 403,
        body: { error: "token is scoped to another tenant", secret: "SECRET-FORBIDDEN" },
        code: "editorial_auth",
        detail: "Editorial refused the research assessment.",
      },
      {
        status: 404,
        body: { error: "assessment context not found", secret: "SECRET-NOTFOUND" },
        code: "editorial_not_found",
        detail: "Editorial has no trusted assessment context for this research run.",
      },
      {
        status: 422,
        body: { error: "invalid_request", refs: ["handoff.SECRET-REF"] },
        code: "editorial_bad_request",
        detail: "Editorial rejected the research assessment request.",
      },
      {
        status: 500,
        body: { error: "SECRET-500" },
        code: "editorial_failed",
        detail: "Editorial returned 500 assessing research.",
      },
      {
        status: 503,
        body: { error: "SECRET-503" },
        code: "editorial_unavailable",
        detail: "Editorial's research assessment is unavailable.",
      },
      {
        status: 302,
        body: { error: "SECRET-REDIRECT" },
        code: "editorial_bad_response",
        detail: "Editorial answered with an invalid research assessment response.",
      },
      {
        status: 201,
        body: acceptedBody(fixture, "needs_reporting", "insufficient_independent_provenance"),
        code: "editorial_bad_response",
        detail: "Editorial answered with an invalid research assessment response.",
      },
      {
        status: 200,
        text: "SECRET-NOT-JSON",
        code: "editorial_bad_response",
        detail: "Editorial answered with an invalid research assessment response.",
      },
      {
        error: Object.assign(new Error("SECRET-TIMEOUT"), { name: "TimeoutError" }),
        code: "editorial_timeout",
        detail: "Editorial did not answer the research assessment in time.",
      },
      {
        error: Object.assign(new Error("SECRET-ABORT"), { name: "AbortError" }),
        code: "editorial_timeout",
        detail: "Editorial did not answer the research assessment in time.",
      },
      {
        error: new Error("SECRET-ECONNREFUSED"),
        code: "editorial_unreachable",
        detail: "Editorial could not be reached for research assessment.",
      },
    ];
    for (const variant of cases) {
      const { fetchImpl, requests } = serveEditorialReply(variant);
      const result = await assessmentClient(fetchImpl).assess(request);
      expect(result).toEqual({
        state: "unavailable",
        code: variant.code,
        detail: variant.detail,
      });
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain("SECRET");
      expect(serialized).not.toContain("token is scoped");
      expect(serialized).not.toContain("assessment context not found");
      expect(serialized).not.toContain("invalid_request");
      expect(requests).toHaveLength(1);
      expect(requests[0]!.redirect).toBe("error");
    }
  });
});

// -- cross-repo proof through Editorial's real FastAPI application -------------------------

function requireEditorialCheckout(): string {
  const configured = process.env.EDITORIAL_CHECKOUT?.trim();
  if (!configured) {
    throw new Error("EDITORIAL_CHECKOUT is required for cross-repo Editorial contract tests");
  }
  if (!existsSync(configured) || !statSync(configured).isDirectory()) {
    throw new Error(`EDITORIAL_CHECKOUT is not a directory: ${configured}`);
  }
  const api = join(configured, "src", "editorial", "research_assessment_api.py");
  if (!existsSync(api)) {
    throw new Error(
      `EDITORIAL_CHECKOUT does not point to an Editorial checkout containing src/editorial/research_assessment_api.py: ${configured}`,
    );
  }
  return configured;
}

function trustedFor(fixture: Fixture, overrides: Partial<TrustedContext> = {}): TrustedContext {
  return {
    scenario: fixture.scenario,
    tenant: TENANT,
    site_id: SITE,
    run_id: fixture.runId,
    expected_companion_digest: TRUSTED_COMPANION_DIGESTS[fixture.scenario],
    profile_id: PROFILE_ID,
    profile_revision: PROFILE_REVISION,
    profile_hash: PROFILE_HASH,
    as_of: FRESH_AS_OF,
    context_expiry: CONTEXT_EXPIRY,
    change_led: true,
    assignment_id: ASSIGNMENT_ID,
    purpose: "article",
    topic_identity: TOPIC_IDENTITY,
    other_tenant: OTHER_TENANT,
    coverage: { snapshot_id: "cov_api_1", revision: "cov_rev_1", complete: true },
    ...overrides,
  };
}

function companionAssignment(fixture: Fixture): MarketIntelligenceExpectedAssignment {
  return structuredClone(
    (fixture.companion.body as { assignment: MarketIntelligenceExpectedAssignment }).assignment,
  );
}

function expectedFor(
  fixture: Fixture,
  template: Fixture = loadFixture("findings"),
): MarketIntelligenceExpectedAssignment {
  if (fixture.scenario !== "missing_companion") return companionAssignment(fixture);
  const expected = companionAssignment(template);
  const legacy = fixture.legacy.body as {
    tenantId: string;
    siteId: string | null;
    runId: string;
    question: string;
    purpose: string;
  };
  expected.identity = { tenantId: legacy.tenantId, siteId: legacy.siteId, runId: legacy.runId };
  expected.question = legacy.question;
  expected.purpose = legacy.purpose as MarketIntelligenceExpectedAssignment["purpose"];
  return expected;
}

function serveProviderFixture(
  fixture: Fixture,
  timeline: string[],
): { fetchImpl: typeof fetch; requests: CapturedProviderRequest[] } {
  const requests: CapturedProviderRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    requests.push({ method, url, authorization: headers.get("authorization") });
    timeline.push(`provider:${method}:${url.pathname}${url.search}`);
    const isCompanion = url.searchParams.get("view") === "market-intelligence";
    const expectedPath = isCompanion ? fixture.requests.companion.path : fixture.requests.legacy.path;
    if (`${url.pathname}${url.search}` !== expectedPath) {
      return new Response(
        JSON.stringify({
          schemaVersion: "error/1",
          error: { code: "NOT_FOUND", message: "research run does not exist", retryable: false },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    const reply = isCompanion ? fixture.companion : fixture.legacy;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function providerClient(fetchImpl: typeof fetch): HttpMarketIntelligenceClient {
  return new HttpMarketIntelligenceClient({
    settings: async () => ({ baseUrl: PROVIDER_BASE_URL, token: PROVIDER_TOKEN }),
    fetch: fetchImpl,
    timeoutMs: 1000,
  });
}

function runResearchAssessmentBridge(
  checkout: string,
  request: { method: string; path: string; headers: Record<string, string>; body: string },
  trusted: TrustedContext,
): BridgeAssessmentResponse {
  const env = {
    PATH: process.env.PATH ?? "",
    PYTHONPATH: "src",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  } as unknown as NodeJS.ProcessEnv;
  const result = spawnSync("python3", [HARNESS], {
    cwd: checkout,
    env,
    input: JSON.stringify({ operation: "research_assessment", request, trusted }),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Editorial assessment bridge exited ${result.status}: ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout) as BridgeAssessmentResponse;
}

function editorialBridgeFetch(
  checkout: string,
  trusted: TrustedContext,
  requests: CapturedEditorialRequest[],
  bridgeResponses: BridgeAssessmentResponse[],
  timeline: string[],
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({
      method,
      url,
      authorization: headers.get("authorization"),
      accept: headers.get("accept"),
      contentType: headers.get("content-type"),
      redirect: init?.redirect,
      cache: init?.cache,
      body,
      hasSignal: init?.signal instanceof AbortSignal,
    });
    timeline.push(`editorial:${method}:${url.pathname}${url.search}`);
    const bridge = runResearchAssessmentBridge(
      checkout,
      {
        method,
        path: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(headers.entries()),
        body,
      },
      trusted,
    );
    bridgeResponses.push(bridge);
    return new Response(JSON.stringify(bridge.body ?? null), {
      status: bridge.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

async function runAssessmentFlow(
  fixture: Fixture,
  options: {
    trusted?: Partial<TrustedContext>;
    tenantId?: string;
    editorialToken?: string;
    handoff?: (handoff: MarketIntelligenceEditorialHandoff) => MarketIntelligenceEditorialHandoff;
  } = {},
): Promise<{
  read: Awaited<ReturnType<HttpMarketIntelligenceClient["readCompletedRunForEditorial"]>>;
  result: EditorialResearchAssessmentResult;
  providerRequests: CapturedProviderRequest[];
  editorialRequests: CapturedEditorialRequest[];
  bridgeResponses: BridgeAssessmentResponse[];
  timeline: string[];
  trusted: TrustedContext;
}> {
  const checkout = requireEditorialCheckout();
  const timeline: string[] = [];
  const { fetchImpl: providerFetch, requests: providerRequests } = serveProviderFixture(
    fixture,
    timeline,
  );
  const read = await providerClient(providerFetch).readCompletedRunForEditorial(expectedFor(fixture));
  if (!read.handoff) throw new Error("expected a validated Platform handoff for this scenario");
  const trusted = trustedFor(fixture, options.trusted);
  const editorialRequests: CapturedEditorialRequest[] = [];
  const bridgeResponses: BridgeAssessmentResponse[] = [];
  const fetchImpl = editorialBridgeFetch(
    checkout,
    trusted,
    editorialRequests,
    bridgeResponses,
    timeline,
  );
  const handoff = options.handoff ? options.handoff(read.handoff) : read.handoff;
  const result = await assessmentClient(fetchImpl, async () => ({
    baseUrl: EDITORIAL_BASE_URL,
    token: options.editorialToken ?? EDITORIAL_WRITE_TOKEN,
  })).assess({
    tenantId: options.tenantId ?? TENANT,
    runId: fixture.runId,
    handoff,
  });
  return {
    read,
    result,
    providerRequests,
    editorialRequests,
    bridgeResponses,
    timeline,
    trusted,
  };
}

function expectTwoGetsThenOnePost(
  flow: {
    timeline: string[];
    providerRequests: CapturedProviderRequest[];
    editorialRequests: CapturedEditorialRequest[];
  },
  fixture: Fixture,
  expectedToken = EDITORIAL_WRITE_TOKEN,
): void {
  expect(flow.providerRequests).toHaveLength(2);
  expect(flow.providerRequests.every((request) => request.method === "GET")).toBe(true);
  expect(
    flow.providerRequests.every(
      (request) => request.authorization === `Bearer ${PROVIDER_TOKEN}`,
    ),
  ).toBe(true);
  expect(
    flow.providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
  ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
  expect(flow.editorialRequests).toHaveLength(1);
  const request = flow.editorialRequests[0]!;
  expect(request.method).toBe("POST");
  expect(request.url.toString()).toBe(`${EDITORIAL_BASE_URL}/v1/research-assessments`);
  expect(request.authorization).toBe(`Bearer ${expectedToken}`);
  expect(request.accept).toBe("application/json");
  expect(request.contentType).toBe("application/json");
  expect(request.redirect).toBe("error");
  expect(request.cache).toBe("no-store");
  expect(request.hasSignal).toBe(true);
  expect(flow.timeline).toEqual([
    `provider:GET:${fixture.requests.legacy.path}`,
    `provider:GET:${fixture.requests.companion.path}`,
    "editorial:POST:/v1/research-assessments",
  ]);
}

function expectRequestContract(
  request: CapturedEditorialRequest,
  expected: { tenantId: string; runId: string },
): Record<string, unknown> {
  const parsed = JSON.parse(request.body ?? "null") as Record<string, unknown>;
  expect(Object.keys(parsed).sort()).toEqual(["handoff", "runId", "schemaVersion", "tenantId"]);
  expect(parsed.schemaVersion).toBe(RESEARCH_ASSESSMENT_REQUEST_SCHEMA);
  expect(parsed.tenantId).toBe(expected.tenantId);
  expect(parsed.runId).toBe(expected.runId);
  return parsed;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

describeCrossRepo(
  "Platform Editorial research assessment client (cross-repo FastAPI TestClient bridge)",
  () => {
    it("proves findings needs_reporting with two provider GETs, one authenticated POST and a minimal env", async () => {
      const fixture = loadFixture("findings");
      const sentinel = "PLATFORM_RESEARCH_ASSESSMENT_HARNESS_SENTINEL_SECRET";
      const previous = process.env[sentinel];
      process.env[sentinel] = "must-not-reach-python";
      let flow: Awaited<ReturnType<typeof runAssessmentFlow>>;
      try {
        flow = await runAssessmentFlow(fixture);
      } finally {
        if (previous === undefined) delete process.env[sentinel];
        else process.env[sentinel] = previous;
      }
      expect(flow.read.state).toBe("validated");
      if (flow.read.state !== "validated") return;
      expect(flow.read.result.state).toBe("findings");
      expect(flow.read.handoff.envelopeDigest).toBe(TRUSTED_COMPANION_DIGESTS.findings);
      expect(flow.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "needs_reporting",
          reason: "insufficient_independent_provenance",
        },
      });
      expectTwoGetsThenOnePost(flow, fixture);
      const body = expectRequestContract(flow.editorialRequests[0]!, {
        tenantId: TENANT,
        runId: fixture.runId,
      });
      expect(body.handoff).toEqual(flow.read.handoff);
      const bridge = flow.bridgeResponses[0]!;
      expect(bridge.status).toBe(200);
      expect(bridge.resolver_calls).toEqual([[TENANT, fixture.runId]]);
      expect(bridge.environment_keys).not.toContain(sentinel);
      expect(bridge.environment_keys).not.toContain("OPENAI_API_KEY");
      expect(bridge.environment_keys).not.toContain("EDITORIAL_TOKENS");
      expect(bridge.environment_keys).toContain("PYTHONPATH");
      expect(bridge.environment_keys).toContain("PYTHONDONTWRITEBYTECODE");
      expect(
        bridge.environment_keys.every((key) =>
          ["LC_CTYPE", "PATH", "PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PYTHONUTF8"].includes(
            key,
          ),
        ),
      ).toBe(true);
      const serialized = JSON.stringify(flow.result);
      expect(serialized).not.toContain(PROVIDER_TOKEN);
      expect(serialized).not.toContain(EDITORIAL_WRITE_TOKEN);
      for (const forbidden of ["approval", "approved", "publish", "artifact"]) {
        expect(serialized.toLowerCase()).not.toContain(forbidden);
      }
    }, 300_000);

    it("returns skip for fresh no_material_change and hold context_expired for expired context", async () => {
      const fixture = loadFixture("no_material_change");
      const fresh = await runAssessmentFlow(fixture);
      expect(fresh.read.state).toBe("validated");
      if (fresh.read.state !== "validated") return;
      expect(fresh.read.result.state).toBe("no_material_change");
      expect(fresh.read.handoff.envelopeDigest).toBe(
        TRUSTED_COMPANION_DIGESTS.no_material_change,
      );
      expect(fresh.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "skip",
          reason: "no_material_change",
        },
      });
      expectTwoGetsThenOnePost(fresh, fixture);
      expect(fresh.bridgeResponses[0]!.status).toBe(200);
      expect(fresh.bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, fixture.runId]]);

      const expired = await runAssessmentFlow(fixture, {
        trusted: { as_of: EXPIRED_AS_OF },
      });
      expect(expired.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "hold",
          reason: "context_expired",
        },
      });
      expectTwoGetsThenOnePost(expired, fixture);
      expect(expired.bridgeResponses[0]!.status).toBe(200);
    }, 300_000);

    it("returns explicit holds for missing companion and needs_research", async () => {
      const missingFixture = loadFixture("missing_companion");
      const missing = await runAssessmentFlow(missingFixture);
      expect(missing.read.state).toBe("missing_companion");
      if (missing.read.state !== "missing_companion") return;
      expect(missing.read.handoff.envelopeDigest).toBeNull();
      expect(missing.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: missingFixture.runId,
          decision: "hold",
          reason: "companion_missing",
        },
      });
      expectTwoGetsThenOnePost(missing, missingFixture);
      expect(missing.bridgeResponses[0]!.status).toBe(200);
      expect(missing.bridgeResponses[0]!.resolver_calls).toEqual([
        [TENANT, missingFixture.runId],
      ]);

      const needsFixture = loadFixture("needs_research");
      const needs = await runAssessmentFlow(needsFixture);
      expect(needs.read.state).toBe("validated");
      if (needs.read.state !== "validated") return;
      expect(needs.read.result.state).toBe("needs_research");
      expect(needs.read.handoff.envelopeDigest).toBe(
        TRUSTED_COMPANION_DIGESTS.needs_research,
      );
      expect(needs.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: needsFixture.runId,
          decision: "hold",
          reason: "needs_research",
        },
      });
      expectTwoGetsThenOnePost(needs, needsFixture);
      expect(needs.bridgeResponses[0]!.status).toBe(200);
    }, 300_000);

    it("reuses one validated two-GET read across four authenticated POSTs varying only trusted coverage", async () => {
      const checkout = requireEditorialCheckout();
      const fixture = loadFixture("findings_independent_provenance");
      const timeline: string[] = [];
      const { fetchImpl: providerFetch, requests: providerRequests } = serveProviderFixture(
        fixture,
        timeline,
      );
      const read = await providerClient(providerFetch).readCompletedRunForEditorial(
        expectedFor(fixture),
      );
      expect(providerRequests).toHaveLength(2);
      expect(read.state).toBe("validated");
      if (read.state !== "validated") return;
      expect(read.result.state).toBe("findings");
      expect(read.result.envelopeDigest).toBe(INDEPENDENT_COMPANION_DIGEST);
      expect(read.handoff.envelopeDigest).toBe(INDEPENDENT_COMPANION_DIGEST);
      expect(read.result.legacyDigest).toBe(INDEPENDENT_LEGACY_DIGEST);
      expect(read.result.findings).toHaveLength(1);
      expect(read.result.findings[0]).toMatchObject({
        findingId: INDEPENDENT_FACT_KEY,
        statement: INDEPENDENT_FACT_VALUE,
      });
      expect(read.result.findings[0]!.statement).not.toContain("waiting-pontoon");
      expect(
        read.result.uncertainty.unresolvedQuestions.some((question) =>
          question.includes(INDEPENDENT_UNRESOLVED_EDGE),
        ),
      ).toBe(true);
      expect(read.result.sources).toHaveLength(2);
      expect(new Set(read.result.sources.map((source) => source.publisher)).size).toBe(2);

      const variants = [
        {
          kind: "empty",
          coverage: independentCoverage("empty"),
          decision: "new",
          reason: "new_topic_uncovered",
        },
        {
          kind: "stale",
          coverage: independentCoverage("stale"),
          decision: "update_existing",
          reason: "update_existing_fact_differs",
        },
        {
          kind: "current",
          coverage: independentCoverage("current"),
          decision: "skip",
          reason: "skip_coverage_current",
        },
        {
          kind: "prior_legacy",
          coverage: independentCoverage("prior_legacy"),
          decision: "skip",
          reason: "skip_coverage_current",
        },
      ] as const;
      const trustedConfigs = variants.map((variant) =>
        trustedFor(fixture, {
          topic_identity: INDEPENDENT_TOPIC_IDENTITY,
          coverage: variant.coverage,
        }),
      );
      const withoutCoverage = (trusted: TrustedContext) => ({ ...trusted, coverage: null });
      expect(withoutCoverage(trustedConfigs[1]!)).toEqual(withoutCoverage(trustedConfigs[0]!));
      expect(withoutCoverage(trustedConfigs[2]!)).toEqual(withoutCoverage(trustedConfigs[0]!));
      expect(withoutCoverage(trustedConfigs[3]!)).toEqual(withoutCoverage(trustedConfigs[0]!));
      expect(PRIOR_LEGACY_FACT_KEY).not.toBe(INDEPENDENT_FACT_KEY);
      expect(PRIOR_LEGACY_FACT_KEY).toMatch(/^mkt_find:[0-9a-f]{24}$/);
      expect(independentCoverage("prior_legacy").items?.[0]?.facts).toEqual([
        { key: PRIOR_LEGACY_FACT_KEY, value: INDEPENDENT_FACT_VALUE },
      ]);

      const requestBodies: Array<Record<string, unknown>> = [];
      const rawRequestBodies: string[] = [];
      for (const [index, variant] of variants.entries()) {
        const trusted = trustedConfigs[index]!;
        expect(trusted.expected_companion_digest).toBe(INDEPENDENT_COMPANION_DIGEST);
        const editorialRequests: CapturedEditorialRequest[] = [];
        const bridgeResponses: BridgeAssessmentResponse[] = [];
        const fetchImpl = editorialBridgeFetch(
          checkout,
          trusted,
          editorialRequests,
          bridgeResponses,
          timeline,
        );
        const result = await assessmentClient(fetchImpl).assess({
          tenantId: TENANT,
          runId: fixture.runId,
          handoff: read.handoff,
        });
        expect(result, variant.kind).toEqual({
          state: "assessed",
          assessment: {
            schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
            tenantId: TENANT,
            runId: fixture.runId,
            decision: variant.decision,
            reason: variant.reason,
          },
        });
        expect(editorialRequests, variant.kind).toHaveLength(1);
        const request = editorialRequests[0]!;
        expect(request.method).toBe("POST");
        expect(request.authorization).toBe(`Bearer ${EDITORIAL_WRITE_TOKEN}`);
        expect(request.redirect).toBe("error");
        const body = expectRequestContract(request, {
          tenantId: TENANT,
          runId: fixture.runId,
        });
        expect(body).not.toHaveProperty("coverage");
        expect(body.handoff).toEqual(read.handoff);
        const requestFindingStatements = (
          body.handoff as {
            companionResponse: {
              body: { report: { findings: Array<{ statement: string }> } };
            };
          }
        ).companionResponse.body.report.findings.map((finding) => finding.statement);
        expect(requestFindingStatements).toEqual([INDEPENDENT_FACT_VALUE]);
        expect(requestFindingStatements.join(" ")).not.toContain("waiting-pontoon");
        requestBodies.push(body);
        rawRequestBodies.push(request.body ?? "");
        const bridge = bridgeResponses[0]!;
        expect(bridge.status, variant.kind).toBe(200);
        expect(bridge.resolver_calls).toEqual([[TENANT, fixture.runId]]);
      }

      // The single provider read is reused; no assessment caused an extra research GET.
      expect(providerRequests).toHaveLength(2);
      expect(providerRequests.every((request) => request.method === "GET")).toBe(true);
      expect(
        providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
      ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
      ]);
      expect(requestBodies[1]).toEqual(requestBodies[0]);
      expect(requestBodies[2]).toEqual(requestBodies[0]);
      expect(requestBodies[3]).toEqual(requestBodies[0]);
      expect(rawRequestBodies[1]).toBe(rawRequestBodies[0]);
      expect(rawRequestBodies[2]).toBe(rawRequestBodies[0]);
      expect(rawRequestBodies[3]).toBe(rawRequestBodies[0]);
      for (const kind of ["empty", "stale", "current", "prior_legacy"] as const) {
        expect(JSON.stringify(independentCoverage(kind))).not.toContain("waiting-pontoon");
      }
    }, 300_000);

    it("rejects a scoped wrong-tenant credential before resolver or assessment with a redacted error", async () => {
      const fixture = loadFixture("findings");
      const flow = await runAssessmentFlow(fixture, { editorialToken: "other-token" });
      expect(flow.result).toEqual({
        state: "unavailable",
        code: "editorial_auth",
        detail: "Editorial refused the research assessment.",
      });
      const serialized = JSON.stringify(flow.result);
      expect(serialized).not.toContain("tenant");
      expect(serialized).not.toContain("token");
      expect(serialized).not.toContain("other-token");
      expectTwoGetsThenOnePost(flow, fixture, "other-token");
      const body = expectRequestContract(flow.editorialRequests[0]!, {
        tenantId: TENANT,
        runId: fixture.runId,
      });
      expect(body.handoff).toEqual(flow.read.handoff);
      const bridge = flow.bridgeResponses[0]!;
      expect(bridge.status).toBe(403);
      expect(bridge.resolver_calls).toEqual([]);
      expect(JSON.stringify(bridge.body)).toContain("token is scoped to another tenant");
    }, 300_000);

    it("resolves expected digest from independent pins and holds a recomputed-digest tamper", async () => {
      const fixture = loadFixture("findings");
      const trustedPin = TRUSTED_COMPANION_DIGESTS.findings!;
      const flow = await runAssessmentFlow(fixture, {
        handoff: (handoff) => {
          const tampered = structuredClone(handoff);
          const companion = tampered.companionResponse.body as {
            report: { businessImplications: string[] };
          };
          companion.report.businessImplications = ["Tampered implication SECRET-TAMPER"];
          const recomputed = `sha256:${createHash("sha256")
            .update(canonicalJson(tampered.companionResponse.body), "utf8")
            .digest("hex")}`;
          expect(recomputed).not.toBe(trustedPin);
          tampered.envelopeDigest = recomputed;
          return tampered;
        },
      });
      expect(flow.trusted.expected_companion_digest).toBe(trustedPin);
      expect(flow.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "hold",
          reason: "envelope_digest_mismatch",
        },
      });
      expect(JSON.stringify(flow.result)).not.toContain("SECRET-TAMPER");
      expectTwoGetsThenOnePost(flow, fixture);
      const body = expectRequestContract(flow.editorialRequests[0]!, {
        tenantId: TENANT,
        runId: fixture.runId,
      });
      expect((body.handoff as { envelopeDigest: string }).envelopeDigest).not.toBe(trustedPin);
      const bridge = flow.bridgeResponses[0]!;
      expect(bridge.status).toBe(200);
      expect(bridge.resolver_calls).toEqual([[TENANT, fixture.runId]]);
    }, 300_000);
  },
);
