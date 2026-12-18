import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  HttpMarketIntelligenceClient,
  type MarketIntelligenceExpectedAssignment,
} from "@/lib/market-intelligence";
import type { MarketIntelligenceEditorialHandoff } from "@/lib/market-intelligence-editorial-handoff";

/**
 * Offline Platform -> Editorial contract proof for the opt-in in-memory handoff.
 *
 * Platform's actual HttpMarketIntelligenceClient reads the two provider captures through an
 * in-process fetch double (exactly two GETs, no POST/start/retry), validates them, and emits the
 * original response pair plus Platform-computed companion digest. Standalone Platform handoff
 * tests always run. Cross-repo tests run only when the test-only EDITORIAL_CHECKOUT environment
 * variable points at a separate Editorial checkout; an unset variable skips only those tests,
 * while an invalid configured path fails them. The Editorial subprocess receives a minimal
 * environment with no inherited secrets and imports Editorial's real
 * `build_research_commissioning_input` over stdio; nothing is copied and no runtime dependency is
 * added.
 */

type FixtureScenario = "findings" | "no_material_change" | "needs_research" | "missing_companion";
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
type Expectations = {
  tenant: string;
  site_id: string;
  run_id: string;
  profile_revision: number;
  profile_hash: string;
  assignment_id: string;
  purpose: string;
  topic_identity: string;
  profile_id: string;
  as_of: string;
  context_expiry: string;
  change_led?: boolean;
  coverage?: { snapshot_id: string; revision: string; complete: boolean };
};
type HarnessFact = {
  finding_id: string;
  legacy_finding_id: string;
  statement: string;
  what_changed: string;
  source_refs: string[];
  source_ids: string[];
  observed_at: string;
  confidence: string;
  citations: Array<{
    ref: string;
    passage_id: string;
    source_id: string;
    url: string;
    content_hash: string;
    excerpt_digest: string;
    quote_start: number;
    quote_end: number;
    selection_kind: string;
  }>;
};
type HarnessResult = {
  status: string;
  reason: string;
  held: boolean;
  consideration: boolean;
  skipped: boolean;
  missing_refs: string[];
  disposition: string;
  terminal: boolean;
  retryable: boolean;
  provenance: Record<string, unknown> | null;
  material: Record<string, unknown> | null;
  facts: HarnessFact[];
  implications: string[];
  uncertainty: string[];
  unresolved_questions: string[];
  counterevidence: string[];
  inputs: Record<string, unknown> | null;
  commission_validation: { reason: string; refs: string[] } | null;
  commission_decision: {
    disposition: string;
    reason: string;
    missing_refs: string[];
    target_id: string;
    target_revision: string;
  } | null;
  packet_hold: { reason: string; missing_refs: string[] } | null;
  environment_keys: string[];
};
type Captured = { method: string; url: URL; authorization: string | null };

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const HARNESS = fileURLToPath(
  new URL("./helpers/editorial_research_commissioning_harness.py", import.meta.url),
);
const PROVIDER_BASE_URL = "http://provider.test";
const PROVIDER_TOKEN = "provider-secret-token";
const EDITORIAL_CHECKOUT = process.env.EDITORIAL_CHECKOUT?.trim() ?? "";
const describeCrossRepo = EDITORIAL_CHECKOUT ? describe : describe.skip;

// Trusted synthetic context supplied independently of the provider response by the caller.
const TENANT = "t_api_fixture";
const SITE = "s_api_fixture";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const PROFILE_ID = "p_northport_desk";
const ASSIGNMENT_ID = "post_api_fixture";
const TOPIC_IDENTITY = "northport:market-stall-fees:2027";
const AS_OF = "2027-04-05T10:00:00Z";
const CONTEXT_EXPIRY = "2027-04-06T10:00:00Z";
const EXPIRED_CONTEXT_EXPIRY = "2027-04-05T09:30:00Z";
const SAFE_MISSING_COMPANION_MESSAGE = "market intelligence companion is not available";
const EDITORIAL_COMPARISON_KEY_VERSION = "editorial-fact/1";
const EDITORIAL_COMPARISON_KEY_PREFIX = "editorial_fact:v1:";
const ORIGINAL_PROVIDER_FINDING_ID = "mkt_find:1675a65bbf8056da5e50ec63";
const LEGACY_FINDING_ID = "find:468c30155cc0221d";
const FINDINGS_STATEMENT =
  "Northport's 2027 market-stall licence fee order sets the independent-trader daily fee at £11 from 1 February 2027 for town-centre pitches and requires annual registration.";

function editorialCanonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(editorialCanonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${editorialCanonicalJson(record[key])}`)
    .join(",")}}`;
}

function editorialComparisonKey(input: {
  tenant: string;
  siteId: string;
  topicIdentity: string;
  statement: string;
}): string {
  const body = editorialCanonicalJson({
    version: EDITORIAL_COMPARISON_KEY_VERSION,
    tenant: input.tenant,
    siteId: input.siteId,
    topicIdentity: input.topicIdentity,
    statement: input.statement,
  });
  return `${EDITORIAL_COMPARISON_KEY_PREFIX}${createHash("sha256")
    .update(body, "utf8")
    .digest("hex")}`;
}

function loadFixture(scenario: FixtureScenario): Fixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, `${scenario}.json`), "utf8")) as Fixture;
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

function serveFixture(fixture: Fixture): { fetchImpl: typeof fetch; requests: Captured[] } {
  const requests: Captured[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    requests.push({
      method: init?.method ?? "GET",
      url,
      authorization: headers.get("authorization"),
    });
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

function clientFor(fetchImpl: typeof fetch): HttpMarketIntelligenceClient {
  return new HttpMarketIntelligenceClient({
    settings: async () => ({ baseUrl: PROVIDER_BASE_URL, token: PROVIDER_TOKEN }),
    fetch: fetchImpl,
    timeoutMs: 1000,
  });
}

function expectationsFor(fixture: Fixture, overrides: Partial<Expectations> = {}): Expectations {
  return {
    tenant: TENANT,
    site_id: SITE,
    run_id: fixture.runId,
    profile_revision: PROFILE_REVISION,
    profile_hash: PROFILE_HASH,
    assignment_id: ASSIGNMENT_ID,
    purpose: "article",
    topic_identity: TOPIC_IDENTITY,
    profile_id: PROFILE_ID,
    as_of: AS_OF,
    context_expiry: CONTEXT_EXPIRY,
    change_led: true,
    coverage: { snapshot_id: "cov_api_1", revision: "cov_rev_1", complete: true },
    ...overrides,
  };
}

function requireEditorialCheckout(): string {
  const configured = process.env.EDITORIAL_CHECKOUT?.trim();
  if (!configured) {
    throw new Error("EDITORIAL_CHECKOUT is required for cross-repo Editorial contract tests");
  }
  if (!existsSync(configured) || !statSync(configured).isDirectory()) {
    throw new Error(`EDITORIAL_CHECKOUT is not a directory: ${configured}`);
  }
  const adapter = join(configured, "src", "editorial", "providers", "research_commissioning.py");
  if (!existsSync(adapter)) {
    throw new Error(
      `EDITORIAL_CHECKOUT does not point to an Editorial checkout containing src/editorial/providers/research_commissioning.py: ${configured}`,
    );
  }
  return configured;
}

function runEditorialHarness(
  handoff: MarketIntelligenceEditorialHandoff,
  expectations: Expectations,
): HarnessResult {
  const checkout = requireEditorialCheckout();
  const env = {
    PATH: process.env.PATH ?? "",
    PYTHONPATH: "src",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  } as unknown as NodeJS.ProcessEnv;
  const result = spawnSync("python3", [HARNESS], {
    cwd: checkout,
    env,
    input: JSON.stringify({ handoff, expectations }),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Editorial harness exited ${result.status}: ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout) as HarnessResult;
}

async function editorialRead(
  fixture: Fixture,
  template: Fixture = loadFixture("findings"),
): Promise<{
  read: Awaited<ReturnType<HttpMarketIntelligenceClient["readCompletedRunForEditorial"]>>;
  requests: Captured[];
}> {
  const { fetchImpl, requests } = serveFixture(fixture);
  const read = await clientFor(fetchImpl).readCompletedRunForEditorial(expectedFor(fixture, template));
  return { read, requests };
}

function expectTwoGets(requests: Captured[], fixture: Fixture): void {
  expect(requests).toHaveLength(2);
  expect(requests.every((request) => request.method === "GET")).toBe(true);
  expect(requests.every((request) => request.authorization === `Bearer ${PROVIDER_TOKEN}`)).toBe(true);
  expect(requests.map((request) => `${request.url.pathname}${request.url.search}`)).toEqual([
    fixture.requests.legacy.path,
    fixture.requests.companion.path,
  ]);
}

function withCompanionBody(fixture: Fixture, body: unknown, status = 404): Fixture {
  const clone = structuredClone(fixture);
  clone.companion = { status, body };
  return clone;
}

describe("Platform market-intelligence Editorial handoff (standalone)", () => {
  it("keeps the default reader result small for non-editorial consumers", async () => {
    const fixture = loadFixture("findings");
    const { fetchImpl, requests } = serveFixture(fixture);
    const result = await clientFor(fetchImpl).readCompletedRun(expectedFor(fixture));
    expectTwoGets(requests, fixture);
    expect(result.state).toBe("findings");
    expect(result).not.toHaveProperty("legacyResponse");
    expect(result).not.toHaveProperty("companionResponse");
    expect(result).not.toHaveProperty("handoff");
    expect(JSON.stringify(result)).not.toContain("\"providers\"");
  });

  it("emits the validated GET pair and envelope digest for companion outcomes with two GETs", async () => {
    for (const scenario of ["findings", "no_material_change", "needs_research"] as const) {
      const fixture = loadFixture(scenario);
      const { read, requests } = await editorialRead(fixture);
      expectTwoGets(requests, fixture);
      expect(read.state).toBe("validated");
      if (read.state !== "validated") continue;
      expect(read.result.state).toBe(scenario);
      expect(read.handoff).toMatchObject({
        schemaVersion: "platform-market-intelligence-handoff/1",
        legacyResponse: { status: 200, body: fixture.legacy.body },
        companionResponse: { status: 200, body: fixture.companion.body },
        envelopeDigest: read.result.envelopeDigest,
      });
      expect(typeof read.handoff.envelopeDigest).toBe("string");
      expect(read.handoff.envelopeDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
      const serialized = JSON.stringify(read.handoff);
      expect(serialized).not.toContain(PROVIDER_TOKEN);
      expect(serialized).not.toContain("authorization");
    }
  });

  it("validates a missing-companion 404 strictly and sanitizes its message for handoff", async () => {
    const fixture = loadFixture("missing_companion");
    const { read, requests } = await editorialRead(fixture);
    expectTwoGets(requests, fixture);
    expect(read.state).toBe("missing_companion");
    if (read.state !== "missing_companion") return;
    expect(read.result).toMatchObject({ state: "unavailable", code: "market_intelligence_missing" });
    expect(read.handoff.envelopeDigest).toBeNull();
    expect(read.handoff.legacyResponse).toEqual({ status: 200, body: fixture.legacy.body });
    expect(read.handoff.companionResponse).toEqual({
      status: 404,
      body: {
        schemaVersion: "error/1",
        error: {
          code: "NOT_FOUND",
          message: SAFE_MISSING_COMPANION_MESSAGE,
          retryable: false,
        },
      },
    });
    expect(JSON.stringify(read.handoff.companionResponse)).not.toContain(fixture.runId);

    const secretMessage = structuredClone(fixture);
    (
      secretMessage.companion.body as { error: { message: string } }
    ).error.message = "secret=do-not-echo-this-provider-message";
    const sanitized = await editorialRead(secretMessage);
    expect(sanitized.read.state).toBe("missing_companion");
    if (sanitized.read.state === "missing_companion") {
      expect(JSON.stringify(sanitized.read.handoff)).not.toContain("do-not-echo-this-provider-message");
      expect(sanitized.read.handoff.companionResponse.body).toEqual({
        schemaVersion: "error/1",
        error: {
          code: "NOT_FOUND",
          message: SAFE_MISSING_COMPANION_MESSAGE,
          retryable: false,
        },
      });
    }

    const baseError = {
      schemaVersion: "error/1",
      error: { code: "NOT_FOUND", message: "missing", retryable: false },
    };
    const malformedBodies: unknown[] = [
      {},
      null,
      { ...baseError, extra: "secret-extra-top-level" },
      { ...baseError, error: { ...baseError.error, token: "secret-extra-error" } },
      { ...baseError, schemaVersion: "error/2" },
      { ...baseError, error: { ...baseError.error, code: "FORBIDDEN" } },
      { ...baseError, error: { ...baseError.error, retryable: true } },
      { ...baseError, error: { ...baseError.error, message: null } },
      { schemaVersion: "error/1", error: { code: "NOT_FOUND", retryable: false } },
    ];
    for (const body of malformedBodies) {
      const malformed = withCompanionBody(fixture, body);
      const outcome = await editorialRead(malformed);
      expectTwoGets(outcome.requests, malformed);
      expect(outcome.read.state).toBe("unavailable");
      if (outcome.read.state !== "unavailable") continue;
      expect(outcome.read.handoff).toBeNull();
      expect(outcome.read.result).toMatchObject({
        state: "unavailable",
        code: "market_intelligence_bad_response",
      });
      const serialized = JSON.stringify(outcome.read.result);
      expect(serialized).not.toContain("secret-extra-top-level");
      expect(serialized).not.toContain("secret-extra-error");
    }
  });

  it("rejects tampered provider input before producing a handoff", async () => {
    const fixture = loadFixture("findings");
    const tamperedFixture = structuredClone(fixture);
    (tamperedFixture.legacy.body as { sources: Array<{ excerpt: string }> }).sources[0]!.excerpt +=
      " Tampered after capture.";
    const tampered = await editorialRead(tamperedFixture);
    expectTwoGets(tampered.requests, tamperedFixture);
    expect(tampered.read.state).toBe("unavailable");
    if (tampered.read.state !== "unavailable") return;
    expect(tampered.read.handoff).toBeNull();
    expect(tampered.read.result).toMatchObject({
      state: "unavailable",
      code: "pairing_mismatch",
    });
  });
});

describeCrossRepo("Platform market-intelligence Editorial handoff (cross-repo stdio contract)", () => {
  it("passes a minimal environment to the Python harness with no inherited secrets", async () => {
    const sentinel = "PLATFORM_EDITORIAL_HARNESS_SENTINEL_SECRET";
    const previous = process.env[sentinel];
    process.env[sentinel] = "must-not-reach-python";
    try {
      const fixture = loadFixture("findings");
      const { read } = await editorialRead(fixture);
      expect(read.state).toBe("validated");
      if (read.state !== "validated") return;
      const summary = runEditorialHarness(read.handoff, expectationsFor(fixture));
      expect(summary.environment_keys).not.toContain(sentinel);
      expect(summary.environment_keys).not.toContain("OPENAI_API_KEY");
      expect(summary.environment_keys).toContain("PYTHONPATH");
      expect(summary.environment_keys).toContain("PYTHONDONTWRITEBYTECODE");
    } finally {
      if (previous === undefined) delete process.env[sentinel];
      else process.env[sentinel] = previous;
    }
  }, 300_000);

  it("hands findings to Editorial consideration and real commission holds insufficient evidence", async () => {
    const fixture = loadFixture("findings");
    const { read, requests } = await editorialRead(fixture);
    expect(requests).toHaveLength(2);
    expect(read.state).toBe("validated");
    if (read.state !== "validated") return;
    expectTwoGets(requests, fixture);
    expect(read.result.state).toBe("findings");
    expect(read.handoff).toMatchObject({
      schemaVersion: "platform-market-intelligence-handoff/1",
      legacyResponse: { status: 200, body: fixture.legacy.body },
      companionResponse: { status: 200, body: fixture.companion.body },
      envelopeDigest: read.result.envelopeDigest,
    });
    expect(typeof read.handoff.envelopeDigest).toBe("string");

    const summary = runEditorialHarness(read.handoff, expectationsFor(fixture));
    expect(summary.status).toBe("consideration");
    expect(summary.reason).toBe("findings_for_consideration");
    expect(summary.consideration).toBe(true);
    expect(summary.held).toBe(false);
    expect(summary.skipped).toBe(false);
    expect(summary.missing_refs).toEqual([]);
    const expectedComparisonKey = editorialComparisonKey({
      tenant: TENANT,
      siteId: SITE,
      topicIdentity: TOPIC_IDENTITY,
      statement: FINDINGS_STATEMENT,
    });
    expect(expectedComparisonKey).toMatch(/^editorial_fact:v1:[0-9a-f]{64}$/);
    expect(expectedComparisonKey).not.toBe(ORIGINAL_PROVIDER_FINDING_ID);
    expect(summary.provenance).toMatchObject({
      tenant: TENANT,
      site_id: SITE,
      run_id: fixture.runId,
      profile_revision: PROFILE_REVISION,
      profile_hash: PROFILE_HASH,
      companion_digest: read.handoff.envelopeDigest,
      finding_ids: [ORIGINAL_PROVIDER_FINDING_ID],
    });
    expect(summary.facts).toHaveLength(1);
    expect(summary.facts[0]).toMatchObject({
      finding_id: ORIGINAL_PROVIDER_FINDING_ID,
      legacy_finding_id: LEGACY_FINDING_ID,
      source_refs: ["ev_4817c55d6864db8b"],
      source_ids: ["deepseek:95317cd4f3877c88"],
    });
    expect(summary.facts[0]!.statement).toBe(FINDINGS_STATEMENT);
    const materialFindings =
      (summary.material as { findings?: Array<Record<string, unknown>> } | null)?.findings ??
      [];
    expect(materialFindings).toHaveLength(1);
    expect(materialFindings[0]).toMatchObject({
      finding_id: ORIGINAL_PROVIDER_FINDING_ID,
      legacy_finding_id: LEGACY_FINDING_ID,
      statement: FINDINGS_STATEMENT,
    });
    expect(summary.facts[0]!.statement).toContain("£11");
    expect(summary.facts[0]!.statement).not.toContain("should budget");
    expect(summary.facts[0]!.citations[0]).toMatchObject({
      ref: "ev_4817c55d6864db8b",
      passage_id: "ev_4817c55d6864db8b",
      source_id: "deepseek:95317cd4f3877c88",
      selection_kind: "complete_document",
    });
    expect(summary.implications.length).toBeGreaterThan(0);
    expect(summary.uncertainty.length).toBeGreaterThan(0);
    expect(summary.unresolved_questions.length).toBeGreaterThan(0);
    expect(summary.inputs).toMatchObject({
      assignment_id: ASSIGNMENT_ID,
      manifest_purpose: "article",
      manifest_expires_at: "2027-04-06T10:00:00Z",
      selected_run_ids: [fixture.runId],
      passage_ids: ["ev_4817c55d6864db8b"],
      required_fact_keys: [expectedComparisonKey],
    });
    expect(summary.commission_validation).toBeNull();
    expect(summary.packet_hold).toBeNull();
    expect(summary.commission_decision).toEqual({
      disposition: "needs_reporting",
      reason: "insufficient_independent_provenance",
      missing_refs: [`fact:${expectedComparisonKey}`],
      target_id: "",
      target_revision: "",
    });
    expect(requests).toHaveLength(2);
  }, 300_000);

  it("gives fresh no_material_change a skip and expired no_material_change a hold", async () => {
    const fixture = loadFixture("no_material_change");
    const { read, requests } = await editorialRead(fixture);
    expect(read.state).toBe("validated");
    if (read.state !== "validated") return;
    expectTwoGets(requests, fixture);
    expect(read.result.state).toBe("no_material_change");
    expect(read.handoff.envelopeDigest).toBe(read.result.envelopeDigest);

    const fresh = runEditorialHarness(read.handoff, expectationsFor(fixture));
    expect(fresh).toMatchObject({
      status: "skip",
      reason: "no_material_change",
      skipped: true,
      held: false,
      consideration: false,
      disposition: "skip",
      terminal: true,
      retryable: false,
      inputs: null,
      facts: [],
    });
    expect(fresh.material?.outcome).toBe("no_material_change");
    expect(String(fresh.material?.comparison_baseline)).toContain("$3,840");
    expect(fresh.implications.length).toBeGreaterThan(0);
    expect(fresh.counterevidence.length).toBeGreaterThan(0);

    const expired = runEditorialHarness(
      read.handoff,
      expectationsFor(fixture, { context_expiry: EXPIRED_CONTEXT_EXPIRY }),
    );
    expect(expired).toMatchObject({
      status: "hold",
      reason: "context_expired",
      held: true,
      consideration: false,
      skipped: false,
      disposition: "",
      terminal: false,
      retryable: false,
      inputs: null,
      facts: [],
    });
    expect(expired.missing_refs).toEqual(["context_expiry"]);
    expect(requests).toHaveLength(2);
  }, 300_000);

  it("hands missing companion and needs_research through explicit Editorial holds", async () => {
    const missingFixture = loadFixture("missing_companion");
    const missing = await editorialRead(missingFixture);
    expectTwoGets(missing.requests, missingFixture);
    expect(missing.read.state).toBe("missing_companion");
    if (missing.read.state !== "missing_companion") return;
    expect(missing.read.result).toMatchObject({
      state: "unavailable",
      code: "market_intelligence_missing",
    });
    expect(missing.read.handoff).toMatchObject({
      schemaVersion: "platform-market-intelligence-handoff/1",
      legacyResponse: { status: 200, body: missingFixture.legacy.body },
      companionResponse: {
        status: 404,
        body: {
          schemaVersion: "error/1",
          error: {
            code: "NOT_FOUND",
            message: SAFE_MISSING_COMPANION_MESSAGE,
            retryable: false,
          },
        },
      },
      envelopeDigest: null,
    });
    const missingHold = runEditorialHarness(
      missing.read.handoff,
      expectationsFor(missingFixture),
    );
    expect(missingHold).toMatchObject({
      status: "hold",
      reason: "companion_missing",
      held: true,
      consideration: false,
      skipped: false,
      disposition: "",
      terminal: false,
      inputs: null,
      facts: [],
      provenance: null,
      material: null,
    });
    expect(missingHold.missing_refs).toEqual(["companion"]);
    expect(missing.requests).toHaveLength(2);

    const needsFixture = loadFixture("needs_research");
    const needs = await editorialRead(needsFixture);
    expectTwoGets(needs.requests, needsFixture);
    expect(needs.read.state).toBe("validated");
    if (needs.read.state !== "validated") return;
    expect(needs.read.result.state).toBe("needs_research");
    const needsHold = runEditorialHarness(needs.read.handoff, expectationsFor(needsFixture));
    expect(needsHold).toMatchObject({
      status: "hold",
      reason: "needs_research",
      held: true,
      consideration: false,
      skipped: false,
      disposition: "",
      terminal: false,
      inputs: null,
      facts: [],
    });
    expect(needsHold.missing_refs).toEqual(["investigation.outcome"]);
    expect(needsHold.material?.outcome).toBe("needs_research");
    expect(needsHold.unresolved_questions.length).toBeGreaterThan(0);
    expect(needsHold.implications.length).toBeGreaterThan(0);
    expect(needsHold.counterevidence.length).toBeGreaterThan(0);
    expect(needs.requests).toHaveLength(2);
  }, 300_000);

  it("rejects a tampered handoff in Editorial against Platform's envelope digest", async () => {
    const fixture = loadFixture("findings");
    const { read } = await editorialRead(fixture);
    expect(read.state).toBe("validated");
    if (read.state !== "validated") return;
    const tamperedHandoff = structuredClone(read.handoff);
    const companionBody = tamperedHandoff.companionResponse.body as {
      report: { businessImplications: string[] };
    };
    companionBody.report.businessImplications = ["Tampered advice after Platform validation."];
    const rejected = runEditorialHarness(tamperedHandoff, expectationsFor(fixture));
    expect(rejected).toMatchObject({
      status: "hold",
      reason: "envelope_digest_mismatch",
      held: true,
      consideration: false,
      skipped: false,
      terminal: false,
      inputs: null,
      facts: [],
    });
    expect(rejected.missing_refs).toEqual(["companion"]);
  }, 300_000);
});
