import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  HttpEditorialResearchAssessmentClient,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  type EditorialResearchAssessmentResult,
} from "@/lib/editorial-research-assessment-client";
import {
  createPlatformResearchAssessmentLookup,
  RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
  ResearchAssessmentLookupUnavailable,
  type ConfirmedPlatformProfile,
  type ImmutableResearchAssessment,
  type PlatformResearchAssessmentReads,
  type PlatformResearchCoverageSnapshot,
  type ResearchAssessmentLookupResponse,
  type ValidatedProviderReadReceipt,
} from "@/lib/editorial-research-assessment-lookup";
import {
  RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH,
  createResearchAssessmentLookupServiceHandler,
} from "@/lib/editorial-research-assessment-lookup-service";
import {
  HttpMarketIntelligenceClient,
  type MarketIntelligenceExpectedAssignment,
} from "@/lib/market-intelligence";
import type { MarketIntelligenceEditorialHandoff } from "@/lib/market-intelligence-editorial-handoff";

/**
 * Offline proof for Platform's isolated `research-assessment-lookup/1` producer.
 *
 * Standalone tests always run against synthetic injected reads and cover strict output shape,
 * scoped read arguments, ambiguity rejection, no latest/first selection, and fail-closed drift.
 * Cross-repo tests are opt-in through EDITORIAL_CHECKOUT: the TS producer's JSON is supplied to
 * Editorial's real `create_platform_context_resolver`, mounted on the authenticated FastAPI route
 * through the existing isolated stdio bridge. The bridge and request wire stay unchanged; clocks
 * and freshness checks remain Editorial's trusted host responsibility.
 */

const FIXTURE_DIR = fileURLToPath(new URL("./fixtures/research-api", import.meta.url));
const HARNESS = fileURLToPath(
  new URL("./helpers/editorial_research_commissioning_harness.py", import.meta.url),
);
const PROVIDER_BASE_URL = "http://provider.test";
const PROVIDER_TOKEN = "provider-secret-token";
const EDITORIAL_BASE_URL = "http://editorial.test";
const EDITORIAL_WRITE_TOKEN = "write-token";
const LOOKUP_SERVICE_BASE_URL = "https://platform.test";
const LOOKUP_SERVICE_TOKEN = "research-assessment-lookup-service-token";
const EDITORIAL_CHECKOUT = process.env.EDITORIAL_CHECKOUT?.trim() ?? "";
const describeCrossRepo = EDITORIAL_CHECKOUT ? describe : describe.skip;

const TENANT = "t_api_fixture";
const OTHER_TENANT = "other_tenant";
const SITE = "s_api_fixture";
const INDEPENDENT_RUN_ID = "run_api_fixture_findings_independent_provenance";
const INDEPENDENT_FIXTURE_SHA256 =
  "ed3a132e525c932df7de9147fe2dd1d074154d38ca88f087fc2ee9f62e393678";
const PROFILE_ID = "p_cinderport_desk";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const ASSIGNMENT_ID = "post_api_fixture_independent";
const TOPIC_IDENTITY = "cinderport:inner-harbour-berthing-fees:2027";
const QUESTION =
  "What changed in Cinderport inner harbour commercial berthing fees for independent cargo barge operators from May 2027, and what should they budget for?";
const COMPANION_DIGEST = "sha256:e9aa95c17b600100f8f0cde781b637cba524f961ba61861d509048d0793f157c";
const LEGACY_DIGEST = "sha256:f4123fc2ce5de0fc2939253d91187be3af44a2ada9726e62a319424319266c36";
const FINDING_KEY = "mkt_find:0f70465864574202efa1b132";
const FINDING_VALUE =
  "Cinderport's 2027 inner harbour commercial berthing fee for visiting cargo barges rises from £48 to £56 per metre per day from 1 May 2027, and the separate £12 weekly waste-handling charge is withdrawn from the same date.";
const CANONICAL_ID = "guide_cinderport_berthing_fees";
const COVERAGE_SNAPSHOT_ID = "cov_cinderport_1";
const COVERAGE_REVISION = "cov_rev_1";
const COVERAGE_OBSERVED = "2027-04-05T09:30:00Z";
const COVERAGE_EXPIRES = "2027-04-06T09:30:00Z";
const CONTEXT_EXPIRY = "2027-04-06T10:00:00Z";
const FRESH_NOW = "2027-04-05T10:00:00Z";
const EXPIRED_NOW = "2027-04-06T09:30:00Z";

type Fixture = {
  schemaVersion: string;
  scenario: string;
  tenantId: string;
  runId: string;
  requests: {
    legacy: { method: "GET"; path: string };
    companion: { method: "GET"; path: string };
  };
  legacy: { status: number; body: unknown };
  companion: { status: number; body: unknown };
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

type ReaderName =
  | "readAssignments"
  | "readConfirmedProfile"
  | "readProviderReadReceipt"
  | "readCoverage";
type ReadCall = { reader: ReaderName; scope: unknown };

function baseAssignment(
  overrides: Partial<ImmutableResearchAssessment> = {},
): ImmutableResearchAssessment {
  return {
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
    assignmentId: ASSIGNMENT_ID,
    eligible: true,
    purpose: "article",
    question: QUESTION,
    changeLed: true,
    topicIdentity: TOPIC_IDENTITY,
    contextExpiry: CONTEXT_EXPIRY,
    profileId: PROFILE_ID,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    target: null,
    manifestId: "",
    ...overrides,
  };
}

function rawAssignment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...baseAssignment(), ...overrides };
}

function baseProfile(
  overrides: Partial<ConfirmedPlatformProfile> = {},
): ConfirmedPlatformProfile {
  return {
    tenantId: TENANT,
    siteId: SITE,
    id: PROFILE_ID,
    revision: PROFILE_REVISION,
    hash: PROFILE_HASH,
    confirmed: true,
    ...overrides,
  };
}

function baseReceipt(
  overrides: Partial<ValidatedProviderReadReceipt> = {},
): ValidatedProviderReadReceipt {
  return {
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
    assignmentId: ASSIGNMENT_ID,
    question: QUESTION,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    companion: { status: "present", digest: COMPANION_DIGEST },
    ...overrides,
  };
}

function rawReceipt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...baseReceipt(), ...overrides };
}

function baseCoverage(
  overrides: Partial<PlatformResearchCoverageSnapshot> = {},
): PlatformResearchCoverageSnapshot {
  return {
    tenantId: TENANT,
    siteId: SITE,
    topicIdentity: TOPIC_IDENTITY,
    snapshotId: COVERAGE_SNAPSHOT_ID,
    revision: COVERAGE_REVISION,
    complete: true,
    observedAt: COVERAGE_OBSERVED,
    expiresAt: COVERAGE_EXPIRES,
    items: [
      {
        canonicalId: CANONICAL_ID,
        revision: "r3",
        topicIdentity: TOPIC_IDENTITY,
        facts: [{ key: FINDING_KEY, value: FINDING_VALUE, scope: "", qualification: "" }],
        aliases: [],
        locales: ["en"],
        adapters: [],
      },
    ],
    ...overrides,
  };
}

function rawCoverage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...baseCoverage(), ...overrides };
}

function withoutKey(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

function syntheticReads(
  overrides: {
    assignments?: unknown;
    profile?: unknown;
    receipt?: unknown;
    coverage?: unknown;
    errors?: Partial<Record<ReaderName, Error>>;
  } = {},
): { reads: PlatformResearchAssessmentReads; calls: ReadCall[] } {
  const calls: ReadCall[] = [];
  const assignments = overrides.assignments === undefined ? [baseAssignment()] : overrides.assignments;
  const profile = overrides.profile === undefined ? baseProfile() : overrides.profile;
  const receipt = overrides.receipt === undefined ? baseReceipt() : overrides.receipt;
  const coverage = overrides.coverage === undefined ? baseCoverage() : overrides.coverage;
  const record = (reader: ReaderName, scope: unknown): void => {
    calls.push({ reader, scope });
    const error = overrides.errors?.[reader];
    if (error) throw error;
  };
  const reads: PlatformResearchAssessmentReads = {
    readAssignments: async (scope) => {
      record("readAssignments", scope);
      return assignments as readonly ImmutableResearchAssessment[] | null;
    },
    readConfirmedProfile: async (scope) => {
      record("readConfirmedProfile", scope);
      return profile as ConfirmedPlatformProfile | null;
    },
    readProviderReadReceipt: async (scope) => {
      record("readProviderReadReceipt", scope);
      return receipt as ValidatedProviderReadReceipt | null;
    },
    readCoverage: async (scope) => {
      record("readCoverage", scope);
      return coverage as PlatformResearchCoverageSnapshot | null;
    },
  };
  return { reads, calls };
}

function loadFixture(): Fixture {
  return JSON.parse(
    readFileSync(join(FIXTURE_DIR, "findings_independent_provenance.json"), "utf8"),
  ) as Fixture;
}

function expectedFor(fixture: Fixture): MarketIntelligenceExpectedAssignment {
  return structuredClone(
    (fixture.companion.body as { assignment: MarketIntelligenceExpectedAssignment }).assignment,
  );
}

function assertFixturePins(fixture: Fixture): void {
  const raw = readFileSync(join(FIXTURE_DIR, "findings_independent_provenance.json"), "utf8");
  expect(createHash("sha256").update(raw, "utf8").digest("hex")).toBe(INDEPENDENT_FIXTURE_SHA256);
  expect(fixture.runId).toBe(INDEPENDENT_RUN_ID);
  const assignment = expectedFor(fixture);
  expect(assignment.identity).toEqual({
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
  });
  expect(assignment.question).toBe(QUESTION);
  expect(assignment.profile).toEqual({ revision: PROFILE_REVISION, hash: PROFILE_HASH });
}

function requireEditorialCheckout(): string {
  const configured = process.env.EDITORIAL_CHECKOUT?.trim();
  if (!configured) {
    throw new Error("EDITORIAL_CHECKOUT is required for cross-repo Editorial contract tests");
  }
  if (!existsSync(configured) || !statSync(configured).isDirectory()) {
    throw new Error(`EDITORIAL_CHECKOUT is not a directory: ${configured}`);
  }
  for (const name of ["research_assessment_api.py", "research_assessment_resolver.py"]) {
    const path = join(configured, "src", "editorial", name);
    if (!existsSync(path)) {
      throw new Error(`EDITORIAL_CHECKOUT does not contain src/editorial/${name}: ${configured}`);
    }
  }
  return configured;
}

function handoffFor(fixture: Fixture): MarketIntelligenceEditorialHandoff {
  return {
    schemaVersion: "platform-market-intelligence-handoff/1",
    legacyResponse: { status: 200, body: structuredClone(fixture.legacy.body) },
    companionResponse: { status: 200, body: structuredClone(fixture.companion.body) },
    envelopeDigest: COMPANION_DIGEST,
  };
}

function serveProviderFixture(
  fixture: Fixture,
  timeline: string[],
): { fetchImpl: typeof fetch; requests: CapturedProviderRequest[] } {
  const requests: CapturedProviderRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    requests.push({ method, url, authorization: headers.get("authorization") });
    timeline.push(`provider:${method}:${url.pathname}${url.search}`);
    const isCompanion = url.searchParams.get("view") === "market-intelligence";
    const expectedPath = isCompanion
      ? fixture.requests.companion.path
      : fixture.requests.legacy.path;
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

function runLookupBridge(
  checkout: string,
  request: { method: string; path: string; headers: Record<string, string>; body: string },
  lookup: unknown,
  clock: string,
  options: { lookupError?: string; tenant?: string; otherTenant?: string } = {},
): BridgeAssessmentResponse {
  const env = {
    PATH: process.env.PATH ?? "",
    PYTHONPATH: "src",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
  } as unknown as NodeJS.ProcessEnv;
  const payload: Record<string, unknown> = {
    operation: "research_assessment",
    mode: "platform_lookup",
    request,
    lookup,
    clock,
    tenant: options.tenant ?? TENANT,
    other_tenant: options.otherTenant ?? OTHER_TENANT,
  };
  if (options.lookupError !== undefined) payload.lookup_error = options.lookupError;
  const result = spawnSync("python3", [HARNESS], {
    cwd: checkout,
    env,
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Editorial assessment bridge exited ${result.status}: ${result.stderr || result.stdout}`,
    );
  }
  return JSON.parse(result.stdout) as BridgeAssessmentResponse;
}

async function postWithLookup(input: {
  checkout: string;
  fixture: Fixture;
  handoff: MarketIntelligenceEditorialHandoff;
  lookup: unknown;
  clock: string;
  timeline: string[];
  lookupOptions?: { lookupError?: string };
}): Promise<{
  result: EditorialResearchAssessmentResult;
  editorialRequests: CapturedEditorialRequest[];
  bridgeResponses: BridgeAssessmentResponse[];
}> {
  const editorialRequests: CapturedEditorialRequest[] = [];
  const bridgeResponses: BridgeAssessmentResponse[] = [];
  const fetchImpl = (async (fetchInput: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      typeof fetchInput === "string"
        ? fetchInput
        : fetchInput instanceof URL
          ? fetchInput.toString()
          : fetchInput.url;
    const url = new URL(raw);
    const headers = new Headers(init?.headers);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    editorialRequests.push({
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
    input.timeline.push(`editorial:${method}:${url.pathname}${url.search}`);
    const bridge = runLookupBridge(
      input.checkout,
      {
        method,
        path: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(headers.entries()),
        body,
      },
      input.lookup,
      input.clock,
      input.lookupOptions,
    );
    bridgeResponses.push(bridge);
    return new Response(JSON.stringify(bridge.body ?? null), {
      status: bridge.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const result = await new HttpEditorialResearchAssessmentClient({
    settings: async () => ({ baseUrl: EDITORIAL_BASE_URL, token: EDITORIAL_WRITE_TOKEN }),
    fetch: fetchImpl,
    timeoutMs: 1000,
  }).assess({
    tenantId: TENANT,
    runId: input.fixture.runId,
    handoff: input.handoff,
  });
  return { result, editorialRequests, bridgeResponses };
}

function expectRequestContract(
  request: CapturedEditorialRequest,
  expected: { tenantId: string; runId: string },
): Record<string, unknown> {
  const parsed = JSON.parse(request.body ?? "null") as Record<string, unknown>;
  expect(Object.keys(parsed).sort()).toEqual(["handoff", "runId", "schemaVersion", "tenantId"]);
  expect(parsed.schemaVersion).toBe("research-assessment/1");
  expect(parsed.tenantId).toBe(expected.tenantId);
  expect(parsed.runId).toBe(expected.runId);
  return parsed;
}

describe("Platform Editorial research assessment lookup producer (standalone)", () => {
  it("matches the pinned independent-provenance fixture and source constants", () => {
    assertFixturePins(loadFixture());
  });

  it("produces strict research-assessment-lookup/1 JSON from scoped trusted reads", async () => {
    const { reads, calls } = syntheticReads();
    const lookup = await createPlatformResearchAssessmentLookup(reads)(TENANT, INDEPENDENT_RUN_ID);
    expect(lookup).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
      tenantId: TENANT,
      runId: INDEPENDENT_RUN_ID,
      siteId: SITE,
      profile: { id: PROFILE_ID, revision: PROFILE_REVISION, hash: PROFILE_HASH },
      assignments: [
        {
          assignmentId: ASSIGNMENT_ID,
          eligible: true,
          purpose: "article",
          question: QUESTION,
          changeLed: true,
          topicIdentity: TOPIC_IDENTITY,
          companion: { status: "present", digest: COMPANION_DIGEST },
          contextExpiry: CONTEXT_EXPIRY,
          target: null,
          manifestId: "",
          coverage: {
            snapshotId: COVERAGE_SNAPSHOT_ID,
            revision: COVERAGE_REVISION,
            scope: { tenantId: TENANT, siteId: SITE },
            complete: true,
            observedAt: COVERAGE_OBSERVED,
            expiresAt: COVERAGE_EXPIRES,
            items: [
              {
                canonicalId: CANONICAL_ID,
                revision: "r3",
                topicIdentity: TOPIC_IDENTITY,
                facts: [{ key: FINDING_KEY, value: FINDING_VALUE, scope: "", qualification: "" }],
                aliases: [],
                locales: ["en"],
                adapters: [],
              },
            ],
          },
        },
      ],
    });
    expect(JSON.parse(JSON.stringify(lookup))).toEqual(lookup);
    expect(lookup?.assignments[0]?.coverage).not.toHaveProperty("topicIdentity");
    expect(calls).toEqual([
      { reader: "readAssignments", scope: { tenantId: TENANT, runId: INDEPENDENT_RUN_ID } },
      { reader: "readConfirmedProfile", scope: { tenantId: TENANT, siteId: SITE } },
      {
        reader: "readProviderReadReceipt",
        scope: { tenantId: TENANT, siteId: SITE, runId: INDEPENDENT_RUN_ID },
      },
      {
        reader: "readCoverage",
        scope: { tenantId: TENANT, siteId: SITE, topicIdentity: TOPIC_IDENTITY },
      },
    ]);
    expect(JSON.stringify(lookup)).not.toContain("envelopeDigest");
    expect(JSON.stringify(lookup)).not.toContain("handoff");
  });

  it("returns null without further reads when no assignment is eligible, and never picks latest/first", async () => {
    for (const assignments of [
      [],
      null,
      [baseAssignment({ eligible: false })],
      [
        baseAssignment({ assignmentId: "post_api_fixture_a", eligible: false }),
        baseAssignment({ assignmentId: "post_api_fixture_b", eligible: false }),
      ],
    ]) {
      const { reads, calls } = syntheticReads({ assignments });
      await expect(
        createPlatformResearchAssessmentLookup(reads)(TENANT, INDEPENDENT_RUN_ID),
      ).resolves.toBeNull();
      expect(calls).toEqual([
        { reader: "readAssignments", scope: { tenantId: TENANT, runId: INDEPENDENT_RUN_ID } },
      ]);
    }

    const { reads, calls } = syntheticReads({
      assignments: [
        baseAssignment({ assignmentId: "post_api_fixture_older", eligible: false }),
        baseAssignment({ assignmentId: "post_api_fixture_eligible", eligible: true }),
        baseAssignment({ assignmentId: "post_api_fixture_newer", eligible: false }),
      ],
      receipt: baseReceipt({ assignmentId: "post_api_fixture_eligible" }),
    });
    const lookup = await createPlatformResearchAssessmentLookup(reads)(
      TENANT,
      INDEPENDENT_RUN_ID,
    );
    expect(lookup?.assignments).toHaveLength(1);
    expect(lookup?.assignments[0]?.assignmentId).toBe("post_api_fixture_eligible");
    expect(calls).toHaveLength(4);
  });

  it("rejects ambiguous eligible assignments without reading profile, coverage or receipt", async () => {
    const { reads, calls } = syntheticReads({
      assignments: [
        baseAssignment({ assignmentId: "post_api_fixture_a", eligible: true }),
        baseAssignment({ assignmentId: "post_api_fixture_b", eligible: true }),
      ],
    });
    await expect(
      createPlatformResearchAssessmentLookup(reads)(TENANT, INDEPENDENT_RUN_ID),
    ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);
    expect(calls.map((call) => call.reader)).toEqual(["readAssignments"]);
  });

  it("maps missing companion and valid target pins, and requires all four reads", async () => {
    const { reads } = syntheticReads({
      assignments: [
        baseAssignment({
          target: { canonicalId: CANONICAL_ID, revision: "r3" },
          manifestId: "manifest_1",
        }),
      ],
      receipt: baseReceipt({ companion: { status: "missing", digest: null } }),
      coverage: null,
    });
    await expect(
      createPlatformResearchAssessmentLookup(reads)(TENANT, INDEPENDENT_RUN_ID),
    ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

    const { reads: missingReads } = syntheticReads({
      assignments: [
        baseAssignment({
          target: { canonicalId: CANONICAL_ID, revision: "r3" },
          manifestId: "manifest_1",
        }),
      ],
      receipt: baseReceipt({ companion: { status: "missing", digest: null } }),
    });
    const lookup = await createPlatformResearchAssessmentLookup(missingReads)(
      TENANT,
      INDEPENDENT_RUN_ID,
    );
    expect(lookup?.assignments[0]).toMatchObject({
      companion: { status: "missing", digest: null },
      target: { canonicalId: CANONICAL_ID, revision: "r3" },
      manifestId: "manifest_1",
    });

    expect(() =>
      createPlatformResearchAssessmentLookup({} as PlatformResearchAssessmentReads),
    ).toThrow(TypeError);
  });

  it("fails closed on tenant, site, profile, question, companion, target and coverage drift", async () => {
    const secret = "SECRET-LOOKUP-DRIFT-VALUE";
    const cases: Array<{ label: string; overrides: Parameters<typeof syntheticReads>[0] }> = [
      {
        label: "assignment tenant drift",
        overrides: { assignments: [rawAssignment({ tenantId: OTHER_TENANT })] },
      },
      {
        label: "assignment run drift",
        overrides: { assignments: [rawAssignment({ runId: "run_api_fixture_other" })] },
      },
      {
        label: "assignment site drift across records",
        overrides: {
          assignments: [
            baseAssignment(),
            baseAssignment({ assignmentId: "post_other_site", siteId: "s_other_site", eligible: false }),
          ],
        },
      },
      {
        label: "assignment purpose not an Editorial deliverable",
        overrides: { assignments: [rawAssignment({ purpose: "market" })] },
      },
      {
        label: "blank assignment question",
        overrides: { assignments: [rawAssignment({ question: "   " })] },
      },
      {
        label: "missing confirmed profile",
        overrides: { profile: null },
      },
      {
        label: "profile tenant drift",
        overrides: { profile: baseProfile({ tenantId: OTHER_TENANT }) },
      },
      {
        label: "profile site drift",
        overrides: { profile: baseProfile({ siteId: "s_other_site" }) },
      },
      {
        label: "profile not confirmed",
        overrides: { profile: baseProfile({ confirmed: false }) },
      },
      {
        label: "profile revision drift",
        overrides: { profile: baseProfile({ revision: PROFILE_REVISION + 1 }) },
      },
      {
        label: "profile hash drift",
        overrides: {
          profile: baseProfile({
            hash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          }),
        },
      },
      {
        label: "missing stored provider receipt",
        overrides: { receipt: null },
      },
      {
        label: "receipt tenant drift",
        overrides: { receipt: baseReceipt({ tenantId: OTHER_TENANT }) },
      },
      {
        label: "receipt site drift",
        overrides: { receipt: baseReceipt({ siteId: "s_other_site" }) },
      },
      {
        label: "receipt run drift",
        overrides: { receipt: baseReceipt({ runId: "run_api_fixture_other" }) },
      },
      {
        label: "receipt assignment drift",
        overrides: { receipt: baseReceipt({ assignmentId: "post_api_fixture_other" }) },
      },
      {
        label: "receipt question drift",
        overrides: { receipt: baseReceipt({ question: `${QUESTION} ${secret}` }) },
      },
      {
        label: "receipt profile revision drift",
        overrides: { receipt: baseReceipt({ profileRevision: PROFILE_REVISION + 1 }) },
      },
      {
        label: "receipt profile hash drift",
        overrides: {
          receipt: baseReceipt({
            profileHash:
              "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          }),
        },
      },
      {
        label: "present companion with null digest",
        overrides: {
          receipt: rawReceipt({
            companion: { status: "present", digest: null },
          }),
        },
      },
      {
        label: "missing companion with digest",
        overrides: {
          receipt: rawReceipt({
            companion: { status: "missing", digest: COMPANION_DIGEST },
          }),
        },
      },
      {
        label: "coverage tenant drift",
        overrides: { coverage: baseCoverage({ tenantId: OTHER_TENANT }) },
      },
      {
        label: "coverage site drift",
        overrides: { coverage: baseCoverage({ siteId: "s_other_site" }) },
      },
      {
        label: "coverage window reversed",
        overrides: {
          coverage: baseCoverage({
            observedAt: COVERAGE_EXPIRES,
            expiresAt: COVERAGE_OBSERVED,
          }),
        },
      },
      {
        label: "coverage invalid timestamp",
        overrides: { coverage: rawCoverage({ observedAt: `${secret}-not-a-time` }) },
      },
      {
        label: "coverage blank fact key",
        overrides: {
          coverage: baseCoverage({
            items: [
              {
                canonicalId: CANONICAL_ID,
                revision: "r3",
                topicIdentity: TOPIC_IDENTITY,
                facts: [{ key: " ", value: FINDING_VALUE }],
              },
            ],
          }),
        },
      },
      {
        label: "replacement profile with same revision and hash",
        overrides: { profile: baseProfile({ id: "p_replacement_desk" }) },
      },
      {
        label: "assignment missing profileId pin",
        overrides: { assignments: [withoutKey(baseAssignment(), "profileId")] },
      },
      {
        label: "coverage topic drift with same site and empty complete snapshot",
        overrides: {
          coverage: baseCoverage({
            topicIdentity: "cinderport:other-topic:2027",
            complete: true,
            items: [],
          }),
        },
      },
      {
        label: "coverage missing stored topicIdentity pin",
        overrides: { coverage: withoutKey(baseCoverage(), "topicIdentity") },
      },
      {
        label: "target revision drift against coverage",
        overrides: {
          assignments: [
            baseAssignment({ target: { canonicalId: CANONICAL_ID, revision: "r9" } }),
          ],
        },
      },
      {
        label: "target pin without coverage",
        overrides: {
          assignments: [
            baseAssignment({ target: { canonicalId: CANONICAL_ID, revision: "r3" } }),
          ],
          coverage: null,
        },
      },
      {
        label: "lookup argument invalid",
        overrides: {},
      },
    ];

    for (const variant of cases) {
      const { reads, calls } = syntheticReads(variant.overrides);
      const lookup = createPlatformResearchAssessmentLookup(reads);
      const invalidArguments = variant.label === "lookup argument invalid";
      const expectation = invalidArguments
        ? lookup("bad tenant!", INDEPENDENT_RUN_ID)
        : lookup(TENANT, INDEPENDENT_RUN_ID);
      await expect(expectation, variant.label).rejects.toBeInstanceOf(
        ResearchAssessmentLookupUnavailable,
      );
      try {
        await expectation;
      } catch (error) {
        expect(String(error), variant.label).not.toContain(secret);
      }
      if (invalidArguments) expect(calls).toEqual([]);
    }

    const outage = syntheticReads({
      errors: { readProviderReadReceipt: new Error(secret) },
    });
    await expect(
      createPlatformResearchAssessmentLookup(outage.reads)(TENANT, INDEPENDENT_RUN_ID),
    ).rejects.toMatchObject({ message: "Research assessment lookup is unavailable." });
    expect(outage.calls.map((call) => call.reader)).toEqual([
      "readAssignments",
      "readConfirmedProfile",
      "readProviderReadReceipt",
    ]);
  });
});

describeCrossRepo(
  "Platform Editorial research assessment lookup producer (cross-repo FastAPI TestClient bridge)",
  () => {
    it("feeds TS lookup JSON through Editorial's real resolver for fresh and expired coverage with no extra research GETs", async () => {
      const checkout = requireEditorialCheckout();
      const fixture = loadFixture();
      assertFixturePins(fixture);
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
      expect(read.handoff.envelopeDigest).toBe(COMPANION_DIGEST);
      expect(read.result.envelopeDigest).toBe(COMPANION_DIGEST);
      expect(read.result.legacyDigest).toBe(LEGACY_DIGEST);
      expect(read.result.profile).toEqual({ revision: PROFILE_REVISION, hash: PROFILE_HASH });
      expect(read.result.question).toBe(QUESTION);
      expect(read.result.findings[0]).toMatchObject({
        findingId: FINDING_KEY,
        statement: FINDING_VALUE,
      });

      const { reads, calls } = syntheticReads();
      const lookupHandler = createResearchAssessmentLookupServiceHandler({
        producer: createPlatformResearchAssessmentLookup(reads),
        serviceToken: LOOKUP_SERVICE_TOKEN,
      });
      const lookupResponse = await lookupHandler(
        new Request(`${LOOKUP_SERVICE_BASE_URL}${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${LOOKUP_SERVICE_TOKEN}`,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({ tenantId: TENANT, runId: fixture.runId }),
        }),
      );
      expect(lookupResponse.status).toBe(200);
      expect(lookupResponse.headers.get("cache-control")).toContain("no-store");
      const lookup = JSON.parse(
        await lookupResponse.text(),
      ) as ResearchAssessmentLookupResponse | null;
      expect(lookup).not.toBeNull();
      if (!lookup) return;
      expect(lookup.assignments[0]?.coverage).toMatchObject({
        observedAt: COVERAGE_OBSERVED,
        expiresAt: COVERAGE_EXPIRES,
        complete: true,
      });
      expect(calls.map((call) => call.reader)).toEqual([
        "readAssignments",
        "readConfirmedProfile",
        "readProviderReadReceipt",
        "readCoverage",
      ]);

      const fresh = await postWithLookup({
        checkout,
        fixture,
        handoff: read.handoff,
        lookup,
        clock: FRESH_NOW,
        timeline,
      });
      expect(fresh.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "skip",
          reason: "skip_coverage_current",
        },
      });
      expect(fresh.bridgeResponses[0]!.status).toBe(200);
      expect(fresh.bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, fixture.runId]]);

      const expired = await postWithLookup({
        checkout,
        fixture,
        handoff: read.handoff,
        lookup,
        clock: EXPIRED_NOW,
        timeline,
      });
      expect(expired.result).toEqual({
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId: TENANT,
          runId: fixture.runId,
          decision: "needs_reporting",
          reason: "unknown_coverage",
        },
      });
      expect(expired.bridgeResponses[0]!.status).toBe(200);
      expect(expired.bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, fixture.runId]]);

      expect(providerRequests).toHaveLength(2);
      expect(providerRequests.every((request) => request.method === "GET")).toBe(true);
      expect(
        providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
      ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
      for (const flow of [fresh, expired]) {
        expect(flow.editorialRequests).toHaveLength(1);
        const request = flow.editorialRequests[0]!;
        expect(request.method).toBe("POST");
        expect(request.url.toString()).toBe(`${EDITORIAL_BASE_URL}/v1/research-assessments`);
        expect(request.authorization).toBe(`Bearer ${EDITORIAL_WRITE_TOKEN}`);
        expect(request.redirect).toBe("error");
        expect(request.cache).toBe("no-store");
        expect(request.hasSignal).toBe(true);
        const body = expectRequestContract(request, {
          tenantId: TENANT,
          runId: fixture.runId,
        });
        expect(body).not.toHaveProperty("coverage");
        expect(body).not.toHaveProperty("profile");
        expect(body).not.toHaveProperty("lookup");
        expect(body.handoff).toEqual(read.handoff);
      }
      expect(fresh.editorialRequests[0]!.body).toBe(expired.editorialRequests[0]!.body);
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
      ]);
    }, 300_000);

    it("rejects ambiguity, tenant drift and profile drift without extra research GETs", async () => {
      const checkout = requireEditorialCheckout();
      const fixture = loadFixture();
      assertFixturePins(fixture);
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
      expect(read.handoff).toEqual(handoffFor(fixture));

      const ambiguous = syntheticReads({
        assignments: [
          baseAssignment({ assignmentId: "post_api_fixture_a" }),
          baseAssignment({ assignmentId: "post_api_fixture_b" }),
        ],
      });
      await expect(
        createPlatformResearchAssessmentLookup(ambiguous.reads)(TENANT, fixture.runId),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);
      expect(ambiguous.calls.map((call) => call.reader)).toEqual(["readAssignments"]);

      const tenantDrift = syntheticReads({
        profile: baseProfile({ tenantId: OTHER_TENANT }),
      });
      await expect(
        createPlatformResearchAssessmentLookup(tenantDrift.reads)(TENANT, fixture.runId),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

      const assignmentTenantDrift = syntheticReads({
        assignments: [baseAssignment({ tenantId: OTHER_TENANT })],
      });
      await expect(
        createPlatformResearchAssessmentLookup(assignmentTenantDrift.reads)(
          TENANT,
          fixture.runId,
        ),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

      for (const profile of [
        baseProfile({ revision: PROFILE_REVISION + 1 }),
        baseProfile({ confirmed: false }),
        baseProfile({
          hash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        }),
      ]) {
        const profileDrift = syntheticReads({ profile });
        await expect(
          createPlatformResearchAssessmentLookup(profileDrift.reads)(TENANT, fixture.runId),
        ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);
      }

      const replacementProfile = syntheticReads({
        profile: baseProfile({ id: "p_replacement_desk" }),
      });
      await expect(
        createPlatformResearchAssessmentLookup(replacementProfile.reads)(TENANT, fixture.runId),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

      const wrongSameSiteEmptyTopic = syntheticReads({
        coverage: baseCoverage({
          topicIdentity: "cinderport:other-topic:2027",
          complete: true,
          items: [],
        }),
      });
      await expect(
        createPlatformResearchAssessmentLookup(wrongSameSiteEmptyTopic.reads)(
          TENANT,
          fixture.runId,
        ),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

      for (const missingPin of [
        syntheticReads({ assignments: [withoutKey(baseAssignment(), "profileId")] }),
        syntheticReads({ coverage: withoutKey(baseCoverage(), "topicIdentity") }),
      ]) {
        await expect(
          createPlatformResearchAssessmentLookup(missingPin.reads)(TENANT, fixture.runId),
        ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);
      }

      const receiptDrift = syntheticReads({
        receipt: baseReceipt({ question: "A different question entirely?" }),
      });
      await expect(
        createPlatformResearchAssessmentLookup(receiptDrift.reads)(TENANT, fixture.runId),
      ).rejects.toBeInstanceOf(ResearchAssessmentLookupUnavailable);

      expect(providerRequests).toHaveLength(2);
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
      ]);

      // Deliberately construct malformed/foreign lookup JSON outside Platform's service handler
      // to prove Editorial's resolver independently rejects it with a generic 503.
      const { reads } = syntheticReads();
      const lookup = await createPlatformResearchAssessmentLookup(reads)(TENANT, fixture.runId);
      expect(lookup).not.toBeNull();
      if (!lookup) return;

      const ambiguousLookup = {
        ...structuredClone(lookup),
        assignments: [
          lookup.assignments[0]!,
          { ...structuredClone(lookup.assignments[0]!), assignmentId: "post_api_fixture_b" },
        ],
      };
      const ambiguousFlow = await postWithLookup({
        checkout,
        fixture,
        handoff: read.handoff,
        lookup: ambiguousLookup,
        clock: FRESH_NOW,
        timeline,
      });
      expect(ambiguousFlow.result).toEqual({
        state: "unavailable",
        code: "editorial_unavailable",
        detail: "Editorial's research assessment is unavailable.",
      });
      expect(ambiguousFlow.bridgeResponses[0]!.status).toBe(503);
      expect(ambiguousFlow.bridgeResponses[0]!.resolver_calls).toEqual([
        [TENANT, fixture.runId],
      ]);

      const tenantLookup = { ...structuredClone(lookup), tenantId: OTHER_TENANT };
      const tenantFlow = await postWithLookup({
        checkout,
        fixture,
        handoff: read.handoff,
        lookup: tenantLookup,
        clock: FRESH_NOW,
        timeline,
      });
      expect(tenantFlow.result).toEqual({
        state: "unavailable",
        code: "editorial_unavailable",
        detail: "Editorial's research assessment is unavailable.",
      });
      expect(tenantFlow.bridgeResponses[0]!.status).toBe(503);
      expect(tenantFlow.bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, fixture.runId]]);

      const lookupErrorFlow = await postWithLookup({
        checkout,
        fixture,
        handoff: read.handoff,
        lookup,
        clock: FRESH_NOW,
        timeline,
        lookupOptions: { lookupError: "SECRET-LOOKUP-OUTAGE" },
      });
      expect(lookupErrorFlow.result).toEqual({
        state: "unavailable",
        code: "editorial_unavailable",
        detail: "Editorial's research assessment is unavailable.",
      });
      expect(JSON.stringify(lookupErrorFlow.result)).not.toContain("SECRET-LOOKUP-OUTAGE");
      expect(lookupErrorFlow.bridgeResponses[0]!.status).toBe(503);

      expect(providerRequests).toHaveLength(2);
      expect(
        providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
      ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
        "editorial:POST:/v1/research-assessments",
      ]);
    }, 300_000);
  },
);
