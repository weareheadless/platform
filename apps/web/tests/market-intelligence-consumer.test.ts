import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  HttpMarketIntelligenceClient,
  validateMarketIntelligencePair,
  type MarketIntelligenceExpectedAssignment,
} from "@/lib/market-intelligence";

/**
 * Offline consumer proof against the provider's synthetic API captures.
 *
 * The four JSON files under `tests/fixtures/research-api` are verbatim copies from
 * evidence-provider commit 0708936 (`fixtures/research-api`), with the optional
 * `searchDemand` field from the current provider companion shape. They are served through an
 * in-process fetch double: no network, no research start, no POST and no retry. The provider
 * itself is not imported or started.
 */

type FixtureScenario = "findings" | "no_material_change" | "needs_research" | "missing_companion";
type Reply = { status: number; body?: unknown; text?: string };

type LegacyBody = {
  schemaVersion: string;
  kind: string;
  runId: string;
  tenantId: string;
  siteId: string | null;
  purpose: string;
  question: string;
  status: string;
  sources: Array<{
    sourceId: string;
    url: string;
    contentHash: string;
    excerpt: string;
    title: string | null;
    publisher: string | null;
    publishedAt: string | null;
    fetchedAt: string;
    language: string | null;
    sourceQuality?: string | null;
  }>;
  findings: Array<{ findingId: string; statement: string; sourceIds: string[]; observedAt: string }>;
  gaps: Array<{ field: string; why: string }>;
};

type CompanionFinding = {
  findingId: string;
  statement: string;
  whatChanged: string;
  affectedSegments: string[];
  confidence: string;
  sourceRefs: string[];
};

type CompanionBody = {
  schemaVersion: string;
  kind: string;
  researchResultDigest: string;
  assignment: MarketIntelligenceExpectedAssignment;
  investigation: {
    id: string;
    status: "report" | "stopped";
    outcome: string;
    stopReason: string | null;
    rounds: number;
    unresolvedQuestions: string[];
  };
  report: {
    outcome: string;
    findings: CompanionFinding[];
    whatChanged: string[];
    affectedSegments: string[];
    comparisonBaseline: string | null;
    businessImplications: string[];
    confidence: string;
    counterevidence: string[];
    unresolvedConflicts: string[];
    unresolvedQuestions: string[];
    sourceRefs: string[];
  } | null;
  readSources: Array<{
    ref: string;
    sourceId: string;
    url: string;
    contentHash: string;
    excerptDigest: string;
    selection?: {
      kind: "complete_document" | "selected_passage";
      unit: "unicode_code_point";
      start: number;
      end: number;
    };
  }>;
};

type LoadedFixture = {
  schemaVersion: string;
  scenario: FixtureScenario;
  tenantId: string;
  runId: string;
  requests: {
    legacy: { method: "GET"; path: string };
    companion: { method: "GET"; path: string };
  };
  legacy: Reply;
  companion: Reply;
};

type CapturedRequest = {
  method: string;
  url: URL;
  authorization: string | null;
  accept: string | null;
  redirect: RequestInit["redirect"];
};

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const PROVIDER_BASE_URL = "http://provider.test";
const PROVIDER_TOKEN = "provider-secret-token";
const SCENARIOS: FixtureScenario[] = [
  "findings",
  "no_material_change",
  "needs_research",
  "missing_companion",
];
const FIXTURE_SHA256: Record<FixtureScenario, string> = {
  findings: "294105a3d3cc8c6fe8f99ae88f764d0b73b3386ca00cce5fc2236858d18012f3",
  no_material_change: "bd65b67da0e191485c91f0b81b0485370d2ec76883e055775350c5759997711b",
  needs_research: "e8a6a97f6d248bb4a6542c4887b2538bbd7770dcca44c3fbcd4bda130d52a16e",
  missing_companion: "4f8775a3691dd396db6b62d79de18535d69abfc84c6eb8f363d872b8fef1a850",
};

function loadFixture(scenario: FixtureScenario): LoadedFixture {
  const raw = readFileSync(join(FIXTURE_DIR, `${scenario}.json`), "utf8");
  return JSON.parse(raw) as LoadedFixture;
}

const FINDINGS = loadFixture("findings");

function legacyOf(fixture: LoadedFixture): LegacyBody {
  return fixture.legacy.body as LegacyBody;
}

function companionOf(fixture: LoadedFixture): CompanionBody {
  return fixture.companion.body as CompanionBody;
}

function expectedFor(fixture: LoadedFixture): MarketIntelligenceExpectedAssignment {
  if (fixture.scenario !== "missing_companion") {
    return structuredClone(companionOf(fixture).assignment);
  }
  const expected = structuredClone(companionOf(FINDINGS).assignment);
  const legacy = legacyOf(fixture);
  expected.identity.runId = fixture.runId;
  expected.identity.tenantId = fixture.tenantId;
  expected.identity.siteId = legacy.siteId;
  expected.question = legacy.question;
  expected.purpose = legacy.purpose as MarketIntelligenceExpectedAssignment["purpose"];
  return expected;
}

function replyResponse(reply: Reply): Response {
  if (reply.text !== undefined) {
    return new Response(reply.text, { status: reply.status, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify(reply.body ?? null), {
    status: reply.status,
    headers: { "content-type": "application/json" },
  });
}

function serveFixture(
  fixture: LoadedFixture,
  options: { legacy?: Reply; companion?: Reply; ignorePath?: boolean } = {},
): { fetchImpl: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    requests.push({
      method: init?.method ?? "GET",
      url,
      authorization: headers.get("authorization"),
      accept: headers.get("accept"),
      redirect: init?.redirect,
    });
    const isCompanion = url.searchParams.get("view") === "market-intelligence";
    if (!options.ignorePath) {
      const expectedPath = isCompanion ? fixture.requests.companion.path : fixture.requests.legacy.path;
      if (`${url.pathname}${url.search}` !== expectedPath) {
        return replyResponse({
          status: 404,
          body: {
            schemaVersion: "error/1",
            error: { code: "NOT_FOUND", message: "research run does not exist", retryable: false },
          },
        });
      }
    }
    const reply = isCompanion ? (options.companion ?? fixture.companion) : (options.legacy ?? fixture.legacy);
    return replyResponse(reply);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function clientWith(
  fetchImpl: typeof fetch,
  settings: () => Promise<{ baseUrl: string; token: string } | null> = async () => ({
    baseUrl: PROVIDER_BASE_URL,
    token: PROVIDER_TOKEN,
  }),
): HttpMarketIntelligenceClient {
  return new HttpMarketIntelligenceClient({ settings, fetch: fetchImpl, timeoutMs: 1000 });
}

function requestPaths(requests: CapturedRequest[]): string[] {
  return requests.map((request) => `${request.url.pathname}${request.url.search}`);
}

function expectGetOnly(requests: CapturedRequest[]): void {
  expect(requests.every((request) => request.method === "GET")).toBe(true);
  expect(requests.every((request) => request.authorization === `Bearer ${PROVIDER_TOKEN}`)).toBe(true);
  expect(requests.every((request) => request.accept === "application/json")).toBe(true);
  expect(requests.every((request) => request.redirect === "error")).toBe(true);
}

function providerCanonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => providerCanonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${providerCanonicalJson(record[key])}`).join(",")}}`;
  }
  throw new TypeError(`canonical JSON cannot carry ${typeof value}`);
}

function sha256Prefixed(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function recomputedFindingId(finding: CompanionFinding, sourceIds: string[]): string {
  const body = providerCanonicalJson({
    statement: finding.statement,
    whatChanged: finding.whatChanged,
    affectedSegments: [...finding.affectedSegments],
    confidence: finding.confidence,
    sourceIds: [...new Set(sourceIds)].sort(),
  });
  return `mkt_find:${createHash("sha256").update(body, "utf8").digest("hex").slice(0, 24)}`;
}

describe("market-intelligence consumer against provider captures (evidence-provider 0708936)", () => {
  it("copies the provider captures verbatim from commit 0708936", () => {
    for (const scenario of SCENARIOS) {
      const raw = readFileSync(join(FIXTURE_DIR, `${scenario}.json`), "utf8");
      const digest = createHash("sha256").update(raw, "utf8").digest("hex");
      expect(digest, scenario).toBe(FIXTURE_SHA256[scenario]);
      const fixture = JSON.parse(raw) as LoadedFixture;
      expect(fixture.schemaVersion).toBe("research-api-fixture/1");
      expect(fixture.scenario).toBe(scenario);
      expect(fixture.requests.legacy.method).toBe("GET");
      expect(fixture.requests.companion.method).toBe("GET");
      expect(fixture.requests.companion.path).toContain("view=market-intelligence");
    }
    expect(readFileSync(join(FIXTURE_DIR, "README.md"), "utf8")).toContain("0708936");
  });

  it("consumes findings with findings, implications and uncertainty kept separate", async () => {
    const fixture = loadFixture("findings");
    const expected = expectedFor(fixture);
    const { fetchImpl, requests } = serveFixture(fixture);
    const result = await clientWith(fetchImpl).readCompletedRun(expected);

    expect(requests).toHaveLength(2);
    expectGetOnly(requests);
    expect(requestPaths(requests)).toEqual([
      fixture.requests.legacy.path,
      fixture.requests.companion.path,
    ]);
    expect(requests.map((request) => request.url.searchParams.get("tenantId"))).toEqual([
      fixture.tenantId,
      fixture.tenantId,
    ]);

    expect(result.state).toBe("findings");
    if (result.state !== "findings") return;
    const companion = companionOf(fixture);
    const legacy = legacyOf(fixture);
    const report = companion.report!;
    expect(result.runId).toBe(fixture.runId);
    expect(result.tenantId).toBe(fixture.tenantId);
    expect(result.siteId).toBe("s_api_fixture");
    expect(result.legacyStatus).toBe("completed");
    expect(result.legacyGaps).toEqual([]);
    expect(result.legacyDigest).toBe(companion.researchResultDigest);
    expect(result.envelopeDigest).toMatch(/^sha256:[0-9a-f]{64}$/);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      findingId: report.findings[0]!.findingId,
      statement: report.findings[0]!.statement,
      sourceRefs: ["ev_4817c55d6864db8b"],
      sourceIds: [legacy.sources[0]!.sourceId],
      confidence: "medium",
    });
    expect(result.businessImplications).toEqual(report.businessImplications);
    expect(result.businessImplications.length).toBeGreaterThan(0);
    expect(result.businessImplications[0]).not.toBe(result.findings[0]!.statement);
    expect(result.findings.every((finding) => !result.businessImplications.includes(finding.statement))).toBe(true);
    expect(result.uncertainty).toEqual({
      confidence: "medium",
      counterevidence: report.counterevidence,
      unresolvedConflicts: [],
      unresolvedQuestions: report.unresolvedQuestions,
    });
    expect(result.uncertainty.counterevidence.length).toBeGreaterThan(0);
    expect(result.uncertainty.unresolvedQuestions.length).toBeGreaterThan(0);

    expect(result.sources).toHaveLength(1);
    expect(result.sources[0]).toMatchObject({
      ref: "ev_4817c55d6864db8b",
      sourceId: legacy.sources[0]!.sourceId,
      url: legacy.sources[0]!.url,
      contentHash: legacy.sources[0]!.contentHash,
      excerptDigest: companion.readSources[0]!.excerptDigest,
      excerpt: legacy.sources[0]!.excerpt,
      selection: companion.readSources[0]!.selection,
    });
  });

  it("consumes no_material_change without inventing findings", async () => {
    const fixture = loadFixture("no_material_change");
    const { fetchImpl, requests } = serveFixture(fixture);
    const result = await clientWith(fetchImpl).readCompletedRun(expectedFor(fixture));

    expectGetOnly(requests);
    expect(requestPaths(requests)).toEqual([
      fixture.requests.legacy.path,
      fixture.requests.companion.path,
    ]);
    expect(result.state).toBe("no_material_change");
    if (result.state !== "no_material_change") return;
    const report = companionOf(fixture).report!;
    expect(result.findings).toEqual([]);
    expect(result.comparisonBaseline).toContain("$3,840");
    expect(result.businessImplications).toEqual(report.businessImplications);
    expect(result.uncertainty.confidence).toBe("high");
    expect(result.uncertainty.counterevidence).toEqual(report.counterevidence);
    expect(result.uncertainty.unresolvedQuestions).toEqual([]);
    expect(result.legacyStatus).toBe("completed_with_gaps");
  });

  it("consumes needs_research as a hold with observations separated from actionable findings", async () => {
    const fixture = loadFixture("needs_research");
    const { fetchImpl, requests } = serveFixture(fixture);
    const result = await clientWith(fetchImpl).readCompletedRun(expectedFor(fixture));

    expectGetOnly(requests);
    expect(result.state).toBe("needs_research");
    if (result.state !== "needs_research") return;
    const report = companionOf(fixture).report!;
    expect(result.findings).toEqual([]);
    expect(result.heldFindings).toHaveLength(1);
    expect(result.heldFindings[0]!.statement).toBe(report.findings[0]!.statement);
    expect(result.uncertainty.unresolvedQuestions).toEqual(report.unresolvedQuestions);
    expect(result.uncertainty.unresolvedQuestions.length).toBeGreaterThan(0);
    expect(result.businessImplications).toEqual(report.businessImplications);
    expect(result.heldFindings[0]!.statement).not.toBe(result.businessImplications[0]);
    expect(result.legacyGaps.some((gap) => gap.field === "outcome_hold")).toBe(true);
  });

  it("returns unavailable for a missing companion and never treats it as no change", async () => {
    const fixture = loadFixture("missing_companion");
    const { fetchImpl, requests } = serveFixture(fixture);
    const result = await clientWith(fetchImpl).readCompletedRun(expectedFor(fixture));

    expectGetOnly(requests);
    expect(requestPaths(requests)).toEqual([
      fixture.requests.legacy.path,
      fixture.requests.companion.path,
    ]);
    expect(result).toMatchObject({ state: "unavailable", code: "market_intelligence_missing" });
    expect(result.state).not.toBe("no_material_change");
    expect(result).not.toHaveProperty("findings");
    expect(result).not.toHaveProperty("comparisonBaseline");
  });

  it("rejects profile and assignment drift", async () => {
    const fixture = loadFixture("findings");
    const mutations: Array<(expected: MarketIntelligenceExpectedAssignment) => void> = [
      (expected) => {
        expected.profile.revision = 5;
      },
      (expected) => {
        expected.profile.hash = `sha256:${"0".repeat(64)}`;
      },
      (expected) => {
        expected.question = "A different question that the run never answered?";
      },
      (expected) => {
        expected.scope.market = "Elsewhere";
      },
      (expected) => {
        expected.queryConstraints.topics = ["another topic"];
      },
      (expected) => {
        expected.time.asOf = "2027-04-05T08:54:00.000Z";
      },
    ];
    for (const mutate of mutations) {
      const expected = expectedFor(fixture);
      mutate(expected);
      const { fetchImpl, requests } = serveFixture(fixture);
      const result = await clientWith(fetchImpl).readCompletedRun(expected);
      expect(result).toMatchObject({ state: "unavailable", code: "assignment_mismatch" });
      expectGetOnly(requests);
    }

    const drifted = structuredClone(fixture);
    companionOf(drifted).assignment.profile.hash = `sha256:${"1".repeat(64)}`;
    const { fetchImpl } = serveFixture(drifted);
    const result = await clientWith(fetchImpl).readCompletedRun(expectedFor(fixture));
    expect(result).toMatchObject({ state: "unavailable", code: "assignment_mismatch" });
  });

  it("rejects cross-run pairs and altered sources or findings", async () => {
    const findings = loadFixture("findings");

    const wrongRunExpected = expectedFor(findings);
    wrongRunExpected.identity.runId = "run_other";
    const wrongRunServe = serveFixture(findings, { ignorePath: true });
    const wrongRun = await clientWith(wrongRunServe.fetchImpl).readCompletedRun(wrongRunExpected);
    expect(wrongRun).toMatchObject({ state: "unavailable", code: "identity_mismatch" });
    expect(requestPaths(wrongRunServe.requests)).toEqual([
      "/v1/research-runs/run_other?tenantId=t_api_fixture",
    ]);

    const other = loadFixture("no_material_change");
    const crossPairServe = serveFixture(findings, { companion: other.companion });
    const crossPair = await clientWith(crossPairServe.fetchImpl).readCompletedRun(expectedFor(findings));
    expect(crossPair).toMatchObject({ state: "unavailable", code: "identity_mismatch" });

    const alteredLegacy = structuredClone(findings);
    legacyOf(alteredLegacy).sources[0]!.excerpt += " Altered source text.";
    const alteredLegacyServe = serveFixture(alteredLegacy);
    const alteredLegacyResult = await clientWith(alteredLegacyServe.fetchImpl).readCompletedRun(
      expectedFor(alteredLegacy),
    );
    expect(alteredLegacyResult).toMatchObject({ state: "unavailable", code: "pairing_mismatch" });

    const alteredDigest = structuredClone(findings);
    companionOf(alteredDigest).researchResultDigest = `sha256:${"3".repeat(64)}`;
    const alteredDigestServe = serveFixture(alteredDigest);
    const alteredDigestResult = await clientWith(alteredDigestServe.fetchImpl).readCompletedRun(
      expectedFor(alteredDigest),
    );
    expect(alteredDigestResult).toMatchObject({ state: "unavailable", code: "pairing_mismatch" });

    const alteredBinding = structuredClone(findings);
    companionOf(alteredBinding).readSources[0]!.contentHash = `sha256:${"0".repeat(64)}`;
    const alteredBindingServe = serveFixture(alteredBinding);
    const alteredBindingResult = await clientWith(alteredBindingServe.fetchImpl).readCompletedRun(
      expectedFor(alteredBinding),
    );
    expect(alteredBindingResult).toMatchObject({ state: "unavailable", code: "source_mismatch" });

    const alteredExcerpt = structuredClone(findings);
    companionOf(alteredExcerpt).readSources[0]!.excerptDigest = `sha256:${"2".repeat(64)}`;
    const alteredExcerptServe = serveFixture(alteredExcerpt);
    const alteredExcerptResult = await clientWith(alteredExcerptServe.fetchImpl).readCompletedRun(
      expectedFor(alteredExcerpt),
    );
    expect(alteredExcerptResult).toMatchObject({ state: "unavailable", code: "source_mismatch" });

    const alteredFinding = structuredClone(findings);
    companionOf(alteredFinding).report!.findings[0]!.statement += " (altered)";
    const alteredFindingServe = serveFixture(alteredFinding);
    const alteredFindingResult = await clientWith(alteredFindingServe.fetchImpl).readCompletedRun(
      expectedFor(alteredFinding),
    );
    expect(alteredFindingResult).toMatchObject({ state: "unavailable", code: "finding_id_mismatch" });

    const recomputed = structuredClone(findings);
    const rewritten = companionOf(recomputed).report!.findings[0]!;
    rewritten.statement += " (rewritten with a matching recomputed id)";
    rewritten.findingId = recomputedFindingId(rewritten, legacyOf(recomputed).findings[0]!.sourceIds);
    const recomputedServe = serveFixture(recomputed);
    const recomputedResult = await clientWith(recomputedServe.fetchImpl).readCompletedRun(
      expectedFor(recomputed),
    );
    expect(recomputedResult).toMatchObject({ state: "unavailable", code: "finding_mismatch" });

    const noChange = loadFixture("no_material_change");
    const contradictory = structuredClone(noChange);
    const contradictoryLegacy = legacyOf(contradictory);
    const legacySource = contradictoryLegacy.sources[0]!;
    contradictoryLegacy.findings.push({
      findingId: "find:affirmative",
      statement: "An affirmative legacy finding contradicts no_material_change.",
      sourceIds: [legacySource.sourceId],
      observedAt: "2027-04-05T09:00:00.000Z",
    });
    companionOf(contradictory).researchResultDigest = sha256Prefixed(
      providerCanonicalJson(contradictory.legacy.body as unknown),
    );
    const contradictoryServe = serveFixture(contradictory);
    const contradictoryResult = await clientWith(contradictoryServe.fetchImpl).readCompletedRun(
      expectedFor(contradictory),
    );
    expect(contradictoryResult).toMatchObject({ state: "unavailable", code: "market_intelligence_invalid" });

    const direct = await validateMarketIntelligencePair({
      expected: expectedFor(findings),
      legacy: findings.legacy.body,
      companion: findings.companion.body,
    });
    expect(direct.state).toBe("findings");
  });

  it("rejects wrong tenant and never makes an unscoped request or falls back to legacy", async () => {
    const findings = loadFixture("findings");

    const wrongTenantExpected = expectedFor(findings);
    wrongTenantExpected.identity.tenantId = "t_other";
    const scopedServe = serveFixture(findings);
    const notFound = await clientWith(scopedServe.fetchImpl).readCompletedRun(wrongTenantExpected);
    expect(notFound).toMatchObject({ state: "unavailable", code: "research_not_found" });
    expect(scopedServe.requests).toHaveLength(1);
    expectGetOnly(scopedServe.requests);
    expect(scopedServe.requests[0]!.url.searchParams.get("tenantId")).toBe("t_other");
    expect(scopedServe.requests[0]!.url.searchParams.get("view")).toBeNull();

    const mismatchedServe = serveFixture(findings, { ignorePath: true });
    const mismatch = await clientWith(mismatchedServe.fetchImpl).readCompletedRun(wrongTenantExpected);
    expect(mismatch).toMatchObject({ state: "unavailable", code: "identity_mismatch" });
    expect(mismatchedServe.requests[0]!.url.searchParams.get("tenantId")).toBe("t_other");

    for (const tenantId of ["", "   ", undefined as unknown as string]) {
      const expected = expectedFor(findings);
      (expected as unknown as { identity: { tenantId: unknown } }).identity.tenantId = tenantId;
      const never = serveFixture(findings);
      const result = await clientWith(never.fetchImpl).readCompletedRun(expected);
      expect(result).toMatchObject({ state: "unavailable", code: "expected_invalid" });
      expect(never.requests).toHaveLength(0);
    }

    const nonMarket = expectedFor(findings);
    nonMarket.purpose = "article";
    const noGetServe = serveFixture(findings);
    const nonMarketResult = await clientWith(noGetServe.fetchImpl).readCompletedRun(nonMarket);
    expect(nonMarketResult).toMatchObject({ state: "unavailable", code: "expected_invalid" });
    expect(noGetServe.requests).toHaveLength(0);

    const unconfiguredServe = serveFixture(findings);
    const unconfigured = await clientWith(unconfiguredServe.fetchImpl, async () => null).readCompletedRun(
      expectedFor(findings),
    );
    expect(unconfigured).toMatchObject({ state: "unavailable", code: "evidence_provider_not_configured" });
    expect(unconfiguredServe.requests).toHaveLength(0);
  });

  it("accepts optional provider searchDemand and rejects malformed demand", async () => {
    const findings = loadFixture("findings");
    const expected = expectedFor(findings);
    const demand = {
      status: "available",
      source: "crawlseo",
      projectId: "proj_northport",
      siteId: "s_api_fixture",
      readAt: "2027-04-05T09:00:00.000Z",
      reason: null,
      truncated: false,
      opportunities: [
        {
          id: "opp_fee_gap",
          title: "Measured demand for the town-centre stall fee",
          summary: "Searchers ask the revised fee and the published page omits it.",
          type: "content_gap",
          status: "new",
          pageUrl: "https://northport.example/guides/fees",
          newPage: false,
          action: "Publish the confirmed fee and effective date.",
          successMeasure: "Impressions and clicks on the fee guide.",
          decisionReady: true,
          evidenceClass: "measured",
          score: 82.5,
          queries: ["northport market stall fee"],
          evidence: {
            query: "northport market stall fee",
            impressions: 1200,
            clicks: 14,
            position: 6.5,
            windowDays: 28,
          },
          firstDetectedAt: "2027-01-02T00:00:00.000Z",
          updatedAt: "2027-01-14T00:00:00.000Z",
        },
      ],
    };
    const withDemand = structuredClone(findings);
    (companionOf(withDemand) as unknown as Record<string, unknown>)["searchDemand"] = demand;
    const valid = await validateMarketIntelligencePair({
      expected,
      legacy: withDemand.legacy.body,
      companion: withDemand.companion.body,
    });
    expect(valid.state).toBe("findings");

    const withoutDemand = structuredClone(findings);
    delete (companionOf(withoutDemand) as unknown as Record<string, unknown>)["searchDemand"];
    const optional = await validateMarketIntelligencePair({
      expected,
      legacy: withoutDemand.legacy.body,
      companion: withoutDemand.companion.body,
    });
    expect(optional.state).toBe("findings");

    const mutations: Array<(body: Record<string, unknown>) => void> = [
      (body) => {
        body["searchDemand"] = { ...demand, reason: "should-be-null" };
      },
      (body) => {
        body["searchDemand"] = {
          ...demand,
          opportunities: [{ ...demand.opportunities[0], extra: true }],
        };
      },
      (body) => {
        body["searchDemand"] = {
          ...demand,
          status: "unavailable",
          reason: "not_configured",
        };
      },
      (body) => {
        body["searchDemand"] = {
          ...demand,
          status: "not_mapped",
          reason: "project_not_mapped",
          projectId: "proj_x",
          opportunities: [],
        };
      },
    ];
    for (const mutate of mutations) {
      const invalid = structuredClone(findings);
      mutate(companionOf(invalid) as unknown as Record<string, unknown>);
      const result = await validateMarketIntelligencePair({
        expected,
        legacy: invalid.legacy.body,
        companion: invalid.companion.body,
      });
      expect(result).toMatchObject({ state: "unavailable", code: "market_intelligence_invalid" });
    }
  });

  it("accepts optional provider standingMarket and quoted finding support, and rejects malformed pictures", async () => {
    const findings = loadFixture("findings");
    const expected = expectedFor(findings);
    const legacy = legacyOf(findings);
    const companion = companionOf(findings);
    const source = legacy.sources[0]!;
    const quote =
      "the independent trader daily fee at £11 from 1 February 2027 for town-centre pitches";
    const prefix = source.excerpt.slice(0, source.excerpt.indexOf(quote));
    const start = [...prefix].length;
    const support = {
      ref: "ev_standing_only",
      sourceId: source.sourceId,
      url: source.url,
      contentHash: source.contentHash,
      quote,
      quoteDigest: sha256Prefixed(quote),
      start,
      end: start + [...quote].length,
      origin: "City of Northport",
      role: "issuer",
    };
    const claim = {
      findingId: "mkt_claim:0123456789abcdef01234567",
      statement: "The published daily stall fee for town-centre pitches is £11 from 1 February 2027.",
      whatChanged: "",
      affectedSegments: ["Independent market-stall traders in Northport town centre"],
      confidence: "medium",
      sourceRefs: [support.ref],
      support: [support],
      asOf: "2026-11-02T00:00:00.000Z",
    };
    const standing = {
      asOf: companion.assignment.time.asOf!,
      sections: {
        state: [claim],
        thesis: [],
        decisionPosition: [],
        context: [],
        regulation: [],
        forces: { tailwinds: [], headwinds: [] },
        segments: [],
        catalog: [],
      },
      gaps: [],
      confidence: "medium",
    };

    // Quoted support on a weekly finding parses (the provider emits it on every new finding).
    const withFindingSupport = structuredClone(findings);
    (
      companionOf(withFindingSupport).report!.findings[0] as unknown as Record<string, unknown>
    )["support"] = [{ ...support, ref: "ev_4817c55d6864db8b" }];
    const supported = await validateMarketIntelligencePair({
      expected,
      legacy: withFindingSupport.legacy.body,
      companion: withFindingSupport.companion.body,
    });
    expect(supported.state).toBe("findings");

    // A standing picture whose claim refs are not this run's retained read sources parses.
    const withStanding = structuredClone(findings);
    (companionOf(withStanding) as unknown as Record<string, unknown>)["standingMarket"] = standing;
    const valid = await validateMarketIntelligencePair({
      expected,
      legacy: withStanding.legacy.body,
      companion: withStanding.companion.body,
    });
    expect(valid.state).toBe("findings");

    const mutations: Array<(body: Record<string, unknown>) => void> = [
      (body) => {
        const picture = structuredClone(standing);
        delete (picture.sections.state[0] as { support?: unknown }).support;
        body["standingMarket"] = picture;
      },
      (body) => {
        const picture = structuredClone(standing);
        picture.sections.state[0]!.support = [];
        body["standingMarket"] = picture;
      },
      (body) => {
        const picture = structuredClone(standing);
        delete (picture.sections as { catalog?: unknown }).catalog;
        body["standingMarket"] = picture;
      },
      (body) => {
        const picture = structuredClone(standing);
        (picture.sections.state[0] as unknown as Record<string, unknown>)["narrative"] = "derived prose";
        body["standingMarket"] = picture;
      },
    ];
    for (const mutate of mutations) {
      const invalid = structuredClone(findings);
      mutate(companionOf(invalid) as unknown as Record<string, unknown>);
      const result = await validateMarketIntelligencePair({
        expected,
        legacy: invalid.legacy.body,
        companion: invalid.companion.body,
      });
      expect(result).toMatchObject({ state: "unavailable", code: "market_intelligence_invalid" });
    }

    const stopped = loadFixture("needs_research");
    const withStoppedStanding = structuredClone(stopped);
    const stoppedBody = companionOf(withStoppedStanding) as unknown as Record<string, unknown>;
    stoppedBody["investigation"] = {
      ...(stoppedBody["investigation"] as Record<string, unknown>),
      status: "stopped",
      stopReason: "budget_exhausted",
    };
    stoppedBody["report"] = null;
    stoppedBody["readSources"] = [];
    stoppedBody["standingMarket"] = standing;
    const stoppedResult = await validateMarketIntelligencePair({
      expected: expectedFor(stopped),
      legacy: withStoppedStanding.legacy.body,
      companion: withStoppedStanding.companion.body,
    });
    expect(stoppedResult).toMatchObject({
      state: "unavailable",
      code: "market_intelligence_invalid",
    });
  });

  it("rejects malformed responses, provider errors and transport failures with no retries", async () => {
    const findings = loadFixture("findings");
    const expected = expectedFor(findings);

    const malformedLegacyServe = serveFixture(findings, {
      legacy: { status: 200, body: { schemaVersion: "research-run/1", kind: "research_result" } },
    });
    const malformedLegacy = await clientWith(malformedLegacyServe.fetchImpl).readCompletedRun(expected);
    expect(malformedLegacy).toMatchObject({ state: "unavailable", code: "research_result_invalid" });
    expect(malformedLegacyServe.requests).toHaveLength(1);
    expectGetOnly(malformedLegacyServe.requests);

    const extraLegacy = structuredClone(findings);
    (legacyOf(extraLegacy) as unknown as Record<string, unknown>)["unexpected"] = true;
    const extraLegacyServe = serveFixture(extraLegacy);
    const extraLegacyResult = await clientWith(extraLegacyServe.fetchImpl).readCompletedRun(
      expectedFor(extraLegacy),
    );
    expect(extraLegacyResult).toMatchObject({ state: "unavailable", code: "research_result_invalid" });
    expect(extraLegacyServe.requests).toHaveLength(1);

    const malformedLegacyJsonServe = serveFixture(findings, {
      legacy: { status: 200, text: "not-json" },
    });
    const malformedLegacyJson = await clientWith(malformedLegacyJsonServe.fetchImpl).readCompletedRun(expected);
    expect(malformedLegacyJson).toMatchObject({ state: "unavailable", code: "evidence_bad_response" });
    expect(malformedLegacyJsonServe.requests).toHaveLength(1);

    const malformedCompanionJsonServe = serveFixture(findings, {
      companion: { status: 200, text: "not-json" },
    });
    const malformedCompanionJson = await clientWith(malformedCompanionJsonServe.fetchImpl).readCompletedRun(
      expected,
    );
    expect(malformedCompanionJson).toMatchObject({
      state: "unavailable",
      code: "market_intelligence_bad_response",
    });
    expect(malformedCompanionJsonServe.requests).toHaveLength(2);
    expectGetOnly(malformedCompanionJsonServe.requests);

    const malformedCompanionServe = serveFixture(findings, {
      companion: { status: 200, body: { schemaVersion: "market-intelligence/1", kind: "market_intelligence" } },
    });
    const malformedCompanion = await clientWith(malformedCompanionServe.fetchImpl).readCompletedRun(expected);
    expect(malformedCompanion).toMatchObject({ state: "unavailable", code: "market_intelligence_invalid" });

    const extraCompanionServe = serveFixture(findings, {
      companion: {
        status: 200,
        body: { ...(findings.companion.body as Record<string, unknown>), unexpected: true },
      },
    });
    const extraCompanion = await clientWith(extraCompanionServe.fetchImpl).readCompletedRun(expected);
    expect(extraCompanion).toMatchObject({ state: "unavailable", code: "market_intelligence_invalid" });

    const providerErrorServe = serveFixture(findings, {
      companion: {
        status: 500,
        body: {
          schemaVersion: "error/1",
          error: { code: "INTERNAL", message: "storage failed secret-provider-message", retryable: true },
        },
      },
    });
    const providerError = await clientWith(providerErrorServe.fetchImpl).readCompletedRun(expected);
    expect(providerError).toMatchObject({ state: "unavailable", code: "evidence_provider_failed" });
    if (providerError.state === "unavailable") {
      expect(providerError.detail).not.toContain("secret-provider-message");
    }
    expect(providerErrorServe.requests).toHaveLength(2);
    expectGetOnly(providerErrorServe.requests);

    const pendingServe = serveFixture(findings, {
      legacy: { status: 202, body: { runId: findings.runId, status: "running", error: null } },
    });
    const pending = await clientWith(pendingServe.fetchImpl).readCompletedRun(expected);
    expect(pending).toMatchObject({ state: "unavailable", code: "research_not_finished" });
    expect(pendingServe.requests).toHaveLength(1);

    const authServe = serveFixture(findings, {
      legacy: {
        status: 401,
        body: {
          schemaVersion: "error/1",
          error: { code: "UNAUTHORIZED", message: "refused secret-auth-message", retryable: false },
        },
      },
    });
    const auth = await clientWith(authServe.fetchImpl).readCompletedRun(expected);
    expect(auth).toMatchObject({ state: "unavailable", code: "provider_auth" });
    if (auth.state === "unavailable") {
      expect(auth.detail).not.toContain("secret-auth-message");
    }
    expect(authServe.requests).toHaveLength(1);

    const unreachableRequests: CapturedRequest[] = [];
    const unreachableFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      unreachableRequests.push({
        method: init?.method ?? "GET",
        url: new URL(raw),
        authorization: headers.get("authorization"),
        accept: headers.get("accept"),
        redirect: init?.redirect,
      });
      throw new Error("connection refused Bearer leaked-transport-secret");
    }) as typeof fetch;
    const unreachable = await clientWith(unreachableFetch).readCompletedRun(expected);
    expect(unreachable).toMatchObject({ state: "unavailable", code: "evidence_unreachable" });
    expect(unreachableRequests).toHaveLength(1);
    expectGetOnly(unreachableRequests);
    if (unreachable.state === "unavailable") {
      expect(unreachable.detail).not.toContain("leaked-transport-secret");
    }

    const timeoutRequests: CapturedRequest[] = [];
    const timeoutFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      timeoutRequests.push({
        method: init?.method ?? "GET",
        url: new URL(raw),
        authorization: headers.get("authorization"),
        accept: headers.get("accept"),
        redirect: init?.redirect,
      });
      const error = new Error("timed out secret-timeout-message");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch;
    const timeout = await clientWith(timeoutFetch).readCompletedRun(expected);
    expect(timeout).toMatchObject({ state: "unavailable", code: "evidence_timeout" });
    expect(timeoutRequests).toHaveLength(1);
    if (timeout.state === "unavailable") {
      expect(timeout.detail).not.toContain("secret-timeout-message");
    }
  });
});
