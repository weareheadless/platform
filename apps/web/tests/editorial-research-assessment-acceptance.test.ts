import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  dispatchContentJob,
  isContentJobMessage,
  listContentJobs,
  readContentJob,
  readContentJobRun,
  readContentJobRunForCustomer,
  recoverExpiredExecutions,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import {
  HttpEditorialResearchAssessmentClient,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  type EditorialResearchAssessmentResult,
} from "@/lib/editorial-research-assessment-client";
import {
  createPlatformResearchAssessmentLookup,
  RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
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
import {
  createIsolatedExecutionAssignmentStore,
  type IsolatedExecutionAssignmentStore,
  type IsolatedExecutionBindingScope,
} from "./helpers/editorial_research_assessment_binding_store";
import {
  consumeResearchAssessment,
  ISOLATED_ASSESSING_STAGE,
  ISOLATED_ASSESSMENT_STAGE,
  ISOLATED_RECONCILIATION_REASON_CODE,
  ISOLATED_RECONCILIATION_REASON_DETAIL,
  ISOLATED_RECONCILIATION_STAGE,
  type IsolatedEditorialAssessmentBoundary,
} from "./helpers/editorial_research_assessment_consumer";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Isolated offline acceptance rehearsal for Platform Jobs -> Editorial research assessment.
 *
 * This test owns a disposable migrated D1 database and a captured queue send only: it never
 * calls the Worker, Cloudflare Queue, `contentJobQueue()`, or a live service. The real Platform
 * primitives used are content-job create, manual claim, dispatch/queue-message shape, scoped job
 * readback, the validated two-GET market-intelligence client, the trusted lookup producer, the
 * authenticated Editorial assessment client, and Editorial's real FastAPI router through the
 * existing stdio bridge. The only simulated parts are the captured queue delivery, the test-only
 * isolated consumer/persist boundary, the fixture fetch doubles and the isolated lookup readers.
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
const PROFILE_ID = "p_cinderport_desk";
const PROFILE_REVISION = 4;
const PROFILE_HASH = "sha256:a1c07953f5df8cab7a662e75146056db112353fd48c48898be85f3ef4ed427d9";
const ASSIGNMENT_ID = "post_api_fixture_independent";
const TOPIC_IDENTITY = "cinderport:inner-harbour-berthing-fees:2027";
const QUESTION =
  "What changed in Cinderport inner harbour commercial berthing fees for independent cargo barge operators from May 2027, and what should they budget for?";
const COMPANION_DIGEST = "sha256:e9aa95c17b600100f8f0cde781b637cba524f961ba61861d509048d0793f157c";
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
const NOW_MS = Date.parse(FRESH_NOW);
const LEASE_EXPIRED_NOW_MS = NOW_MS + 11 * 60_000;
const RECOVERY_NOW_MS = LEASE_EXPIRED_NOW_MS + 30_000;
const EXPECTED_REASON_CODE = "research_assessment_skip";
const EXPECTED_REASON_DETAIL =
  "Editorial research assessment recommends skip (skip_coverage_current). No generation, approval or delivery was attempted.";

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
type CapturedLookupServiceRequest = {
  method: string;
  path: string;
  authorization: string | null;
  accept: string | null;
  contentType: string | null;
  body: string;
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

function syntheticReads(): { reads: PlatformResearchAssessmentReads; calls: ReadCall[] } {
  const calls: ReadCall[] = [];
  const reads: PlatformResearchAssessmentReads = {
    readAssignments: async (scope) => {
      calls.push({ reader: "readAssignments", scope });
      return [baseAssignment()];
    },
    readConfirmedProfile: async (scope) => {
      calls.push({ reader: "readConfirmedProfile", scope });
      return baseProfile();
    },
    readProviderReadReceipt: async (scope) => {
      calls.push({ reader: "readProviderReadReceipt", scope });
      return baseReceipt();
    },
    readCoverage: async (scope) => {
      calls.push({ reader: "readCoverage", scope });
      return baseCoverage();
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

function runLookupBridge(
  checkout: string,
  request: { method: string; path: string; headers: Record<string, string>; body: string },
  lookup: unknown,
): BridgeAssessmentResponse {
  const env = {
    PATH: process.env.PATH ?? "",
    PYTHONPATH: "src",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
  } as unknown as NodeJS.ProcessEnv;
  const payload = {
    operation: "research_assessment",
    mode: "platform_lookup",
    request,
    lookup,
    clock: FRESH_NOW,
    tenant: TENANT,
    other_tenant: OTHER_TENANT,
  };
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

function createBridgeBoundary(input: {
  checkout: string;
  timeline: string[];
  editorialRequests: CapturedEditorialRequest[];
  bridgeResponses: BridgeAssessmentResponse[];
  bridgeLookups: ResearchAssessmentLookupResponse[];
  lookupHandler: ReturnType<typeof createResearchAssessmentLookupServiceHandler>;
  lookupServiceRequests: CapturedLookupServiceRequest[];
}): IsolatedEditorialAssessmentBoundary {
  return {
    async assess({ tenantId, runId, handoff }) {
      // The test bridge independently calls Platform's unregistered authenticated lookup service
      // with the assessment scope; no lookup comes from the consumer, handoff or POST body.
      const lookupBody = JSON.stringify({ tenantId, runId });
      const lookupRequest = new Request(
        `${LOOKUP_SERVICE_BASE_URL}${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${LOOKUP_SERVICE_TOKEN}`,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: lookupBody,
        },
      );
      input.lookupServiceRequests.push({
        method: lookupRequest.method,
        path: new URL(lookupRequest.url).pathname,
        authorization: lookupRequest.headers.get("authorization"),
        accept: lookupRequest.headers.get("accept"),
        contentType: lookupRequest.headers.get("content-type"),
        body: lookupBody,
      });
      const lookupResponse = await input.lookupHandler(lookupRequest);
      if (lookupResponse.status !== 200) {
        throw new Error("platform research assessment lookup unavailable");
      }
      const lookup = JSON.parse(
        await lookupResponse.text(),
      ) as ResearchAssessmentLookupResponse | null;
      if (!lookup) throw new Error("platform research assessment lookup unavailable");
      input.bridgeLookups.push(lookup);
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
        input.editorialRequests.push({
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
          lookup,
        );
        input.bridgeResponses.push(bridge);
        return new Response(JSON.stringify(bridge.body ?? null), {
          status: bridge.status,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      const client = new HttpEditorialResearchAssessmentClient({
        settings: async () => ({ baseUrl: EDITORIAL_BASE_URL, token: EDITORIAL_WRITE_TOKEN }),
        fetch: fetchImpl,
        timeoutMs: 1000,
      });
      return client.assess({ tenantId, runId, handoff });
    },
  };
}

async function createDispatchedJob(
  database: ReturnType<typeof testDatabase>["database"],
  requestId: string,
) {
  const sent: ContentJobMessage[] = [];
  const job = await createContentJob(
    database,
    {
      customerId: TENANT,
      contentKind: "article",
      instruction: QUESTION,
      subject: "Cinderport inner harbour berthing fees",
      locales: ["en"],
      destinationRef: SITE,
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "fixture-owner",
    },
    NOW_MS,
  );
  const claimed = await claimManualOccurrence(database, TENANT, job.id, {
    requestId,
    now: NOW_MS,
  });
  expect(claimed?.created).toBe(true);
  if (!claimed) throw new Error("manual claim did not create an execution");
  const dispatched = await dispatchContentJob(
    database,
    claimed.run,
    claimed.run.leaseOwner ?? "",
    async (message) => {
      sent.push(message);
    },
    NOW_MS,
  );
  expect(dispatched).toBe("queued");
  expect(sent).toHaveLength(1);
  const message = sent[0]!;
  expect(isContentJobMessage(message)).toBe(true);
  expect(message).toEqual({
    kind: "content-job",
    version: 1,
    executionId: claimed.run.id,
    definitionRevision: claimed.run.definitionRevision,
    leaseOwner: claimed.run.leaseOwner,
  });
  return {
    job,
    run: claimed.run,
    message,
    link: `/c/${TENANT}/jobs/${job.id}`,
    sent,
  };
}

type DispatchedJob = Awaited<ReturnType<typeof createDispatchedJob>>;

/**
 * Build a fresh test-only trusted binding store for the dispatched execution. Each variant starts
 * from the checked-in expected assignment and pins the mutable scope independently.
 */
function bindingStoreFor(
  created: DispatchedJob,
  fixture: Fixture,
  options: {
    identity?: Partial<MarketIntelligenceExpectedAssignment["identity"]>;
    scope?: Partial<IsolatedExecutionBindingScope>;
  } = {},
): IsolatedExecutionAssignmentStore {
  const expectedAssignment = expectedFor(fixture);
  expectedAssignment.identity = { ...expectedAssignment.identity, ...options.identity };
  const scope: IsolatedExecutionBindingScope = {
    customerId: TENANT,
    jobId: created.job.id,
    executionId: created.run.id,
    definitionRevision: created.run.definitionRevision,
    siteId: SITE,
    providerRunId: INDEPENDENT_RUN_ID,
    originalLeaseOwner: created.run.leaseOwner ?? "",
    originalAttempt: created.run.attempt,
    ...options.scope,
  };
  return createIsolatedExecutionAssignmentStore([{ scope, expectedAssignment }]);
}

function countingBoundary(timeline: string[], counter: { calls: number }): IsolatedEditorialAssessmentBoundary {
  return {
    async assess(input) {
      const { tenantId, runId, handoff } = input;
      counter.calls += 1;
      timeline.push("editorial:stub:assess");
      expect(Object.keys(input).sort()).toEqual(["handoff", "runId", "tenantId"]);
      expect(handoff.schemaVersion).toBe("platform-market-intelligence-handoff/1");
      return {
        state: "assessed",
        assessment: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          tenantId,
          runId,
          decision: "skip",
          reason: "skip_coverage_current",
        },
      };
    },
  };
}

function expectNoServiceCalls(input: {
  timeline: string[];
  providerRequests: CapturedProviderRequest[];
  editorialRequests: CapturedEditorialRequest[];
  bridgeResponses: BridgeAssessmentResponse[];
  lookupCalls: ReadCall[];
  boundaryCalls: number;
}): void {
  expect(input.timeline).toEqual([]);
  expect(input.providerRequests).toEqual([]);
  expect(input.editorialRequests).toEqual([]);
  expect(input.bridgeResponses).toEqual([]);
  expect(input.lookupCalls).toEqual([]);
  expect(input.boundaryCalls).toBe(0);
}

function expectNoDraftApprovalOrDelivery(run: ContentJobRun): void {
  expect(run.assessment).toBeNull();
  expect(run.editorialEvidenceJson).toBeNull();
  expect(run.editorialPostId).toBeNull();
  expect(run.artifactHash).toBeNull();
  expect(run.localeOutputsJson).toBeNull();
  expect(run.providerManifestId).toBeNull();
  expect(run.providerManifestHash).toBeNull();
  expect(run.providerManifestItemCount).toBeNull();
  expect(run.providerGapsJson).toBeNull();
  expect(run.submissionTenant).toBeNull();
  expect(run.submissionDigest).toBeNull();
  expect(run.approvalHash).toBeNull();
  expect(run.approvalActor).toBeNull();
  expect(run.deliveryOperationKey).toBeNull();
  expect(run.externalEntryId).toBeNull();
  expect(run.externalRevision).toBeNull();
  expect(run.deliveryReceipt).toBeNull();
}

describe("test-only isolated assessment consumer fence", () => {
  it("rejects execution, customer, revision, lease and trusted binding mismatches before any service or row change", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, "s_other_site");
    const created = await createDispatchedJob(database, "fence-request");
    const fixture = loadFixture();
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const lookupCalls: ReadCall[] = [];
    const boundaryCounter = { calls: 0 };
    const boundary = countingBoundary(timeline, boundaryCounter);

    let currentNow = NOW_MS;
    const baseInput = {
      database,
      customerId: TENANT,
      message: created.message,
      now: () => currentNow,
      provider,
      assignments: bindingStoreFor(created, fixture),
      editorial: boundary,
    };

    const rejections: Array<{ label: string; input: typeof baseInput; expected: string }> = [
      {
        label: "unknown execution",
        input: {
          ...baseInput,
          message: { ...created.message, executionId: "run_missing" },
        },
        expected: "execution_missing",
      },
      {
        label: "wrong customer",
        input: { ...baseInput, customerId: OTHER_TENANT },
        expected: "customer_mismatch",
      },
      {
        label: "stale definition revision",
        input: {
          ...baseInput,
          message: {
            ...created.message,
            definitionRevision: created.message.definitionRevision - 1,
          },
        },
        expected: "revision_mismatch",
      },
      {
        label: "stale lease owner",
        input: {
          ...baseInput,
          message: { ...created.message, leaseOwner: "other-lease-owner" },
        },
        expected: "lease_mismatch",
      },
      {
        label: "expired lease",
        input: { ...baseInput, now: () => LEASE_EXPIRED_NOW_MS },
        expected: "lease_expired",
      },
      {
        label: "missing trusted execution binding",
        input: {
          ...baseInput,
          assignments: createIsolatedExecutionAssignmentStore([]),
        },
        expected: "binding_missing",
      },
      {
        label: "substituted binding tenant",
        input: {
          ...baseInput,
          assignments: bindingStoreFor(created, fixture, {
            identity: { tenantId: OTHER_TENANT },
          }),
        },
        expected: "binding_mismatch",
      },
      {
        label: "substituted binding site",
        input: {
          ...baseInput,
          assignments: bindingStoreFor(created, fixture, {
            identity: { siteId: "s_other_site" },
          }),
        },
        expected: "binding_mismatch",
      },
      {
        label: "substituted binding provider run",
        input: {
          ...baseInput,
          assignments: bindingStoreFor(created, fixture, {
            identity: { runId: "run_substituted" },
          }),
        },
        expected: "binding_mismatch",
      },
    ];
    for (const variant of rejections) {
      await expect(consumeResearchAssessment(variant.input), variant.label).resolves.toEqual({
        state: "rejected",
        reason: variant.expected,
      });
      expectNoServiceCalls({
        timeline,
        providerRequests,
        editorialRequests: [],
        bridgeResponses: [],
        lookupCalls,
        boundaryCalls: boundaryCounter.calls,
      });
      const untouched = await readContentJobRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.run.id,
      );
      expect(untouched).toMatchObject({
        outcome: "running",
        stage: "claimed",
        leaseOwner: created.run.leaseOwner,
        leaseExpiresAt: created.run.leaseExpiresAt,
        reasonCode: null,
        reasonDetail: null,
        finishedAt: null,
      });
    }

    const contested = await consumeResearchAssessment({
      ...baseInput,
      beforePersist: async () => {
        await database
          .prepare("UPDATE content_job_runs SET lease_owner = ?1 WHERE id = ?2")
          .bind("replacement-lease-owner", created.run.id)
          .run();
      },
    });
    expect(contested).toEqual({ state: "rejected", reason: "fence_lost" });
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    const afterContest = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(afterContest).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      leaseOwner: "replacement-lease-owner",
      reasonCode: null,
      reasonDetail: null,
      finishedAt: null,
    });
    expectNoDraftApprovalOrDelivery(afterContest!);
    expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
    expect(
      await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
    ).toBeNull();
  });

  it("atomically claims claimed -> assessing before service calls so a simultaneous same delivery makes zero extra calls", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, "s_other_site");
    const created = await createDispatchedJob(database, "concurrent-request");
    const fixture = loadFixture();
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const realProvider = providerClient(fetchImpl);
    const lookupCalls: ReadCall[] = [];
    const boundaryCounter = { calls: 0 };
    const boundary = countingBoundary(timeline, boundaryCounter);

    let providerCalls = 0;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const blockingProvider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial"> = {
      async readCompletedRunForEditorial(expected) {
        providerCalls += 1;
        if (providerCalls === 1) {
          signalEntered();
          await gate;
        }
        return realProvider.readCompletedRunForEditorial(expected);
      },
    };
    const baseInput = {
      database,
      customerId: TENANT,
      message: created.message,
      now: () => NOW_MS,
      provider: blockingProvider,
      assignments: bindingStoreFor(created, fixture),
      editorial: boundary,
    };

    const firstPromise = consumeResearchAssessment(baseInput);
    await entered;
    const whileBlocked = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(whileBlocked).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      leaseOwner: created.run.leaseOwner,
      leaseExpiresAt: created.run.leaseExpiresAt,
      reasonCode: null,
    });
    expect(providerCalls).toBe(1);
    expectNoServiceCalls({
      timeline,
      providerRequests,
      editorialRequests: [],
      bridgeResponses: [],
      lookupCalls,
      boundaryCalls: boundaryCounter.calls,
    });

    const simultaneous = await consumeResearchAssessment(baseInput);
    expect(simultaneous).toEqual({ state: "rejected", reason: "delivery_in_progress" });
    expect(providerCalls).toBe(1);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(0);
    expect(timeline).toEqual([]);
    expect(
      await readContentJobRunForCustomer(database, TENANT, created.job.id, created.run.id),
    ).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      attempt: 1,
      leaseOwner: created.run.leaseOwner,
      leaseExpiresAt: created.run.leaseExpiresAt,
      reasonCode: null,
    });

    releaseFirst();
    const held = await firstPromise;
    expect(held.state).toBe("held");
    if (held.state !== "held") return;
    expect(held.run).toMatchObject({
      id: created.run.id,
      outcome: "held",
      stage: ISOLATED_ASSESSMENT_STAGE,
      reasonCode: EXPECTED_REASON_CODE,
      finishedAt: isoInstant(NOW_MS),
    });
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);

    const duplicate = await consumeResearchAssessment(baseInput);
    expect(duplicate).toEqual({ state: "rejected", reason: "terminal" });
    expect(providerCalls).toBe(1);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);
  });

  it("expires the original lease during POST, leaves the run assessing for recovery, and never persists a recommendation", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, "s_other_site");
    const created = await createDispatchedJob(database, "expiry-request");
    const fixture = loadFixture();
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const lookupCalls: ReadCall[] = [];
    const boundaryCounter = { calls: 0 };
    const boundary = countingBoundary(timeline, boundaryCounter);

    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const now = (): number => {
      clockReads.push(currentNow);
      return currentNow;
    };
    const baseInput = {
      database,
      customerId: TENANT,
      message: created.message,
      now,
      provider,
      assignments: bindingStoreFor(created, fixture),
      editorial: boundary,
    };

    const expired = await consumeResearchAssessment({
      ...baseInput,
      beforePersist: () => {
        currentNow = LEASE_EXPIRED_NOW_MS;
      },
    });
    expect(expired).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);

    const afterExpiry = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(afterExpiry).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      leaseOwner: created.run.leaseOwner,
      leaseExpiresAt: created.run.leaseExpiresAt,
      reasonCode: null,
      reasonDetail: null,
      finishedAt: null,
      attempt: 1,
    });
    expectNoDraftApprovalOrDelivery(afterExpiry!);

    const recovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_NOW_MS);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.run).toMatchObject({
      id: created.run.id,
      jobId: created.job.id,
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      attempt: 2,
    });
    expect(recovered[0]!.leaseOwner).toMatch(/^recover:/);
    expect(recovered[0]!.run.leaseOwner).toBe(recovered[0]!.leaseOwner);
    expect(recovered[0]!.run.leaseOwner).not.toBe(created.run.leaseOwner);

    const replay = await consumeResearchAssessment(baseInput);
    expect(replay).toEqual({ state: "rejected", reason: "lease_mismatch" });
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS]);

    const afterReplay = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(afterReplay).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      leaseOwner: recovered[0]!.leaseOwner,
      attempt: 2,
      reasonCode: null,
      reasonDetail: null,
      finishedAt: null,
    });
    expectNoDraftApprovalOrDelivery(afterReplay!);
    expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
    expect(
      await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
    ).toBeNull();
  });
  it("terminalizes an authoritative fresh re-lease as reconciliation-required with zero new service calls and retry readback", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, "s_other_site");
    const created = await createDispatchedJob(database, "reconcile-request");
    const fixture = loadFixture();
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const lookupCalls: ReadCall[] = [];
    const boundaryCounter = { calls: 0 };
    const boundary = countingBoundary(timeline, boundaryCounter);

    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const now = (): number => {
      clockReads.push(currentNow);
      return currentNow;
    };
    const baseInput = {
      database,
      customerId: TENANT,
      message: created.message,
      now,
      provider,
      assignments: bindingStoreFor(created, fixture),
      editorial: boundary,
    };

    const expired = await consumeResearchAssessment({
      ...baseInput,
      beforePersist: () => {
        currentNow = LEASE_EXPIRED_NOW_MS;
      },
    });
    expect(expired).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);

    const recovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_NOW_MS);
    expect(recovered).toHaveLength(1);
    const recoveredLeaseOwner = recovered[0]!.leaseOwner;
    expect(recovered[0]!.run).toMatchObject({
      id: created.run.id,
      jobId: created.job.id,
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      attempt: 2,
    });
    expect(recoveredLeaseOwner).toMatch(/^recover:/);
    expect(recoveredLeaseOwner).not.toBe(created.run.leaseOwner);

    const recoveredSent: ContentJobMessage[] = [];
    expect(
      await dispatchContentJob(
        database,
        recovered[0]!.run,
        recoveredLeaseOwner,
        async (message) => {
          recoveredSent.push(message);
        },
        RECOVERY_NOW_MS,
      ),
    ).toBe("queued");
    expect(recoveredSent).toHaveLength(1);
    const recoveredMessage = recoveredSent[0]!;
    expect(isContentJobMessage(recoveredMessage)).toBe(true);
    expect(recoveredMessage).toEqual({
      kind: "content-job",
      version: 1,
      executionId: created.run.id,
      definitionRevision: created.run.definitionRevision,
      leaseOwner: recoveredLeaseOwner,
    });

    currentNow = RECOVERY_NOW_MS;
    const reconciled = await consumeResearchAssessment({
      ...baseInput,
      message: recoveredMessage,
    });
    expect(reconciled.state).toBe("reconciliation_required");
    if (reconciled.state !== "reconciliation_required") return;
    expect(reconciled.run).toMatchObject({
      id: created.run.id,
      jobId: created.job.id,
      outcome: "held",
      stage: ISOLATED_RECONCILIATION_STAGE,
      reasonCode: ISOLATED_RECONCILIATION_REASON_CODE,
      reasonDetail: ISOLATED_RECONCILIATION_REASON_DETAIL,
      finishedAt: isoInstant(RECOVERY_NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: 2,
    });
    expect(reconciled.run.reasonDetail).not.toContain(FINDING_VALUE);
    expectNoDraftApprovalOrDelivery(reconciled.run);
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS, RECOVERY_NOW_MS]);

    // Reconciliation never retries the POST or starts generation/delivery.
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);

    const stored = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(stored).toEqual(reconciled.run);
    const listed = await listContentJobs(database, { customerId: TENANT, limit: 10 });
    expect(listed.find((item) => item.id === created.job.id)).toMatchObject({
      latestOutcome: "held",
      latestStage: ISOLATED_RECONCILIATION_STAGE,
      latestReasonCode: ISOLATED_RECONCILIATION_REASON_CODE,
    });
    expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
    expect(
      await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
    ).toBeNull();

    // Retry deliveries only read back the terminal reconciliation; no new service calls or writes.
    const retry = await consumeResearchAssessment({ ...baseInput, message: recoveredMessage });
    expect(retry).toEqual({ state: "rejected", reason: "terminal" });
    const staleRetry = await consumeResearchAssessment(baseInput);
    expect(staleRetry).toEqual({ state: "rejected", reason: "terminal" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS, RECOVERY_NOW_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);
    expect(
      await readContentJobRunForCustomer(database, TENANT, created.job.id, created.run.id),
    ).toEqual(stored);
    expect(
      sqlite
        .prepare(
          "SELECT outcome, stage, reason_code, attempt, editorial_post_id, assessment, approval_hash, external_entry_id FROM content_job_runs",
        )
        .get(),
    ).toEqual({
      outcome: "held",
      stage: ISOLATED_RECONCILIATION_STAGE,
      reason_code: ISOLATED_RECONCILIATION_REASON_CODE,
      attempt: 2,
      editorial_post_id: null,
      assessment: null,
      approval_hash: null,
      external_entry_id: null,
    });
  });

  it("rejects a stale completion racing recovery and preserves the recovered assessing run", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, TENANT, SITE);
    seedTenant(sqlite, OTHER_TENANT, "s_other_site");
    const created = await createDispatchedJob(database, "race-request");
    const fixture = loadFixture();
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const lookupCalls: ReadCall[] = [];
    const boundaryCounter = { calls: 0 };
    const boundary = countingBoundary(timeline, boundaryCounter);

    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const now = (): number => {
      clockReads.push(currentNow);
      return currentNow;
    };
    const baseInput = {
      database,
      customerId: TENANT,
      message: created.message,
      now,
      provider,
      assignments: bindingStoreFor(created, fixture),
      editorial: boundary,
    };

    let recoveredRun: ContentJobRun | null = null;
    const raced = await consumeResearchAssessment({
      ...baseInput,
      beforePersist: async () => {
        currentNow = LEASE_EXPIRED_NOW_MS;
        const recovered = await recoverExpiredExecutions(database, LEASE_EXPIRED_NOW_MS);
        expect(recovered).toHaveLength(1);
        recoveredRun = recovered[0]!.run;
      },
    });
    expect(raced).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(recoveredRun).not.toBeNull();
    expect(recoveredRun!).toMatchObject({
      id: created.run.id,
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      attempt: 2,
    });
    expect(recoveredRun!.leaseOwner).toMatch(/^recover:/);
    expect(recoveredRun!.leaseOwner).not.toBe(created.run.leaseOwner);
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);

    const afterRace = await readContentJobRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(afterRace).toMatchObject({
      outcome: "running",
      stage: ISOLATED_ASSESSING_STAGE,
      attempt: 2,
      leaseOwner: recoveredRun!.leaseOwner,
      leaseExpiresAt: recoveredRun!.leaseExpiresAt,
      reasonCode: null,
      reasonDetail: null,
      finishedAt: null,
    });
    expectNoDraftApprovalOrDelivery(afterRace!);

    const staleWorker = await consumeResearchAssessment(baseInput);
    expect(staleWorker).toEqual({ state: "rejected", reason: "lease_mismatch" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_NOW_MS]);
    expect(providerRequests).toHaveLength(2);
    expect(lookupCalls).toHaveLength(0);
    expect(boundaryCounter.calls).toBe(1);
    expect(
      await readContentJobRunForCustomer(database, TENANT, created.job.id, created.run.id),
    ).toEqual(afterRace);
    expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
    expect(
      await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
    ).toBeNull();
  });
});

describeCrossRepo(
  "Platform Jobs -> Editorial research assessment isolated offline acceptance rehearsal",
  () => {
    it("shows the Jobs link immediately, fences deliveries, posts once through the real bridge, and persists a safe held recommendation", async () => {
      const checkout = requireEditorialCheckout();
      const { database, sqlite } = testDatabase();
      seedTenant(sqlite, TENANT, SITE);
      seedTenant(sqlite, OTHER_TENANT, "s_other_site");

      const created = await createDispatchedJob(database, "acceptance-request");
      const fixture = loadFixture();
      expect(created.link).toBe(`/c/${TENANT}/jobs/${created.job.id}`);
      expect(created.sent).toHaveLength(1);
      expect(await readContentJob(database, TENANT, created.job.id)).toMatchObject({
        id: created.job.id,
        customerId: TENANT,
        state: "active",
      });
      expect(
        await readContentJobRunForCustomer(database, TENANT, created.job.id, created.run.id),
      ).toMatchObject({
        id: created.run.id,
        outcome: "running",
        stage: "claimed",
        definitionRevision: 1,
        leaseOwner: created.run.leaseOwner,
      });
      const immediateList = await listContentJobs(database, {
        customerId: TENANT,
        limit: 10,
      });
      expect(immediateList.some((item) => item.id === created.job.id)).toBe(true);

      const timeline: string[] = [];
      const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
      const provider = providerClient(fetchImpl);
      const { reads, calls: lookupCalls } = syntheticReads();
      const lookupHandler = createResearchAssessmentLookupServiceHandler({
        producer: createPlatformResearchAssessmentLookup(reads),
        serviceToken: LOOKUP_SERVICE_TOKEN,
      });
      const lookupServiceRequests: CapturedLookupServiceRequest[] = [];
      const editorialRequests: CapturedEditorialRequest[] = [];
      const bridgeResponses: BridgeAssessmentResponse[] = [];
      const bridgeLookups: ResearchAssessmentLookupResponse[] = [];
      const boundary = createBridgeBoundary({
        checkout,
        timeline,
        editorialRequests,
        bridgeResponses,
        bridgeLookups,
        lookupHandler,
        lookupServiceRequests,
      });

      // The immediate link and claimed run exist before any provider, lookup or Editorial call.
      expectNoServiceCalls({
        timeline,
        providerRequests,
        editorialRequests,
        bridgeResponses,
        lookupCalls,
        boundaryCalls: bridgeLookups.length,
      });
      expect(lookupServiceRequests).toEqual([]);

      const baseInput = {
        database,
        customerId: TENANT,
        message: created.message,
        now: () => NOW_MS,
        provider,
        assignments: bindingStoreFor(created, fixture),
        editorial: boundary,
      };
      for (const [label, input, expected] of [
        [
          "wrong customer before delivery",
          { ...baseInput, customerId: OTHER_TENANT },
          "customer_mismatch",
        ],
        [
          "stale revision before delivery",
          {
            ...baseInput,
            message: {
              ...created.message,
              definitionRevision: created.message.definitionRevision - 1,
            },
          },
          "revision_mismatch",
        ],
        [
          "stale duplicate lease before delivery",
          {
            ...baseInput,
            message: { ...created.message, leaseOwner: "stale-lease-owner" },
          },
          "lease_mismatch",
        ],
        [
          "substituted binding tenant before delivery",
          {
            ...baseInput,
            assignments: bindingStoreFor(created, fixture, {
              identity: { tenantId: OTHER_TENANT },
            }),
          },
          "binding_mismatch",
        ],
        [
          "substituted binding site before delivery",
          {
            ...baseInput,
            assignments: bindingStoreFor(created, fixture, {
              identity: { siteId: "s_other_site" },
            }),
          },
          "binding_mismatch",
        ],
        [
          "substituted binding provider run before delivery",
          {
            ...baseInput,
            assignments: bindingStoreFor(created, fixture, {
              identity: { runId: "run_substituted" },
            }),
          },
          "binding_mismatch",
        ],
      ] as const) {
        await expect(consumeResearchAssessment(input), label).resolves.toEqual({
          state: "rejected",
          reason: expected,
        });
      }
      expectNoServiceCalls({
        timeline,
        providerRequests,
        editorialRequests,
        bridgeResponses,
        lookupCalls,
        boundaryCalls: bridgeLookups.length,
      });
      expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
      expect(
        await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
      ).toBeNull();

      const held = await consumeResearchAssessment(baseInput);
      expect(held.state).toBe("held");
      if (held.state !== "held") return;
      expect(held.recommendation).toEqual({
        decision: "skip",
        reason: "skip_coverage_current",
      });
      expect(held.run.id).toBe(created.run.id);
      expect(held.run.outcome).toBe("held");
      expect(held.run.stage).toBe(ISOLATED_ASSESSMENT_STAGE);
      expect(held.run.reasonCode).toBe(EXPECTED_REASON_CODE);
      expect(held.run.reasonDetail).toBe(EXPECTED_REASON_DETAIL);
      expect(held.run.reasonDetail).not.toContain(FINDING_VALUE);
      expect(held.run.finishedAt).toBe(isoInstant(NOW_MS));
      expect(held.run.leaseOwner).toBeNull();
      expect(held.run.leaseExpiresAt).toBeNull();
      expectNoDraftApprovalOrDelivery(held.run);

      // Exactly the validated two provider GETs, trusted lookup reads and one Editorial POST.
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
      ]);
      expect(providerRequests).toHaveLength(2);
      expect(providerRequests.every((request) => request.method === "GET")).toBe(true);
      expect(
        providerRequests.every(
          (request) => request.authorization === `Bearer ${PROVIDER_TOKEN}`,
        ),
      ).toBe(true);
      expect(
        providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
      ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
      expect(lookupCalls.map((call) => call.reader)).toEqual([
        "readAssignments",
        "readConfirmedProfile",
        "readProviderReadReceipt",
        "readCoverage",
      ]);
      expect(lookupCalls).toEqual([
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

      expect(bridgeLookups).toHaveLength(1);
      expect(bridgeLookups[0]).toMatchObject({
        schemaVersion: RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
        tenantId: TENANT,
        runId: INDEPENDENT_RUN_ID,
        siteId: SITE,
      });
      expect(bridgeLookups[0]!.assignments[0]?.coverage).not.toHaveProperty("topicIdentity");
      expect(lookupServiceRequests).toEqual([
        {
          method: "POST",
          path: RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH,
          authorization: `Bearer ${LOOKUP_SERVICE_TOKEN}`,
          accept: "application/json",
          contentType: "application/json",
          body: JSON.stringify({ tenantId: TENANT, runId: INDEPENDENT_RUN_ID }),
        },
      ]);
      expect(JSON.stringify(bridgeResponses)).not.toContain(LOOKUP_SERVICE_TOKEN);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeResponses[0]!.status).toBe(200);
      expect(bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, INDEPENDENT_RUN_ID]]);
      expect(editorialRequests).toHaveLength(1);
      const editorialRequest = editorialRequests[0]!;
      expect(editorialRequest.method).toBe("POST");
      expect(editorialRequest.url.toString()).toBe(`${EDITORIAL_BASE_URL}/v1/research-assessments`);
      expect(editorialRequest.authorization).toBe(`Bearer ${EDITORIAL_WRITE_TOKEN}`);
      expect(editorialRequest.accept).toBe("application/json");
      expect(editorialRequest.contentType).toBe("application/json");
      expect(editorialRequest.redirect).toBe("error");
      expect(editorialRequest.cache).toBe("no-store");
      expect(editorialRequest.hasSignal).toBe(true);
      const requestBody = JSON.parse(editorialRequest.body ?? "null") as Record<string, unknown>;
      expect(Object.keys(requestBody).sort()).toEqual([
        "handoff",
        "runId",
        "schemaVersion",
        "tenantId",
      ]);
      expect(requestBody.schemaVersion).toBe("research-assessment/1");
      expect(requestBody.tenantId).toBe(TENANT);
      expect(requestBody.runId).toBe(INDEPENDENT_RUN_ID);
      expect(requestBody.handoff).toEqual(handoffFor(fixture));
      expect(requestBody).not.toHaveProperty("lookup");
      expect(requestBody).not.toHaveProperty("coverage");
      expect(requestBody).not.toHaveProperty("profile");
      expect(editorialRequest.body).not.toContain("p_cinderport_desk");
      expect(editorialRequest.body).not.toContain(COVERAGE_SNAPSHOT_ID);

      // Scoped readback shows the held recommendation, and another customer cannot see it.
      const stored = await readContentJobRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.run.id,
      );
      expect(stored).toEqual(held.run);
      expect(stored).toMatchObject({
        outcome: "held",
        stage: ISOLATED_ASSESSMENT_STAGE,
        reasonCode: EXPECTED_REASON_CODE,
        reasonDetail: EXPECTED_REASON_DETAIL,
        finishedAt: isoInstant(NOW_MS),
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expectNoDraftApprovalOrDelivery(stored!);
      expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
      expect(
        await readContentJobRunForCustomer(database, OTHER_TENANT, created.job.id, created.run.id),
      ).toBeNull();
      const listed = await listContentJobs(database, { customerId: TENANT, limit: 10 });
      expect(listed.find((item) => item.id === created.job.id)).toMatchObject({
        latestOutcome: "held",
        latestStage: ISOLATED_ASSESSMENT_STAGE,
        latestReasonCode: EXPECTED_REASON_CODE,
      });

      // A duplicate captured delivery is rejected stale, with no extra service calls or writes.
      const duplicate = await consumeResearchAssessment(baseInput);
      expect(duplicate).toEqual({ state: "rejected", reason: "terminal" });
      const wrongCustomerAfter = await consumeResearchAssessment({
        ...baseInput,
        customerId: OTHER_TENANT,
      });
      expect(wrongCustomerAfter).toEqual({ state: "rejected", reason: "customer_mismatch" });
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
      ]);
      expect(providerRequests).toHaveLength(2);
      expect(editorialRequests).toHaveLength(1);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeLookups).toHaveLength(1);
      expect(lookupServiceRequests).toHaveLength(1);
      expect(lookupCalls).toHaveLength(4);
      expect(
        await readContentJobRunForCustomer(database, TENANT, created.job.id, created.run.id),
      ).toEqual(stored);
      expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs").get()).toEqual({
        n: 1,
      });
      expect(
        sqlite.prepare("SELECT outcome, reason_code, editorial_post_id, assessment, approval_hash, external_entry_id FROM content_job_runs").get(),
      ).toEqual({
        outcome: "held",
        reason_code: EXPECTED_REASON_CODE,
        editorial_post_id: null,
        assessment: null,
        approval_hash: null,
        external_entry_id: null,
      });
    }, 300_000);
  },
);
