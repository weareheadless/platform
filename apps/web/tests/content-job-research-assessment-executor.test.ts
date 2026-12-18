import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const pageMocks = vi.hoisted(() => ({
  access: vi.fn(async () => ({ role: "operator", sub: "fixture-owner" })),
  database: null as unknown as import("@/lib/d1").D1Database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: pageMocks.access }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: async () => pageMocks.database };
});
vi.mock("../src/app/c/[customerId]/jobs/actions", () => ({
  runContentJobNowAction: vi.fn(),
  pauseContentJobAction: vi.fn(),
  resumeContentJobAction: vi.fn(),
  approveContentJobArtifactAction: vi.fn(),
  reconcileContentJobDeliveryAction: vi.fn(),
  toggleContentJobScheduleAction: vi.fn(),
  rescheduleContentJobAction: vi.fn(),
  createWeeklyArticleDraftAction: vi.fn(),
  keepWaitingOnEditorialAction: vi.fn(),
}));
vi.mock("@/components/refresh-while", () => ({ RefreshWhile: () => null }));

import {
  createContentJob,
  isContentJobMessage,
  listContentJobs,
  queueMessage,
  readContentJob,
  readContentJobRunForCustomer,
  readContentJobRuns,
  type ContentJob,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import {
  RESEARCH_ASSESSMENT_CLAIMED_STAGE,
  RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
  RESEARCH_ASSESSMENT_HELD_STAGE,
  RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
  RESEARCH_ASSESSMENT_INTENT_SCHEMA,
  RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
  RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
  RESEARCH_ASSESSMENT_LEASE_MS,
  RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
  RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
  RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA,
  admitResearchAssessmentRun,
  beginResearchAssessmentAttempt,
  readResearchAssessmentRunForCustomer,
  recordResearchAssessmentResult,
  type AdmitResearchAssessmentRunInput,
  type ResearchAssessmentProviderAssignment,
  type ResearchAssessmentRunRecord,
} from "@/lib/content-job-research-assessment";
import {
  routeContentJobMessage,
  type ContentJobQueueGenericExecutor,
  type ContentJobQueueRouterDeps,
} from "@/lib/content-job-queue-router";
import {
  canonicalExpectedAssignmentDigest,
  executeResearchAssessmentRun,
  type ExecuteResearchAssessmentOutcome,
  type ResearchAssessmentExecutorDeps,
  type ResearchAssessmentMappingScope,
  type ResearchAssessmentTrustedReads,
} from "@/lib/content-job-research-assessment-executor";
import {
  MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR,
  requestManualResearchAssessmentAction,
} from "@/lib/content-job-research-assessment-action";
import type { ResearchAssessmentAssignmentResolutionScope } from "@/lib/content-job-research-assessment-admission";
import {
  RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
  loadResearchAssessmentReceipt,
  researchAssessmentReceiptHref,
} from "@/lib/content-job-research-assessment-receipt";
import { readResearchAssessmentJobSummary } from "@/lib/content-job-research-assessment-summary";
import {
  recoverExpiredResearchAssessments,
  type ResearchAssessmentLeaseRotationDiagnostic,
} from "@/lib/content-job-research-assessment-recovery";
import { ResearchAssessmentReceipt } from "@/components/content-job-research-assessment-receipt";
import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";
import {
  HttpEditorialResearchAssessmentClient,
  RESEARCH_ASSESSMENT_RESULT_SCHEMA as EDITORIAL_RESULT_SCHEMA,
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
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Disposable D1 proof for the isolated unregistered research-assessment executor.
 *
 * The configured cross-repo proof uses the real Platform isolation module plus the real
 * `HttpMarketIntelligenceClient` and `HttpEditorialResearchAssessmentClient` through Editorial's
 * existing offline stdio/FastAPI resolver bridge. Always-on tests use the same executor with a
 * strict editorial stub and the fixture provider fetch double. No Worker, Cloudflare Queue, live
 * network call, route, migration or shared entrypoint is used or changed.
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
const LOOKUP_SERVICE_DENIED_TOKEN = "research-assessment-lookup-denied-token";
const LOOKUP_SERVICE_TRANSPORT_TIMEOUT_SECONDS = 5;
const LOOKUP_TRANSPORT_BRIDGE_TIMEOUT_MS = 60_000;
const LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024;
const LOOKUP_TRANSPORT_MAX_CALLBACKS = 1;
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
const COMPANION_DIGEST = "sha256:6aede16e4613bb855c99fc374460c0ff14bb9f65724dbbede7454024e35f9490";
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
const LEASE_EXPIRED_MS = NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS + 1;
const RECOVERY_NOW_MS = LEASE_EXPIRED_MS + 30_000;
const OWNER = "assessment-owner-1";
const REQUEST_ID = "exec-request";

const PROVIDER_ASSIGNMENT: ResearchAssessmentProviderAssignment = {
  assignmentId: ASSIGNMENT_ID,
  tenantId: TENANT,
  siteId: SITE,
  runId: INDEPENDENT_RUN_ID,
  profileId: PROFILE_ID,
  profileRevision: PROFILE_REVISION,
  profileHash: PROFILE_HASH,
  topicIdentity: TOPIC_IDENTITY,
};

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
  url: string;
  path: string;
  authorization: string | null;
  accept: string | null;
  contentType: string | null;
  body: string;
};
type CapturedLookupServiceResponse = {
  status: number;
  body: string;
};
type BridgeAssessmentResponse = {
  status: number;
  body: unknown;
  resolver_calls: Array<[string, string]>;
  environment_keys: string[];
  lookup_transport_responses?: Array<{ status: number; body: string }>;
};
type ReaderName =
  | "readAssignments"
  | "readConfirmedProfile"
  | "readProviderReadReceipt"
  | "readCoverage";
type ReadCall = { reader: ReaderName; scope: unknown };
type EditorialCall = {
  tenantId: string;
  runId: string;
  handoff: MarketIntelligenceEditorialHandoff;
  inputKeys: string[];
};
type ReceiptReadScope = { tenantId: string; siteId: string; runId: string };
type TrustedReadsOptions = {
  expected?: MarketIntelligenceExpectedAssignment;
  empty?: boolean;
  receipt?: ValidatedProviderReadReceipt | null;
  receiptError?: boolean;
  capturedScopes?: ResearchAssessmentMappingScope[];
  capturedReceiptScopes?: ReceiptReadScope[];
};

function assessmentDatabase(): ReturnType<typeof testDatabase> {
  const fixture = testDatabase();
  return fixture;
}

function seedTwoTenants(sqlite: ReturnType<typeof testDatabase>["sqlite"]): void {
  seedTenant(sqlite, TENANT, SITE);
  seedTenant(sqlite, OTHER_TENANT, "s_other_site");
}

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

function baseProfile(overrides: Partial<ConfirmedPlatformProfile> = {}): ConfirmedPlatformProfile {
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

function baseReceipt(overrides: Partial<ValidatedProviderReadReceipt> = {}): ValidatedProviderReadReceipt {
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
  options: {
    failLegacyStatus?: number;
    malformedLegacy?: boolean;
    malformedCompanion?: boolean;
  } = {},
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
    if (!isCompanion && options.failLegacyStatus) {
      return new Response(
        JSON.stringify({
          schemaVersion: "error/1",
          error: { code: "PROVIDER_DOWN", message: "fixture outage", retryable: true },
        }),
        { status: options.failLegacyStatus, headers: { "content-type": "application/json" } },
      );
    }
    if (`${url.pathname}${url.search}` !== expectedPath) {
      return new Response(
        JSON.stringify({
          schemaVersion: "error/1",
          error: { code: "NOT_FOUND", message: "research run does not exist", retryable: false },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    if ((!isCompanion && options.malformedLegacy) || (isCompanion && options.malformedCompanion)) {
      return new Response("{not-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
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

async function runLookupTransportBridge(input: {
  checkout: string;
  request: { method: string; path: string; headers: Record<string, string>; body: string };
  lookupHandler: (request: Request) => Promise<Response>;
  origin: string;
  token: string;
  timeoutSeconds: number;
  onLookupRequest: (capture: CapturedLookupServiceRequest) => void;
  onLookupResponse: (capture: CapturedLookupServiceResponse) => void;
}): Promise<BridgeAssessmentResponse> {
  const env = {
    PATH: process.env.PATH ?? "",
    PYTHONPATH: "src",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUTF8: "1",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
  } as unknown as NodeJS.ProcessEnv;
  const initialPayload = {
    operation: "research_assessment",
    mode: "platform_lookup_transport",
    request: input.request,
    clock: FRESH_NOW,
    tenant: TENANT,
    other_tenant: OTHER_TENANT,
    lookup_transport: {
      origin: input.origin,
      token: input.token,
      timeout: input.timeoutSeconds,
    },
  };
  const child = spawn("python3", [HARNESS], {
    cwd: input.checkout,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, LOOKUP_TRANSPORT_BRIDGE_TIMEOUT_MS);
  let stderrBytes = 0;
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBytes += chunk.byteLength;
    if (stderrBytes > LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES) child.kill("SIGKILL");
  });
  child.stdin?.on("error", () => undefined);
  const spawned = new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", () => reject(new Error("spawn failed")));
  });
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  const waitForClose = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(finish, ms);
      void closed.then(finish);
    });
  const reader = child.stdout![Symbol.asyncIterator]();
  let buffered = Buffer.alloc(0);
  let callbackCount = 0;
  let result: BridgeAssessmentResponse | null = null;

  const readLine = async (): Promise<Buffer> => {
    while (true) {
      const newline = buffered.indexOf(0x0a);
      if (newline >= 0) {
        const line = buffered.subarray(0, newline);
        buffered = buffered.subarray(newline + 1);
        if (line.byteLength > LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES) {
          throw new Error("line too large");
        }
        return line;
      }
      if (buffered.byteLength > LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES) {
        throw new Error("line too large");
      }
      const next = await reader.next();
      if (next.done) {
        if (buffered.byteLength === 0) throw new Error("bridge EOF");
        const line = buffered;
        buffered = Buffer.alloc(0);
        if (line.byteLength > LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES) {
          throw new Error("line too large");
        }
        return line;
      }
      const value = next.value as Buffer | Uint8Array | string;
      const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(value);
      buffered = buffered.byteLength === 0 ? bytes : Buffer.concat([buffered, bytes]);
    }
  };

  const writeMessage = (message: unknown): void => {
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error("bridge stdin closed");
    }
    const line = `${JSON.stringify(message)}\n`;
    if (Buffer.byteLength(line, "utf8") > LOOKUP_TRANSPORT_MAX_STDIO_LINE_BYTES) {
      throw new Error("line too large");
    }
    child.stdin.write(line);
  };

  try {
    await spawned;
    writeMessage(initialPayload);
    while (true) {
      const line = await readLine();
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.toString("utf8")) as unknown;
      } catch {
        throw new Error("invalid bridge JSON");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid bridge message");
      }
      const message = parsed as Record<string, unknown>;
      if (message.type === "lookup_callback") {
        if (callbackCount >= LOOKUP_TRANSPORT_MAX_CALLBACKS) {
          throw new Error("callback limit exceeded");
        }
        callbackCount += 1;
        const rawRequest = message.request;
        if (!rawRequest || typeof rawRequest !== "object" || Array.isArray(rawRequest)) {
          throw new Error("invalid callback request");
        }
        const request = rawRequest as Record<string, unknown>;
        if (
          request.method !== "POST" ||
          typeof request.url !== "string" ||
          !request.url ||
          typeof request.bodyBase64 !== "string" ||
          !request.headers ||
          typeof request.headers !== "object" ||
          Array.isArray(request.headers)
        ) {
          throw new Error("invalid callback request");
        }
        const headerEntries = Object.entries(request.headers as Record<string, unknown>);
        if (headerEntries.some(([, value]) => typeof value !== "string")) {
          throw new Error("invalid callback headers");
        }
        const bodyBytes = Buffer.from(request.bodyBase64, "base64");
        if (bodyBytes.byteLength > 1024 * 1024) throw new Error("callback body too large");
        const headers = new Headers();
        for (const [name, value] of headerEntries) headers.append(name, value as string);
        const callbackURL = new URL(request.url);
        const callbackRequest = new Request(callbackURL, {
          method: request.method,
          headers,
          body: bodyBytes,
        });
        input.onLookupRequest({
          method: callbackRequest.method,
          url: callbackRequest.url,
          path: callbackURL.pathname,
          authorization: callbackRequest.headers.get("authorization"),
          accept: callbackRequest.headers.get("accept"),
          contentType: callbackRequest.headers.get("content-type"),
          body: bodyBytes.toString("utf8"),
        });
        let responseStatus: number;
        let responseHeaders: Record<string, string>;
        let responseBytes: Uint8Array;
        try {
          const response = await input.lookupHandler(callbackRequest);
          responseStatus = response.status;
          responseHeaders = Object.fromEntries(response.headers.entries());
          responseBytes = new Uint8Array(await response.arrayBuffer());
          if (responseBytes.byteLength > 1024 * 1024) throw new Error("response too large");
        } catch {
          responseStatus = 503;
          responseHeaders = {
            "content-type": "application/json",
            "cache-control": "no-store, max-age=0",
          };
          responseBytes = new TextEncoder().encode(JSON.stringify({ error: "lookup_unavailable" }));
        }
        const responseBody = new TextDecoder().decode(responseBytes);
        input.onLookupResponse({ status: responseStatus, body: responseBody });
        writeMessage({
          type: "lookup_callback_response",
          status: responseStatus,
          headers: responseHeaders,
          bodyBase64: Buffer.from(responseBytes).toString("base64"),
        });
        continue;
      }
      if (
        typeof message.status !== "number" ||
        !Array.isArray(message.resolver_calls) ||
        !Array.isArray(message.environment_keys)
      ) {
        throw new Error("invalid bridge result");
      }
      result = message as unknown as BridgeAssessmentResponse;
      break;
    }
  } catch {
    throw new Error(
      timedOut
        ? "Editorial lookup transport bridge timed out"
        : "Editorial lookup transport bridge failed",
    );
  } finally {
    clearTimeout(timer);
    child.stdin?.end();
    if (child.exitCode === null && child.signalCode === null) {
      await waitForClose(1000);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await waitForClose(1000);
    }
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
  if (!result) throw new Error("Editorial lookup transport bridge failed");
  return result;
}

function createBridgeEditorialClient(input: {
  checkout: string;
  timeline: string[];
  editorialRequests: CapturedEditorialRequest[];
  bridgeResponses: BridgeAssessmentResponse[];
  bridgeLookups: ResearchAssessmentLookupResponse[];
  lookupServiceRequests: CapturedLookupServiceRequest[];
  lookupServiceResponses: CapturedLookupServiceResponse[];
  lookupReads: PlatformResearchAssessmentReads;
  transportToken?: string;
}): HttpEditorialResearchAssessmentClient {
  const lookupHandler = createResearchAssessmentLookupServiceHandler({
    producer: createPlatformResearchAssessmentLookup(input.lookupReads),
    serviceToken: LOOKUP_SERVICE_TOKEN,
  });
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
    const bridge = await runLookupTransportBridge({
      checkout: input.checkout,
      request: {
        method,
        path: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(headers.entries()),
        body,
      },
      lookupHandler,
      origin: LOOKUP_SERVICE_BASE_URL,
      token: input.transportToken ?? LOOKUP_SERVICE_TOKEN,
      timeoutSeconds: LOOKUP_SERVICE_TRANSPORT_TIMEOUT_SECONDS,
      onLookupRequest: (capture) => input.lookupServiceRequests.push(capture),
      onLookupResponse: (capture) => {
        input.lookupServiceResponses.push(capture);
        if (capture.status === 200) {
          input.bridgeLookups.push(
            JSON.parse(capture.body) as ResearchAssessmentLookupResponse,
          );
        }
      },
    });
    input.bridgeResponses.push(bridge);
    return new Response(JSON.stringify(bridge.body ?? null), {
      status: bridge.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return new HttpEditorialResearchAssessmentClient({
    settings: async () => ({ baseUrl: EDITORIAL_BASE_URL, token: EDITORIAL_WRITE_TOKEN }),
    fetch: fetchImpl,
    timeoutMs: 1000,
  });
}

function stubEditorial(options: {
  timeline?: string[];
  calls?: EditorialCall[];
  decision?: "skip" | "new" | "update_existing" | "needs_reporting" | "hold";
  reason?: string;
  responseTenantId?: string;
  responseRunId?: string;
  failure?: "throw" | "unavailable";
  afterAssess?: () => void;
} = {}): Pick<HttpEditorialResearchAssessmentClient, "assess"> {
  return {
    async assess(input): Promise<EditorialResearchAssessmentResult> {
      const { tenantId, runId, handoff } = input;
      options.calls?.push({
        tenantId,
        runId,
        handoff,
        inputKeys: Object.keys(input).sort(),
      });
      options.timeline?.push("editorial:stub:assess");
      if (options.failure === "throw") throw new Error("fixture editorial outage");
      if (options.failure === "unavailable") {
        return { state: "unavailable", code: "editorial_unavailable", detail: "fixture outage" };
      }
      expect(handoff.schemaVersion).toBe("platform-market-intelligence-handoff/1");
      options.afterAssess?.();
      return {
        state: "assessed",
        assessment: {
          schemaVersion: EDITORIAL_RESULT_SCHEMA,
          tenantId: options.responseTenantId ?? tenantId,
          runId: options.responseRunId ?? runId,
          decision: options.decision ?? "skip",
          reason: options.reason ?? "skip_coverage_current",
        },
      };
    },
  };
}

async function createManualJob(
  database: ReturnType<typeof testDatabase>["database"],
): Promise<ContentJob> {
  return createContentJob(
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
}

async function admissionInput(
  job: ContentJob,
  overrides: {
    requestId?: string;
    ownerId?: string;
    siteId?: string;
    leaseOwner?: string;
    providerAssignment?: Partial<ResearchAssessmentProviderAssignment>;
    assignmentDigest?: string;
  } = {},
): Promise<AdmitResearchAssessmentRunInput> {
  const fixture = loadFixture();
  const expected = expectedFor(fixture);
  const digest = overrides.assignmentDigest ?? (await canonicalExpectedAssignmentDigest(expected));
  return {
    requestId: overrides.requestId ?? REQUEST_ID,
    ownerId: overrides.ownerId ?? TENANT,
    jobId: job.id,
    definitionRevision: job.revision,
    siteId: overrides.siteId ?? SITE,
    leaseOwner: overrides.leaseOwner ?? OWNER,
    providerAssignment: { ...PROVIDER_ASSIGNMENT, ...overrides.providerAssignment },
    assignmentDigest: digest,
  };
}

async function admitDispatchedRun(
  database: ReturnType<typeof testDatabase>["database"],
  options: { requestId?: string; leaseOwner?: string } = {},
): Promise<{
  job: ContentJob;
  admitted: ResearchAssessmentRunRecord;
  run: ContentJobRun;
  message: ContentJobMessage;
}> {
  const job = await createManualJob(database);
  const admitted = await admitResearchAssessmentRun(
    database,
    await admissionInput(job, options),
    NOW_MS,
  );
  expect(admitted.status).toBe("claimed");
  const message = queueMessage(admitted.record.run, admitted.record.run.leaseOwner ?? "");
  expect(isContentJobMessage(message)).toBe(true);
  return { job, admitted: admitted.record, run: admitted.record.run, message };
}

function mappingScopeFor(run: ContentJobRun): IsolatedExecutionBindingScope {
  return {
    customerId: TENANT,
    jobId: run.jobId,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    siteId: SITE,
    providerRunId: INDEPENDENT_RUN_ID,
    originalLeaseOwner: run.leaseOwner ?? "",
    originalAttempt: run.attempt,
  };
}

function delayedFirstDatabase(
  database: D1Database,
  shouldDelay: () => boolean,
  onDelay: () => Promise<void>,
): D1Database {
  const wrap = (statement: D1PreparedStatement, query: string): D1PreparedStatement => ({
    bind(...values) {
      return wrap(statement.bind(...values), query);
    },
    async first<T = Record<string, unknown>>() {
      if (shouldDelay()) await onDelay();
      return statement.first<T>();
    },
    all<T = Record<string, unknown>>() {
      return statement.all<T>();
    },
    run() {
      return statement.run();
    },
  });
  return {
    prepare(query) {
      return wrap(database.prepare(query), query);
    },
    batch(statements) {
      return database.batch(statements);
    },
  };
}

function trustedReadsFor(
  run: ContentJobRun,
  fixture: Fixture,
  options: TrustedReadsOptions = {},
): ResearchAssessmentTrustedReads {
  const expectedAssignment = options.expected ?? expectedFor(fixture);
  const store: IsolatedExecutionAssignmentStore = options.empty
    ? createIsolatedExecutionAssignmentStore([])
    : createIsolatedExecutionAssignmentStore([
        { scope: mappingScopeFor(run), expectedAssignment },
      ]);
  const receipt = options.receipt === undefined ? baseReceipt() : options.receipt;
  return {
    readAssignmentMapping: async (scope) => {
      options.capturedScopes?.push(scope);
      const found = await store.read({
        customerId: scope.ownerId,
        jobId: scope.jobId,
        executionId: scope.executionId,
        definitionRevision: scope.definitionRevision,
      });
      return found ? found.expectedAssignment : null;
    },
    readProviderReadReceipt: async (scope) => {
      options.capturedReceiptScopes?.push(scope);
      if (options.receiptError) throw new Error("receipt read outage");
      return receipt;
    },
  };
}

function expectNoArtifactApprovalOrDelivery(run: ContentJobRun): void {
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

function expectRejectedTerminalNoFields(result: ExecuteResearchAssessmentOutcome): void {
  expect(result).toEqual({ state: "rejected", reason: "terminal" });
}

function rawAssessmentJson(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  runId: string,
): {
  intentJson: string | null;
  dispatchJson: string | null;
  resultJson: string | null;
  stage: string;
  outcome: string;
  reasonCode: string | null;
  assessment: string | null;
  approvalHash: string | null;
  externalEntryId: string | null;
} {
  return sqlite
    .prepare(
      `SELECT research_assessment_intent_json AS intentJson,
              research_assessment_dispatch_json AS dispatchJson,
              research_assessment_result_json AS resultJson,
              stage, outcome, reason_code AS reasonCode, assessment,
              approval_hash AS approvalHash, external_entry_id AS externalEntryId
         FROM content_job_runs WHERE id = ?`,
    )
    .get(runId) as {
    intentJson: string | null;
    dispatchJson: string | null;
    resultJson: string | null;
    stage: string;
    outcome: string;
    reasonCode: string | null;
    assessment: string | null;
    approvalHash: string | null;
    externalEntryId: string | null;
  };
}

function fixtureDigest(fixture: Fixture): Promise<string> {
  return canonicalExpectedAssignmentDigest(expectedFor(fixture));
}

function resolvedAssignmentCandidate(
  fixture: Fixture,
  job: ContentJob,
): Record<string, unknown> {
  return {
    assignmentId: ASSIGNMENT_ID,
    jobId: job.id,
    definitionRevision: job.revision,
    tenantId: TENANT,
    siteId: SITE,
    runId: INDEPENDENT_RUN_ID,
    profileId: PROFILE_ID,
    profileRevision: PROFILE_REVISION,
    profileHash: PROFILE_HASH,
    topicIdentity: TOPIC_IDENTITY,
    expectedAssignment: expectedFor(fixture),
  };
}

describe("isolated unregistered research assessment executor", () => {
  it("runs actual admission and captured dispatch through begin CAS, provider GETs, editorial boundary and dedicated persisted result", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const digest = await fixtureDigest(fixture);
    const job = await createManualJob(database);
    const input = await admissionInput(job);
    expect(input.assignmentDigest).toBe(digest);
    const admitted = await admitResearchAssessmentRun(database, input, NOW_MS);
    expect(admitted.status).toBe("claimed");
    const { run, intent } = admitted.record;
    expect(run.stage).toBe(RESEARCH_ASSESSMENT_CLAIMED_STAGE);
    expect(intent.assignmentDigest).toBe(digest);

    const message = queueMessage(run, run.leaseOwner ?? "");
    expect(message).toEqual({
      kind: "content-job",
      version: 1,
      executionId: run.id,
      definitionRevision: job.revision,
      leaseOwner: OWNER,
    });

    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const editorialCalls: EditorialCall[] = [];
    const editorial = stubEditorial({ timeline, calls: editorialCalls });
    const mappingScopes: ResearchAssessmentMappingScope[] = [];
    const receiptScopes: ReceiptReadScope[] = [];
    const clockReads: number[] = [];
    const deps: ResearchAssessmentExecutorDeps = {
      provider,
      editorial,
      trustedReads: trustedReadsFor(run, fixture, {
        capturedScopes: mappingScopes,
        capturedReceiptScopes: receiptScopes,
      }),
      now: () => {
        clockReads.push(NOW_MS);
        return NOW_MS;
      },
    };

    const result = await executeResearchAssessmentRun(
      { database, customerId: TENANT, message },
      deps,
    );
    expect(result.state).toBe("held");
    if (result.state !== "held") return;
    const held = result.record;
    expect(held.result).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    expect(held.dispatch).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      leaseOwner: OWNER,
      attempt: 1,
      leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
    });
    expect(held.intent).toEqual(intent);
    expect(held.run).toMatchObject({
      id: run.id,
      jobId: job.id,
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      finishedAt: isoInstant(NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: 1,
    });
    expect(held.run.outcome).not.toBe("succeeded");
    expectNoArtifactApprovalOrDelivery(held.run);
    expect(clockReads).toEqual([NOW_MS, NOW_MS, NOW_MS]);

    expect(mappingScopes).toHaveLength(1);
    expect(mappingScopes[0]).toMatchObject({
      ownerId: TENANT,
      jobId: job.id,
      executionId: run.id,
      definitionRevision: job.revision,
      siteId: SITE,
      assignmentId: ASSIGNMENT_ID,
      providerRunId: INDEPENDENT_RUN_ID,
      profileId: PROFILE_ID,
      profileRevision: PROFILE_REVISION,
      profileHash: PROFILE_HASH,
      topicIdentity: TOPIC_IDENTITY,
    });
    expect(receiptScopes).toEqual([
      { tenantId: TENANT, siteId: SITE, runId: INDEPENDENT_RUN_ID },
    ]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(providerRequests.every((request) => request.method === "GET")).toBe(true);
    expect(
      providerRequests.every((request) => request.authorization === `Bearer ${PROVIDER_TOKEN}`),
    ).toBe(true);
    expect(
      providerRequests.map((request) => `${request.url.pathname}${request.url.search}`),
    ).toEqual([fixture.requests.legacy.path, fixture.requests.companion.path]);
    expect(editorialCalls).toHaveLength(1);
    expect(editorialCalls[0]).toMatchObject({
      tenantId: TENANT,
      runId: INDEPENDENT_RUN_ID,
      handoff: handoffFor(fixture),
      inputKeys: ["handoff", "runId", "tenantId"],
    });

    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      held,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();
    expect(await readContentJobRunForCustomer(database, TENANT, job.id, run.id)).toEqual(held.run);
    expect(await readContentJobRunForCustomer(database, OTHER_TENANT, job.id, run.id)).toBeNull();
    expect(await listContentJobs(database, { customerId: TENANT, limit: 10 })).toEqual([
      expect.objectContaining({
        id: job.id,
        latestOutcome: null,
        latestStage: null,
        latestReasonCode: null,
      }),
    ]);

    const raw = rawAssessmentJson(sqlite, run.id);
    expect(raw).toMatchObject({
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      outcome: "held",
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      assessment: null,
      approvalHash: null,
      externalEntryId: null,
    });
    expect(JSON.parse(raw.resultJson!)).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    expect(JSON.parse(raw.dispatchJson!)).toEqual(held.dispatch);
    expect(JSON.parse(raw.intentJson!)).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_INTENT_SCHEMA,
      ownerId: TENANT,
      jobId: job.id,
      definitionRevision: job.revision,
      siteId: SITE,
      providerAssignment: PROVIDER_ASSIGNMENT,
      assignmentDigest: digest,
    });
    expect(raw.intentJson).not.toContain(FINDING_VALUE);
    expect(raw.resultJson).not.toContain(FINDING_VALUE);
    expect(raw.intentJson).not.toContain(PROVIDER_TOKEN);
    expect(raw.resultJson).not.toContain(PROVIDER_TOKEN);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?").get(job.id)).toEqual({ n: 1 });

    // Terminal duplicate and another customer make no calls or row changes.
    expectRejectedTerminalNoFields(
      await executeResearchAssessmentRun({ database, customerId: TENANT, message }, deps),
    );
    await expect(
      executeResearchAssessmentRun({ database, customerId: OTHER_TENANT, message }, deps),
    ).resolves.toEqual({ state: "rejected", reason: "customer_mismatch" });
    expect(timeline).toHaveLength(3);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);
    expect(clockReads).toEqual([NOW_MS, NOW_MS, NOW_MS]);
    expect(JSON.parse(rawAssessmentJson(sqlite, run.id).resultJson!)).toEqual(held.result);
  });

  it("pins a canonical digest of the complete expected assignment and rejects missing, invalid or swapped same-ID mappings before begin or calls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const expected = expectedFor(fixture);
    const originalDigest = await canonicalExpectedAssignmentDigest(expected);
    expect(await canonicalExpectedAssignmentDigest({ ...expected, question: `${expected.question} changed` })).not.toBe(
      originalDigest,
    );
    expect(
      await canonicalExpectedAssignmentDigest({
        ...expected,
        time: { ...expected.time, asOf: "2027-04-05T08:54:00.000Z" },
      }),
    ).not.toBe(originalDigest);
    expect(
      await canonicalExpectedAssignmentDigest({
        ...expected,
        queryConstraints: { ...expected.queryConstraints, topics: ["changed topic"] },
      }),
    ).not.toBe(originalDigest);
    expect(
      await canonicalExpectedAssignmentDigest({
        ...expected,
        profile: { ...expected.profile, hash: `sha256:${"0".repeat(64)}` },
      }),
    ).not.toBe(originalDigest);
    expect(
      await canonicalExpectedAssignmentDigest({
        ...expected,
        profile: { ...expected.profile, revision: expected.profile.revision + 1 },
      }),
    ).not.toBe(originalDigest);

    const job = await createManualJob(database);
    const admitted = await admitResearchAssessmentRun(
      database,
      await admissionInput(job, { requestId: "exec-swapped" }),
      NOW_MS,
    );
    expect(admitted.status).toBe("claimed");
    const { run } = admitted.record;
    const message = queueMessage(run, run.leaseOwner ?? "");

    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const editorialCalls: EditorialCall[] = [];
    const editorial = stubEditorial({ timeline, calls: editorialCalls });
    const receiptScopes: ReceiptReadScope[] = [];

    const variants: Array<{
      label: string;
      expectedReason: string;
      state: "rejected" | "failed";
      options: TrustedReadsOptions;
    }> = [
      {
        label: "missing mapping",
        expectedReason: "assignment_mapping_missing",
        state: "rejected",
        options: { empty: true },
      },
      {
        label: "invalid mapping purpose",
        expectedReason: "assignment_mapping_invalid",
        state: "rejected",
        options: { expected: { ...expected, purpose: "article" } },
      },
      {
        label: "swapped question with same IDs",
        expectedReason: "assignment_digest_mismatch",
        state: "rejected",
        options: { expected: { ...expected, question: `${expected.question} (swapped)` } },
      },
      {
        label: "swapped time with same IDs",
        expectedReason: "assignment_digest_mismatch",
        state: "rejected",
        options: {
          expected: { ...expected, time: { ...expected.time, asOf: "2027-04-05T08:54:00.000Z" } },
        },
      },
      {
        label: "swapped query constraints with same IDs",
        expectedReason: "assignment_digest_mismatch",
        state: "rejected",
        options: {
          expected: {
            ...expected,
            queryConstraints: { ...expected.queryConstraints, topics: ["swapped topic"] },
          },
        },
      },
      {
        label: "swapped scope with same IDs",
        expectedReason: "assignment_digest_mismatch",
        state: "rejected",
        options: { expected: { ...expected, scope: { ...expected.scope, market: "Elsewhere" } } },
      },
      {
        label: "swapped profile revision",
        expectedReason: "assignment_binding_mismatch",
        state: "rejected",
        options: {
          expected: {
            ...expected,
            profile: { ...expected.profile, revision: expected.profile.revision + 1 },
          },
        },
      },
      {
        label: "swapped profile hash",
        expectedReason: "assignment_binding_mismatch",
        state: "rejected",
        options: {
          expected: {
            ...expected,
            profile: { ...expected.profile, hash: `sha256:${"0".repeat(64)}` },
          },
        },
      },
      {
        label: "swapped assignment identity site",
        expectedReason: "assignment_binding_mismatch",
        state: "rejected",
        options: {
          expected: {
            ...expected,
            identity: { ...expected.identity, siteId: "s_other_site" },
          },
        },
      },
    ];

    for (const variant of variants) {
      const capturedScopes: ResearchAssessmentMappingScope[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message },
        {
          provider,
          editorial,
          trustedReads: trustedReadsFor(run, fixture, {
            ...variant.options,
            capturedScopes,
            capturedReceiptScopes: receiptScopes,
          }),
          now: () => NOW_MS,
        },
      );
      expect(result, variant.label).toEqual({ state: variant.state, reason: variant.expectedReason });
      expect(capturedScopes, variant.label).toHaveLength(1);
      expect(capturedScopes[0], variant.label).toMatchObject({
        assignmentId: ASSIGNMENT_ID,
        providerRunId: INDEPENDENT_RUN_ID,
        profileRevision: PROFILE_REVISION,
        profileHash: PROFILE_HASH,
        topicIdentity: TOPIC_IDENTITY,
      });
    }

    expect(timeline).toEqual([]);
    expect(providerRequests).toEqual([]);
    expect(receiptScopes).toEqual([]);
    expect(editorialCalls).toEqual([]);
    expect(await readResearchAssessmentRunForCustomer(database, TENANT, job.id, run.id)).toEqual(
      admitted.record,
    );
    const raw = rawAssessmentJson(sqlite, run.id);
    expect(raw).toMatchObject({
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      outcome: "running",
      dispatchJson: null,
      resultJson: null,
    });
  });

  it("uses a fresh clock before begin, the post-GET fence and result, then reconciles post-start expiry without repeating provider GETs or the Editorial POST", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(database, {
      requestId: "exec-post-start",
      leaseOwner: "assessment-owner-3",
    });
    const { run, admitted } = created;
    expect(admitted.dispatch).toBeNull();

    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const editorialCalls: EditorialCall[] = [];
    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const deps: ResearchAssessmentExecutorDeps = {
      provider,
      editorial: stubEditorial({
        timeline,
        calls: editorialCalls,
        afterAssess: () => {
          currentNow = LEASE_EXPIRED_MS;
        },
      }),
      trustedReads: trustedReadsFor(run, fixture),
      now: () => {
        clockReads.push(currentNow);
        return currentNow;
      },
    };

    const expiredResult = await executeResearchAssessmentRun(
      { database, customerId: TENANT, message: created.message },
      deps,
    );
    expect(expiredResult).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(clockReads).toEqual([NOW_MS, NOW_MS, LEASE_EXPIRED_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);

    const afterExpiry = await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id);
    expect(afterExpiry).toMatchObject({
      run: {
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        attempt: 1,
        leaseOwner: "assessment-owner-3",
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
        reasonCode: null,
        reasonDetail: null,
        finishedAt: null,
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "assessment-owner-3",
        attempt: 1,
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      },
      result: null,
    });
    expectNoArtifactApprovalOrDelivery(afterExpiry!.run);
    expect(rawAssessmentJson(sqlite, run.id)).toMatchObject({
      outcome: "running",
      stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      resultJson: null,
      assessment: null,
      approvalHash: null,
      externalEntryId: null,
    });

    let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
    const crashedSend = vi.fn();
    const crashedOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: crashedSend,
        now: () => LEASE_EXPIRED_MS,
        afterLeaseRotation: (entry) => {
          rotated = entry;
          throw new Error("simulated crash after lease rotation");
        },
      },
    );
    expect(crashedSend).not.toHaveBeenCalled();
    expect(crashedOutcomes).toEqual([
      expect.objectContaining({ runId: run.id, state: "skipped", reason: "persist_failed" }),
    ]);
    expect(rotated).not.toBeNull();
    if (!rotated) return;
    const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
    const recoveryOwner = recoveryLease.leaseOwner;
    const recoveryAttempt = recoveryLease.attempt;
    const recoveryLeaseExpiresAt = recoveryLease.leaseExpiresAt;
    expect(recoveryOwner).toMatch(/^recover:/);
    expect(recoveryOwner).not.toBe("assessment-owner-3");
    expect(recoveryLease).toMatchObject({
      runId: run.id,
      stage: "inflight",
      attempt: 2,
    });
    const reLeased = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      created.job.id,
      run.id,
    );
    expect(reLeased?.run).toMatchObject({
      id: run.id,
      outcome: "running",
      stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
      attempt: recoveryAttempt,
      leaseOwner: recoveryOwner,
      leaseExpiresAt: recoveryLeaseExpiresAt,
    });

    const recoveredMessage = queueMessage(afterExpiry!.run, recoveryOwner);
    expect(recoveredMessage).toEqual({
      kind: "content-job",
      version: 1,
      executionId: run.id,
      definitionRevision: run.definitionRevision,
      leaseOwner: recoveryOwner,
    });

    currentNow = RECOVERY_NOW_MS;
    const callCountBeforeReconciliation = timeline.length;

    // Explicit recovery lease is required; neither the recovered nor stale delivery may POST again.
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: recoveredMessage },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "recovery_lease_required" });
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "recovery_lease_required" });
    expect(
      await executeResearchAssessmentRun(
        {
          database,
          customerId: TENANT,
          message: recoveredMessage,
          recoveryLease: {
            leaseOwner: recoveryOwner,
            attempt: recoveryAttempt + 1,
            leaseExpiresAt: recoveryLeaseExpiresAt,
          },
        },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "attempt_mismatch" });
    expect(timeline).toHaveLength(callCountBeforeReconciliation);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);

    const reconciled = await executeResearchAssessmentRun(
      {
        database,
        customerId: TENANT,
        message: recoveredMessage,
        recoveryLease: {
          leaseOwner: recoveryOwner,
          attempt: recoveryAttempt,
          leaseExpiresAt: recoveryLeaseExpiresAt,
        },
      },
      deps,
    );
    expect(reconciled.state).toBe("reconciliation_required");
    if (reconciled.state !== "reconciliation_required") return;
    expect(reconciled.record.result).toBeNull();
    expect(reconciled.record.dispatch).toEqual(afterExpiry!.dispatch);
    expect(reconciled.record.intent).toEqual(admitted.intent);
    expect(reconciled.record.run).toMatchObject({
      id: run.id,
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
      finishedAt: isoInstant(RECOVERY_NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
      attempt: recoveryAttempt,
    });
    expect(reconciled.record.run.reasonDetail).toContain("Reconciliation is required");
    expect(reconciled.record.run.reasonDetail).not.toContain(FINDING_VALUE);
    expectNoArtifactApprovalOrDelivery(reconciled.record.run);
    expect(clockReads).toEqual([
      NOW_MS,
      NOW_MS,
      LEASE_EXPIRED_MS,
      RECOVERY_NOW_MS,
      RECOVERY_NOW_MS,
    ]);

    // No repeated provider read or Editorial POST happened during reconciliation.
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);

    expect(await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id)).toEqual(
      reconciled.record,
    );
    expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, created.job.id, run.id)).toBeNull();
    expect(await listContentJobs(database, { customerId: TENANT, limit: 10 })).toEqual([
      expect.objectContaining({
        id: created.job.id,
        latestOutcome: null,
        latestStage: null,
        latestReasonCode: null,
      }),
    ]);
    const rawAfter = rawAssessmentJson(sqlite, run.id);
    expect(rawAfter.resultJson).toBeNull();
    expect(rawAfter.assessment).toBeNull();
    expect(rawAfter.approvalHash).toBeNull();
    expect(rawAfter.externalEntryId).toBeNull();

    expect(
      await executeResearchAssessmentRun(
        {
          database,
          customerId: TENANT,
          message: recoveredMessage,
          recoveryLease: {
            leaseOwner: recoveryOwner,
            attempt: recoveryAttempt,
            leaseExpiresAt: recoveryLeaseExpiresAt,
          },
        },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });
    expect(timeline).toHaveLength(3);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);
  });

  it("treats pre-start recovery as a safe re-lease: stale original is rejected and the replacement begins with replacement dispatch and completes once", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(database, {
      requestId: "exec-pre-start",
      leaseOwner: "assessment-owner-2",
    });
    const { run, admitted } = created;

    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const provider = providerClient(fetchImpl);
    const editorialCalls: EditorialCall[] = [];
    const receiptScopes: ReceiptReadScope[] = [];
    const deps: ResearchAssessmentExecutorDeps = {
      provider,
      editorial: stubEditorial({ timeline, calls: editorialCalls }),
      trustedReads: trustedReadsFor(run, fixture, { capturedReceiptScopes: receiptScopes }),
      now: () => LEASE_EXPIRED_MS,
    };

    // Expired claimed run cannot begin or call provider/Editorial.
    expect(
      await executeResearchAssessmentRun({ database, customerId: TENANT, message: created.message }, deps),
    ).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(timeline).toEqual([]);
    expect(providerRequests).toEqual([]);
    expect(receiptScopes).toEqual([]);
    expect(editorialCalls).toEqual([]);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id),
    ).toEqual(admitted);

    const sent: ContentJobMessage[] = [];
    const recoveryOutcomes = await recoverExpiredResearchAssessments(
      { database },
      {
        send: async (message) => {
          sent.push(message);
        },
        now: () => LEASE_EXPIRED_MS,
      },
    );
    expect(recoveryOutcomes).toHaveLength(1);
    const recoveryOutcome = recoveryOutcomes[0]!;
    expect(recoveryOutcome.state).toBe("requeued");
    if (recoveryOutcome.state !== "requeued") return;
    const recoveredRun = recoveryOutcome.record.run;
    const recoveredOwner = recoveryOutcome.leaseOwner;
    const recoveredLeaseExpiresAt = recoveredRun.leaseExpiresAt ?? "";
    expect(recoveredOwner).toMatch(/^recover:/);
    expect(recoveredRun).toMatchObject({
      id: run.id,
      outcome: "running",
      stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
      attempt: 2,
      leaseOwner: recoveredOwner,
    });
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id),
    ).toMatchObject({ dispatch: null, result: null, intent: admitted.intent });

    const recoveredMessage = queueMessage(recoveredRun, recoveredOwner);
    expect(sent).toEqual([recoveredMessage]);

    const recoveryDeps: ResearchAssessmentExecutorDeps = {
      ...deps,
      trustedReads: trustedReadsFor(recoveredRun, fixture, {
        capturedReceiptScopes: receiptScopes,
      }),
      now: () => RECOVERY_NOW_MS,
    };
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        recoveryDeps,
      ),
    ).toEqual({ state: "rejected", reason: "lease_mismatch" });
    expect(timeline).toEqual([]);
    expect(providerRequests).toEqual([]);
    expect(editorialCalls).toEqual([]);

    const held = await executeResearchAssessmentRun(
      { database, customerId: TENANT, message: recoveredMessage },
      recoveryDeps,
    );
    expect(held.state).toBe("held");
    if (held.state !== "held") return;
    expect(held.record.result).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    expect(held.record.dispatch).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      leaseOwner: recoveredOwner,
      attempt: 2,
      leaseExpiresAt: recoveredLeaseExpiresAt,
    });
    expect(held.record.intent).toEqual(admitted.intent);
    expect(held.record.run).toMatchObject({
      outcome: "held",
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      attempt: 2,
      finishedAt: isoInstant(RECOVERY_NOW_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expectNoArtifactApprovalOrDelivery(held.record.run);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(receiptScopes).toEqual([
      { tenantId: TENANT, siteId: SITE, runId: INDEPENDENT_RUN_ID },
    ]);
    expect(editorialCalls).toHaveLength(1);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id),
    ).toEqual(held.record);
    expect(rawAssessmentJson(sqlite, run.id)).toMatchObject({
      stage: RESEARCH_ASSESSMENT_HELD_STAGE,
      outcome: "held",
      reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
      assessment: null,
      approvalHash: null,
      externalEntryId: null,
    });
    expect(JSON.parse(rawAssessmentJson(sqlite, run.id).dispatchJson!)).toEqual(held.record.dispatch);
  });

  it("allows exactly one concurrent delivery to begin and rejects a live duplicate without extra calls", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(database, {
      requestId: "exec-race",
      leaseOwner: "assessment-owner-4",
    });
    const { run } = created;
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const realProvider = providerClient(fetchImpl);
    const editorialCalls: EditorialCall[] = [];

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
    const deps: ResearchAssessmentExecutorDeps = {
      provider: blockingProvider,
      editorial: stubEditorial({ timeline, calls: editorialCalls }),
      trustedReads: trustedReadsFor(run, fixture),
      now: () => NOW_MS,
    };

    const firstPromise = executeResearchAssessmentRun(
      { database, customerId: TENANT, message: created.message },
      deps,
    );
    await entered;
    const whileBlocked = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      created.job.id,
      run.id,
    );
    expect(whileBlocked).toMatchObject({
      run: {
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        attempt: 1,
        leaseOwner: "assessment-owner-4",
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "assessment-owner-4",
        attempt: 1,
      },
      result: null,
    });
    expect(providerCalls).toBe(1);
    expect(providerRequests).toEqual([]);
    expect(editorialCalls).toEqual([]);

    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "delivery_in_progress" });
    expect(providerCalls).toBe(1);
    expect(providerRequests).toEqual([]);
    expect(editorialCalls).toEqual([]);

    releaseFirst();
    const held = await firstPromise;
    expect(held.state).toBe("held");
    if (held.state !== "held") return;
    expect(held.record.result).toEqual({
      schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
      decision: "skip",
      reason: "skip_coverage_current",
    });
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
      "editorial:stub:assess",
    ]);
    expect(providerCalls).toBe(1);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);

    expectRejectedTerminalNoFields(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    );
    expect(providerCalls).toBe(1);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toHaveLength(1);
    expect(
      await readResearchAssessmentRunForCustomer(database, TENANT, created.job.id, run.id),
    ).toEqual(held.record);
    expect(
      sqlite.prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?").get(created.job.id),
    ).toEqual({ n: 1 });
  });

  it("compares the validated handoff companion with the trusted provider receipt before any Editorial POST", async () => {
    const fixture = loadFixture();
    const variants: Array<{
      label: string;
      receipt: ValidatedProviderReadReceipt | null;
      expected: { state: "rejected" | "failed"; reason: string };
    }> = [
      {
        label: "companion digest mismatch",
        receipt: baseReceipt({
          companion: { status: "present", digest: `sha256:${"0".repeat(64)}` },
        }),
        expected: { state: "rejected", reason: "provider_receipt_mismatch" },
      },
      {
        label: "companion status mismatch",
        receipt: baseReceipt({ companion: { status: "missing", digest: null } }),
        expected: { state: "rejected", reason: "provider_receipt_mismatch" },
      },
      {
        label: "tenant drift",
        receipt: baseReceipt({ tenantId: OTHER_TENANT }),
        expected: { state: "rejected", reason: "provider_receipt_invalid" },
      },
      {
        label: "question drift",
        receipt: baseReceipt({ question: `${QUESTION} changed` }),
        expected: { state: "rejected", reason: "provider_receipt_invalid" },
      },
      {
        label: "extra field",
        receipt: { ...baseReceipt(), extra: true } as unknown as ValidatedProviderReadReceipt,
        expected: { state: "rejected", reason: "provider_receipt_invalid" },
      },
      {
        label: "missing receipt",
        receipt: null,
        expected: { state: "failed", reason: "provider_receipt_unavailable" },
      },
    ];

    for (const [index, variant] of variants.entries()) {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: `exec-receipt-${index}`,
      });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline);
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: providerClient(fetchImpl),
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.run, fixture, { receipt: variant.receipt }),
          now: () => NOW_MS,
        },
      );
      expect(result, variant.label).toEqual(variant.expected);
      expect(timeline, variant.label).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
      ]);
      expect(requests, variant.label).toHaveLength(2);
      expect(editorialCalls, variant.label).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.run.id,
      );
      expect(stored, variant.label).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          finishedAt: isoInstant(NOW_MS),
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-1",
          attempt: 1,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail, variant.label).toContain("No recommendation was recorded");
      expect(stored!.run.reasonDetail, variant.label).not.toContain(FINDING_VALUE);
      expect(stored!.run.reasonDetail, variant.label).not.toContain("provider_receipt");
      expect(rawAssessmentJson(sqlite, created.run.id).resultJson, variant.label).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }
  });

  it("rejects expiry during the provider GETs before Editorial POST, then reconciles without a POST", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(database, {
      requestId: "exec-expiry-during-gets",
      leaseOwner: "assessment-owner-8",
    });
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const realProvider = providerClient(fetchImpl);
    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const editorialCalls: EditorialCall[] = [];
    const provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial"> = {
      async readCompletedRunForEditorial(expected) {
        const result = await realProvider.readCompletedRunForEditorial(expected);
        currentNow = LEASE_EXPIRED_MS;
        return result;
      },
    };
    const deps: ResearchAssessmentExecutorDeps = {
      provider,
      editorial: stubEditorial({ timeline, calls: editorialCalls }),
      trustedReads: trustedReadsFor(created.run, fixture),
      now: () => {
        clockReads.push(currentNow);
        return currentNow;
      },
    };

    const result = await executeResearchAssessmentRun(
      { database, customerId: TENANT, message: created.message },
      deps,
    );
    expect(result).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
    const inflight = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(inflight).toMatchObject({
      run: {
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        attempt: 1,
        leaseOwner: "assessment-owner-8",
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "assessment-owner-8",
        attempt: 1,
      },
      result: null,
    });
    expect(rawAssessmentJson(sqlite, created.run.id).resultJson).toBeNull();

    const recoverySend = vi.fn(async () => {
      throw new Error("inflight recovery must not enqueue");
    });
    const recoveryOutcomes = await recoverExpiredResearchAssessments(
      { database },
      { send: recoverySend, now: () => LEASE_EXPIRED_MS },
    );
    expect(recoverySend).not.toHaveBeenCalled();
    expect(recoveryOutcomes).toHaveLength(1);
    const recovered = recoveryOutcomes[0]!;
    expect(recovered.state).toBe("reconciled");
    if (recovered.state !== "reconciled") return;
    expect(recovered.record.result).toBeNull();
    expect(recovered.record.dispatch).toEqual(inflight!.dispatch);
    expect(recovered.record.run).toMatchObject({
      id: created.run.id,
      stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
      outcome: "held",
      reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
      attempt: 2,
      finishedAt: isoInstant(LEASE_EXPIRED_MS),
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    currentNow = RECOVERY_NOW_MS;
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
  });

  it("directly reconciles a recovery during the provider GETs before Editorial POST with zero POST or enqueue", async () => {
    const { database, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(database, {
      requestId: "exec-recovery-during-gets",
      leaseOwner: "assessment-owner-9",
    });
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const realProvider = providerClient(fetchImpl);
    let currentNow = NOW_MS;
    const clockReads: number[] = [];
    const editorialCalls: EditorialCall[] = [];
    const recoverySend = vi.fn(async () => {
      throw new Error("inflight recovery must not enqueue");
    });
    const provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial"> = {
      async readCompletedRunForEditorial(expected) {
        const result = await realProvider.readCompletedRunForEditorial(expected);
        const recovered = await recoverExpiredResearchAssessments(
          { database },
          { send: recoverySend, now: () => LEASE_EXPIRED_MS },
        );
        expect(recovered).toEqual([
          expect.objectContaining({ runId: created.run.id, state: "reconciled" }),
        ]);
        currentNow = RECOVERY_NOW_MS;
        return result;
      },
    };
    const deps: ResearchAssessmentExecutorDeps = {
      provider,
      editorial: stubEditorial({ timeline, calls: editorialCalls }),
      trustedReads: trustedReadsFor(created.run, fixture),
      now: () => {
        clockReads.push(currentNow);
        return currentNow;
      },
    };

    const result = await executeResearchAssessmentRun(
      { database, customerId: TENANT, message: created.message },
      deps,
    );
    expect(result).toEqual({ state: "rejected", reason: "already_terminal" });
    expect(recoverySend).not.toHaveBeenCalled();
    expect(clockReads).toEqual([NOW_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
    const terminal = await readResearchAssessmentRunForCustomer(
      database,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(terminal).toMatchObject({
      run: {
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "assessment-owner-9",
        attempt: 1,
      },
      result: null,
    });
    expect(rawAssessmentJson(sqlite, created.run.id).resultJson).toBeNull();

    currentNow = RECOVERY_NOW_MS;
    expect(
      await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      ),
    ).toEqual({ state: "rejected", reason: "terminal" });
    expect(clockReads).toEqual([NOW_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
  });

  it("samples the post-GET fence clock after the awaited scoped read so a delayed read crossing expiry makes zero POST", async () => {
    const { database: baseDatabase, sqlite } = assessmentDatabase();
    seedTwoTenants(sqlite);
    const fixture = loadFixture();
    const created = await admitDispatchedRun(baseDatabase, {
      requestId: "exec-delayed-read",
      leaseOwner: "assessment-owner-10",
    });
    const timeline: string[] = [];
    const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
    const realProvider = providerClient(fetchImpl);
    let currentNow = NOW_MS;
    let armed = false;
    let delayTriggered = false;
    let releaseRead!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let enteredRead!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredRead = resolve;
    });
    const database = delayedFirstDatabase(
      baseDatabase,
      () => armed && !delayTriggered,
      async () => {
        delayTriggered = true;
        currentNow = LEASE_EXPIRED_MS;
        enteredRead();
        await gate;
      },
    );
    const provider: Pick<HttpMarketIntelligenceClient, "readCompletedRunForEditorial"> = {
      async readCompletedRunForEditorial(expected) {
        const result = await realProvider.readCompletedRunForEditorial(expected);
        armed = true;
        return result;
      },
    };
    const editorialCalls: EditorialCall[] = [];
    const clockReads: number[] = [];
    const pending = executeResearchAssessmentRun(
      { database, customerId: TENANT, message: created.message },
      {
        provider,
        editorial: stubEditorial({ timeline, calls: editorialCalls }),
        trustedReads: trustedReadsFor(created.run, fixture),
        now: () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      },
    );

    await entered;
    expect(delayTriggered).toBe(true);
    expect(timeline).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
    releaseRead();
    const result = await pending;

    expect(result).toEqual({ state: "rejected", reason: "lease_expired" });
    expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_MS]);
    expect(timeline).toEqual([
      `provider:GET:${fixture.requests.legacy.path}`,
      `provider:GET:${fixture.requests.companion.path}`,
    ]);
    expect(providerRequests).toHaveLength(2);
    expect(editorialCalls).toEqual([]);
    const stored = await readResearchAssessmentRunForCustomer(
      baseDatabase,
      TENANT,
      created.job.id,
      created.run.id,
    );
    expect(stored).toMatchObject({
      run: {
        outcome: "running",
        stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
        attempt: 1,
        leaseOwner: "assessment-owner-10",
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      },
      dispatch: {
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner: "assessment-owner-10",
        attempt: 1,
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      },
      result: null,
    });
    expect(rawAssessmentJson(sqlite, created.run.id).resultJson).toBeNull();
    expectNoArtifactApprovalOrDelivery(stored!.run);
  });

  it("validates the returned Editorial assessment tenant and run before persistence", async () => {
    const fixture = loadFixture();
    const variants: Array<{
      label: string;
      responseTenantId?: string;
      responseRunId?: string;
    }> = [
      { label: "wrong tenant", responseTenantId: OTHER_TENANT },
      { label: "wrong run", responseRunId: "run_other" },
    ];
    for (const [index, variant] of variants.entries()) {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: `exec-scope-${index}`,
      });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline);
      const editorialCalls: EditorialCall[] = [];
      const clockReads: number[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: providerClient(fetchImpl),
          editorial: stubEditorial({
            timeline,
            calls: editorialCalls,
            responseTenantId: variant.responseTenantId,
            responseRunId: variant.responseRunId,
          }),
          trustedReads: trustedReadsFor(created.run, fixture),
          now: () => {
            clockReads.push(NOW_MS);
            return NOW_MS;
          },
        },
      );
      expect(result, variant.label).toEqual({
        state: "failed",
        reason: "editorial_scope_mismatch",
      });
      expect(clockReads, variant.label).toEqual([NOW_MS, NOW_MS, NOW_MS]);
      expect(timeline, variant.label).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:stub:assess",
      ]);
      expect(requests, variant.label).toHaveLength(2);
      expect(editorialCalls, variant.label).toHaveLength(1);
      expect(editorialCalls[0]!.inputKeys, variant.label).toEqual([
        "handoff",
        "runId",
        "tenantId",
      ]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.run.id,
      );
      expect(stored, variant.label).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          finishedAt: isoInstant(NOW_MS),
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-1",
          attempt: 1,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail, variant.label).toContain("No recommendation was recorded");
      if (variant.responseTenantId) {
        expect(stored!.run.reasonDetail, variant.label).not.toContain(variant.responseTenantId);
      }
      expect(stored!.run.reasonDetail, variant.label).not.toContain("run_other");
      expect(rawAssessmentJson(sqlite, created.run.id).resultJson, variant.label).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }
  });

  it("self-interrupts post-begin receipt, provider, malformed and Editorial failures safely without details or recommendation", async () => {
    const fixture = loadFixture();

    // Trusted receipt read failure happens after provider GETs and before any Editorial call.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, { requestId: "exec-receipt-fail" });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline);
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: providerClient(fetchImpl),
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture, { receiptError: true }),
          now: () => NOW_MS,
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_receipt_unavailable" });
      expect(requests).toHaveLength(2);
      expect(editorialCalls).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          finishedAt: isoInstant(NOW_MS),
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-1",
          attempt: 1,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).toContain("No recommendation was recorded");
      expect(stored!.run.reasonDetail).not.toContain("receipt read outage");
      expect(stored!.run.reasonDetail).not.toContain("provider_receipt_unavailable");
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }

    // Provider HTTP failure happens after begin; no Editorial POST, no result, safe interruption.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-provider-fail",
        leaseOwner: "assessment-owner-6",
      });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline, {
        failLegacyStatus: 500,
      });
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: providerClient(fetchImpl),
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_not_validated" });
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe("GET");
      expect(editorialCalls).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          finishedAt: isoInstant(NOW_MS),
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-6",
          attempt: 1,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).not.toContain("500");
      expect(stored!.run.reasonDetail).not.toContain("PROVIDER_DOWN");
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }

    // Provider transport throw is also safely interrupted without exposing the error text.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-provider-throw",
        leaseOwner: "assessment-owner-6b",
      });
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: {
            async readCompletedRunForEditorial() {
              throw new Error("fixture secret provider transport failure");
            },
          },
          editorial: stubEditorial({ calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_unavailable" });
      expect(editorialCalls).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).not.toContain("secret provider transport failure");
      expect(stored!.run.reasonDetail).not.toContain("provider_unavailable");
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }

    // Malformed provider companion response after both GETs is safely interrupted, no POST.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-provider-malformed",
        leaseOwner: "assessment-owner-6c",
      });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline, {
        malformedCompanion: true,
      });
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: providerClient(fetchImpl),
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_not_validated" });
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
      ]);
      expect(requests).toHaveLength(2);
      expect(editorialCalls).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).not.toContain("not-json");
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }

    // Editorial failure after the provider GETs self-interrupts without result or details; the
    // safe summary/receipt report fixed Interrupted, and a duplicate makes no further calls.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-editorial-fail",
        leaseOwner: "assessment-owner-7",
      });
      const timeline: string[] = [];
      const { fetchImpl, requests } = serveProviderFixture(fixture, timeline);
      const editorialCalls: EditorialCall[] = [];
      const deps: ResearchAssessmentExecutorDeps = {
        provider: providerClient(fetchImpl),
        editorial: stubEditorial({
          timeline,
          calls: editorialCalls,
          failure: "unavailable",
        }),
        trustedReads: trustedReadsFor(created.admitted.run, fixture),
        now: () => NOW_MS,
      };
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      );
      expect(result).toEqual({ state: "failed", reason: "editorial_unavailable" });
      expect(requests).toHaveLength(2);
      expect(editorialCalls).toHaveLength(1);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          reasonDetail: expect.stringContaining("No recommendation was recorded"),
          finishedAt: isoInstant(NOW_MS),
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-7",
          attempt: 1,
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).not.toContain("fixture outage");
      expect(stored!.run.reasonDetail).not.toContain("editorial_unavailable");
      expect(stored!.run.reasonDetail).not.toContain(FINDING_VALUE);
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);

      const summary = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
        () => NOW_MS,
      );
      const expected = {
        state: "available",
        summary: {
          status: "interrupted",
          title: "Interrupted",
          detail:
            "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
        },
      } as const;
      expect(summary).toEqual(expected);
      const receipt = await loadResearchAssessmentReceipt(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
        () => NOW_MS,
      );
      expect(receipt).toEqual(expected);
      const html = renderToStaticMarkup(ResearchAssessmentReceipt({ receipt }));
      expect(html).toContain("Interrupted");
      expect(html).toContain(
        "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
      );
      expect(html).not.toContain("Assessing");
      expect(html).not.toContain("Queued");
      expect(html).not.toContain("fixture outage");
      expect(html).not.toContain("provider-secret-token");
      expect(html).not.toContain("<form");
      expect(html).not.toContain("<button");
      expect(html).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);

      const duplicate = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      );
      expect(duplicate).toEqual({ state: "rejected", reason: "terminal" });
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:stub:assess",
      ]);
      expect(requests).toHaveLength(2);
      expect(editorialCalls).toHaveLength(1);
      const recoverySend = vi.fn(async () => undefined);
      expect(
        await recoverExpiredResearchAssessments(
          { database },
          { send: recoverySend, now: () => LEASE_EXPIRED_MS },
        ),
      ).toEqual([]);
      expect(recoverySend).not.toHaveBeenCalled();
      expect(
        await readResearchAssessmentRunForCustomer(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toEqual(stored);
    }
  });

  it("preserves expiry, recovered ambiguity and terminal result fences on post-begin failure", async () => {
    const fixture = loadFixture();

    // Expiry before the failure's self-interrupt leaves the inflight row ambiguous for recovery.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-fail-expiry",
        leaseOwner: "assessment-owner-11",
      });
      const timeline: string[] = [];
      const editorialCalls: EditorialCall[] = [];
      const clockReads: number[] = [];
      let currentNow = NOW_MS;
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: {
            async readCompletedRunForEditorial() {
              currentNow = LEASE_EXPIRED_MS;
              throw new Error("provider failure after expiry");
            },
          },
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => {
            clockReads.push(currentNow);
            return currentNow;
          },
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_unavailable" });
      expect(clockReads).toEqual([NOW_MS, LEASE_EXPIRED_MS]);
      expect(timeline).toEqual([]);
      expect(editorialCalls).toEqual([]);
      const inflight = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(inflight).toMatchObject({
        run: {
          outcome: "running",
          stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
          attempt: 1,
          leaseOwner: "assessment-owner-11",
          leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
          reasonCode: null,
          reasonDetail: null,
          finishedAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-11",
          attempt: 1,
          leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
        },
        result: null,
      });
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).toBeNull();
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
          () => LEASE_EXPIRED_MS,
        ),
      ).toMatchObject({
        state: "available",
        summary: { status: "reconciliation_required", title: "Interrupted" },
      });

      const recoverySend = vi.fn(async () => {
        throw new Error("inflight recovery must not enqueue");
      });
      const outcomes = await recoverExpiredResearchAssessments(
        { database },
        { send: recoverySend, now: () => LEASE_EXPIRED_MS },
      );
      expect(recoverySend).not.toHaveBeenCalled();
      expect(outcomes).toEqual([
        expect.objectContaining({ runId: created.admitted.run.id, state: "reconciled" }),
      ]);
      const reconciled = outcomes[0]!;
      if (reconciled.state !== "reconciled") return;
      expect(reconciled.record.run).toMatchObject({
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect(reconciled.record.result).toBeNull();
      expect(timeline).toEqual([]);
      expect(editorialCalls).toEqual([]);
    }

    // A recovery rotation racing the failure preserves the recovered inflight ambiguity; the
    // stale self-interrupt loses and the explicit recovery lease reconciles later with no calls.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-fail-recovered",
        leaseOwner: "assessment-owner-12",
      });
      const timeline: string[] = [];
      const editorialCalls: EditorialCall[] = [];
      const clockReads: number[] = [];
      let currentNow = NOW_MS;
      let rotated: ResearchAssessmentLeaseRotationDiagnostic | null = null;
      const recoverySend = vi.fn(async () => undefined);
      let providerCalls = 0;
      const deps: ResearchAssessmentExecutorDeps = {
        provider: {
          async readCompletedRunForEditorial() {
            providerCalls += 1;
            await recoverExpiredResearchAssessments(
              { database },
              {
                send: recoverySend,
                now: () => LEASE_EXPIRED_MS,
                afterLeaseRotation: (entry) => {
                  rotated = entry;
                  throw new Error("simulated crash after rotation");
                },
              },
            );
            currentNow = RECOVERY_NOW_MS;
            throw new Error("provider failure after recovery rotation");
          },
        },
        editorial: stubEditorial({ timeline, calls: editorialCalls }),
        trustedReads: trustedReadsFor(created.admitted.run, fixture),
        now: () => {
          clockReads.push(currentNow);
          return currentNow;
        },
      };
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        deps,
      );
      expect(result).toEqual({ state: "failed", reason: "provider_unavailable" });
      expect(providerCalls).toBe(1);
      expect(clockReads).toEqual([NOW_MS, RECOVERY_NOW_MS]);
      expect(recoverySend).not.toHaveBeenCalled();
      expect(timeline).toEqual([]);
      expect(editorialCalls).toEqual([]);
      expect(rotated).not.toBeNull();
      if (!rotated) return;
      const recoveryLease = rotated as ResearchAssessmentLeaseRotationDiagnostic;
      const recovered = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(recovered).toMatchObject({
        run: {
          outcome: "running",
          stage: RESEARCH_ASSESSMENT_INFLIGHT_STAGE,
          attempt: 2,
          leaseOwner: recoveryLease.leaseOwner,
          leaseExpiresAt: recoveryLease.leaseExpiresAt,
          reasonCode: null,
          finishedAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-12",
          attempt: 1,
        },
        result: null,
      });
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
          () => RECOVERY_NOW_MS,
        ),
      ).toMatchObject({
        state: "available",
        summary: { status: "reconciliation_required", title: "Interrupted" },
      });

      const recoveredMessage = queueMessage(recovered!.run, recoveryLease.leaseOwner);
      const reconciled = await executeResearchAssessmentRun(
        {
          database,
          customerId: TENANT,
          message: recoveredMessage,
          recoveryLease: {
            leaseOwner: recoveryLease.leaseOwner,
            attempt: recoveryLease.attempt,
            leaseExpiresAt: recoveryLease.leaseExpiresAt,
          },
        },
        deps,
      );
      expect(reconciled.state).toBe("reconciliation_required");
      if (reconciled.state !== "reconciliation_required") return;
      expect(reconciled.record.result).toBeNull();
      expect(reconciled.record.run).toMatchObject({
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect(providerCalls).toBe(1);
      expect(timeline).toEqual([]);
      expect(editorialCalls).toEqual([]);
    }

    // A terminal recommendation recorded concurrently is never overwritten by the failure stop.
    {
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const created = await admitDispatchedRun(database, {
        requestId: "exec-fail-terminal-race",
        leaseOwner: "assessment-owner-13",
      });
      const timeline: string[] = [];
      const editorialCalls: EditorialCall[] = [];
      const result = await executeResearchAssessmentRun(
        { database, customerId: TENANT, message: created.message },
        {
          provider: {
            async readCompletedRunForEditorial() {
              const recorded = await recordResearchAssessmentResult(
                database,
                {
                  customerId: TENANT,
                  jobId: created.job.id,
                  runId: created.admitted.run.id,
                  leaseOwner: "assessment-owner-13",
                  attempt: 1,
                  leaseExpiresAt: created.admitted.run.leaseExpiresAt ?? "",
                  result: {
                    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
                    decision: "skip",
                    reason: "skip_coverage_current",
                  },
                },
                () => (NOW_MS),
              );
              expect(recorded.state).toBe("recorded");
              throw new Error("provider failure after terminal result");
            },
          },
          editorial: stubEditorial({ timeline, calls: editorialCalls }),
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
      );
      expect(result).toEqual({ state: "failed", reason: "provider_unavailable" });
      expect(timeline).toEqual([]);
      expect(editorialCalls).toEqual([]);
      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_HELD_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: "assessment-owner-13",
          attempt: 1,
        },
        result: {
          schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
          decision: "skip",
          reason: "skip_coverage_current",
        },
      });
      expect(rawAssessmentJson(sqlite, created.admitted.run.id).resultJson).not.toBeNull();
      expectNoArtifactApprovalOrDelivery(stored!.run);
    }
  });
});

describeCrossRepo(
  "Platform research assessment executor with real Editorial resolver bridge (configured)",
  () => {
    it("proves the unregistered action boundary -> captured dispatch -> router -> executor -> page receipt through durable mapping digest, begin, two provider GETs and one Editorial POST", async () => {
      const checkout = requireEditorialCheckout();
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const fixture = loadFixture();
      const digest = await fixtureDigest(fixture);
      const job = await createManualJob(database);
      const requestForm = () => {
        const form = new FormData();
        form.set("requestId", "exec-acceptance");
        return form;
      };
      // Denial and wrong-scope requests stop at trusted authorization before DB or resolver.
      const deniedCalls = { db: 0, resolve: 0, send: 0 };
      const deniedDeps = {
        db: async () => {
          deniedCalls.db += 1;
          return database;
        },
        resolveAssignment: async () => {
          deniedCalls.resolve += 1;
          return [resolvedAssignmentCandidate(fixture, job)];
        },
        send: async () => {
          deniedCalls.send += 1;
        },
      };
      await expect(
        requestManualResearchAssessmentAction("all", job.id, requestForm(), {
          ...deniedDeps,
          requireAccess: async () => ({
            sub: "fixture-operator",
            role: "operator",
            exp: 2_000_000_000,
          }),
        }),
      ).resolves.toEqual({
        kind: "error",
        error: MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR,
      });
      await expect(
        requestManualResearchAssessmentAction(TENANT, job.id, requestForm(), {
          ...deniedDeps,
          requireAccess: async () => ({
            sub: "other-owner",
            role: "customer",
            customerId: OTHER_TENANT,
            exp: 2_000_000_000,
          }),
        }),
      ).resolves.toEqual({
        kind: "error",
        error: MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR,
      });
      expect(deniedCalls).toEqual({ db: 0, resolve: 0, send: 0 });

      const captured: ContentJobMessage[] = [];
      const resolutionScopes: ResearchAssessmentAssignmentResolutionScope[] = [];
      const events: string[] = [];
      const actionOutcome = await requestManualResearchAssessmentAction(
        TENANT,
        job.id,
        requestForm(),
        {
          requireAccess: async (customerId) => {
            events.push(`auth:${customerId}`);
            return {
              sub: "fixture-owner",
              role: "customer",
              customerId,
              exp: 2_000_000_000,
            };
          },
          db: async () => {
            events.push("db");
            return database;
          },
          resolveAssignment: async (scope) => {
            events.push("resolve");
            resolutionScopes.push(scope);
            return [resolvedAssignmentCandidate(fixture, job)];
          },
          send: async (message) => {
            events.push("send");
            captured.push(message);
          },
          now: () => NOW_MS,
        },
      );
      expect(actionOutcome.kind).toBe("redirect");
      if (actionOutcome.kind !== "redirect") return;
      expect(events).toEqual([`auth:${TENANT}`, "db", "resolve", "send"]);
      expect(Object.keys(actionOutcome).sort()).toEqual(["kind", "location"]);
      const receiptLocation = actionOutcome.location;
      const executionId =
        new URL(receiptLocation, "https://platform.test").searchParams.get(
          RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
        ) ?? "";
      expect(executionId).not.toBe("");
      expect(receiptLocation).toBe(`/c/${TENANT}/jobs/${job.id}?assessment=${executionId}`);
      expect(resolutionScopes).toEqual([
        {
          customerId: TENANT,
          jobId: job.id,
          definitionRevision: job.revision,
          siteId: SITE,
        },
      ]);
      expect(captured).toHaveLength(1);
      const message = captured[0]!;
      expect(isContentJobMessage(message)).toBe(true);
      expect(message).toEqual({
        kind: "content-job",
        version: 1,
        executionId,
        definitionRevision: job.revision,
        leaseOwner: expect.stringMatching(/^assessment:/),
      });
      const admittedRecord = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        executionId,
      );
      expect(admittedRecord).not.toBeNull();
      if (!admittedRecord) return;
      const leaseOwner = admittedRecord.run.leaseOwner ?? "";
      expect(leaseOwner).toBe(message.leaseOwner);
      expect(leaseOwner).toMatch(/^assessment:/);
      expect(admittedRecord).toMatchObject({
        run: {
          id: executionId,
          jobId: job.id,
          outcome: "running",
          stage: RESEARCH_ASSESSMENT_CLAIMED_STAGE,
          attempt: 1,
          leaseOwner,
        },
        dispatch: null,
        result: null,
      });
      // The action has already returned the exact receipt link while the queue message sits
      // captured and unconsumed: no provider, lookup or Editorial call has been made.
      const replayCalls = { resolve: 0, send: 0 };
      const replayOutcome = await requestManualResearchAssessmentAction(
        TENANT,
        job.id,
        requestForm(),
        {
          requireAccess: async () => ({
            sub: "fixture-owner",
            role: "customer",
            customerId: TENANT,
            exp: 2_000_000_000,
          }),
          db: async () => database,
          resolveAssignment: async () => {
            replayCalls.resolve += 1;
            throw new Error("replayed action must not resolve a changed mapping");
          },
          send: async () => {
            replayCalls.send += 1;
            throw new Error("replayed action must not send another message");
          },
          now: () => NOW_MS + 60_000,
        },
      );
      expect(replayOutcome).toEqual({ kind: "redirect", location: receiptLocation });
      expect(replayCalls).toEqual({ resolve: 0, send: 0 });
      expect(resolutionScopes).toHaveLength(1);
      expect(captured).toHaveLength(1);
      expect(
        await readResearchAssessmentRunForCustomer(database, TENANT, job.id, executionId),
      ).toEqual(admittedRecord);
      const created = {
        job,
        admitted: admittedRecord,
        run: admittedRecord.run,
        message,
      };

      const timeline: string[] = [];
      const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
      const provider = providerClient(fetchImpl);
      // Separate trusted reads used only by the Editorial fetch bridge to call Platform's
      // authenticated lookup service handler independently of the executor.
      const lookupReads = syntheticReads();
      const lookupCalls = lookupReads.calls;
      const editorialRequests: CapturedEditorialRequest[] = [];
      const bridgeResponses: BridgeAssessmentResponse[] = [];
      const bridgeLookups: ResearchAssessmentLookupResponse[] = [];
      const lookupServiceRequests: CapturedLookupServiceRequest[] = [];
      const lookupServiceResponses: CapturedLookupServiceResponse[] = [];
      const editorialClient = createBridgeEditorialClient({
        checkout,
        timeline,
        editorialRequests,
        bridgeResponses,
        bridgeLookups,
        lookupServiceRequests,
        lookupServiceResponses,
        lookupReads: lookupReads.reads,
      });
      const mappingScopes: ResearchAssessmentMappingScope[] = [];
      const receiptScopes: ReceiptReadScope[] = [];
      const clockReads: number[] = [];
      let genericCalls = 0;
      const genericExecutor: ContentJobQueueGenericExecutor = async () => {
        genericCalls += 1;
        throw new Error("generic executor must not be called for an assessment");
      };
      const receiptHref = researchAssessmentReceiptHref(
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(receiptHref).toBe(
        `/c/${TENANT}/jobs/${created.job.id}?assessment=${created.admitted.run.id}`,
      );
      expect(receiptLocation).toBe(receiptHref);
      const receiptExecutionId =
        new URL(receiptHref, "https://platform.test").searchParams.get(
          RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
        ) ?? "";
      expect(receiptExecutionId).toBe(created.admitted.run.id);
      const beforeReceipt = await loadResearchAssessmentReceipt(
        database,
        TENANT,
        created.job.id,
        receiptExecutionId,
        () => NOW_MS,
      );
      expect(beforeReceipt).toEqual({
        state: "available",
        summary: {
          status: "queued",
          title: "Queued",
          detail: "The Editorial research assessment is waiting to start.",
        },
      });
      const beforeReceiptHtml = renderToStaticMarkup(
        ResearchAssessmentReceipt({ receipt: beforeReceipt }),
      );
      expect(beforeReceiptHtml).toContain("Queued");
      expect(beforeReceiptHtml).toContain(
        "The Editorial research assessment is waiting to start.",
      );
      expect(beforeReceiptHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(beforeReceiptHtml).not.toContain("<form");
      expect(beforeReceiptHtml).not.toContain("<button");
      for (const forbidden of [
        created.job.id,
        created.admitted.run.id,
        TENANT,
        SITE,
        OWNER,
        leaseOwner,
        FINDING_VALUE,
        PROVIDER_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        ASSIGNMENT_ID,
        PROFILE_ID,
        "research_assessment",
        "skip_coverage_current",
      ]) {
        expect(beforeReceiptHtml).not.toContain(forbidden);
      }
      pageMocks.database = database;
      const beforePageHtml = renderToStaticMarkup(
        await JobDetailPage({
          params: Promise.resolve({ customerId: TENANT, jobId: created.job.id }),
          searchParams: Promise.resolve({ assessment: receiptExecutionId }),
        }),
      );
      expect(beforePageHtml).toContain("Queued");
      expect(beforePageHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(beforePageHtml).not.toContain("<form");
      expect(beforePageHtml).not.toContain("<button");
      expect(beforePageHtml).not.toContain("Run now");
      expect(beforePageHtml).not.toContain(created.job.instruction);
      expect(beforePageHtml).not.toContain(created.job.id);
      expect(beforePageHtml).not.toContain(created.admitted.run.id);
      expect(timeline).toEqual([]);
      expect(providerRequests).toHaveLength(0);
      expect(editorialRequests).toHaveLength(0);
      expect(bridgeResponses).toHaveLength(0);
      expect(bridgeLookups).toHaveLength(0);
      expect(lookupServiceRequests).toHaveLength(0);
      expect(lookupServiceResponses).toHaveLength(0);
      expect(lookupCalls).toHaveLength(0);
      const routerDeps: ContentJobQueueRouterDeps = {
        assessment: {
          provider,
          editorial: editorialClient,
          trustedReads: trustedReadsFor(created.admitted.run, fixture, {
            capturedScopes: mappingScopes,
            capturedReceiptScopes: receiptScopes,
          }),
          now: () => {
            clockReads.push(NOW_MS);
            return NOW_MS;
          },
        },
        genericExecutor,
        now: () => NOW_MS,
      };
      const routed = await routeContentJobMessage(
        { database, message: created.message },
        routerDeps,
      );
      expect(routed.route).toBe("assessment");
      if (routed.route !== "assessment") return;
      expect(genericCalls).toBe(0);
      const result = routed.outcome;

      expect(result.state).toBe("held");
      if (result.state !== "held") return;
      const held = result.record;
      expect(held.result).toEqual({
        schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        decision: "skip",
        reason: "skip_coverage_current",
      });
      expect(held.dispatch).toEqual({
        schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
        leaseOwner,
        attempt: 1,
        leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
      });
      expect(held.intent).toMatchObject({
        assignmentDigest: digest,
        providerAssignment: PROVIDER_ASSIGNMENT,
      });
      expect(held.run).toMatchObject({
        id: created.admitted.run.id,
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_HELD_STAGE,
        reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
        finishedAt: isoInstant(NOW_MS),
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect(clockReads).toEqual([NOW_MS, NOW_MS, NOW_MS]);
      expect(mappingScopes).toHaveLength(1);
      expect(mappingScopes[0]).toMatchObject({
        ownerId: TENANT,
        jobId: created.job.id,
        executionId: created.admitted.run.id,
        assignmentId: ASSIGNMENT_ID,
        providerRunId: INDEPENDENT_RUN_ID,
      });
      expect(receiptScopes).toEqual([
        { tenantId: TENANT, siteId: SITE, runId: INDEPENDENT_RUN_ID },
      ]);

      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
      ]);
      expect(providerRequests).toHaveLength(2);
      expect(
        providerRequests.every(
          (request) =>
            request.method === "GET" &&
            request.authorization === `Bearer ${PROVIDER_TOKEN}`,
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
      expect(lookupServiceRequests).toHaveLength(1);
      const callbackRequest = lookupServiceRequests[0]!;
      expect(callbackRequest).toMatchObject({
        method: "POST",
        url: `${LOOKUP_SERVICE_BASE_URL}${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}`,
        path: RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH,
        authorization: `Bearer ${LOOKUP_SERVICE_TOKEN}`,
        accept: "application/json",
        contentType: "application/json",
      });
      const callbackBody = JSON.parse(callbackRequest.body) as Record<string, unknown>;
      expect(callbackBody).toEqual({ tenantId: TENANT, runId: INDEPENDENT_RUN_ID });
      expect(Object.keys(callbackBody).sort()).toEqual(["runId", "tenantId"]);
      expect(lookupServiceResponses).toHaveLength(1);
      expect(lookupServiceResponses[0]!.status).toBe(200);
      expect(JSON.parse(lookupServiceResponses[0]!.body)).toEqual(bridgeLookups[0]);
      expect(JSON.stringify(bridgeResponses)).not.toContain(LOOKUP_SERVICE_TOKEN);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeResponses[0]!.status).toBe(200);
      expect(bridgeResponses[0]!.lookup_transport_responses).toEqual(lookupServiceResponses);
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
      expect(editorialRequest.body).not.toContain(PROFILE_ID);
      expect(editorialRequest.body).not.toContain(COVERAGE_SNAPSHOT_ID);
      expect(editorialRequest.body).not.toContain(PROVIDER_TOKEN);
      expect(editorialRequest.body).not.toContain(EDITORIAL_WRITE_TOKEN);

      expect(
        await readResearchAssessmentRunForCustomer(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toEqual(held);
      expect(
        await readContentJobRunForCustomer(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toEqual(held.run);
      expect(await readContentJob(database, OTHER_TENANT, created.job.id)).toBeNull();
      expect(
        await readContentJobRunForCustomer(
          database,
          OTHER_TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toBeNull();
      expect(await readResearchAssessmentRunForCustomer(database, OTHER_TENANT, created.job.id, created.admitted.run.id)).toBeNull();
      expect(await listContentJobs(database, { customerId: TENANT, limit: 10 })).toEqual([
        expect.objectContaining({
          id: created.job.id,
          latestOutcome: null,
          latestStage: null,
          latestReasonCode: null,
        }),
      ]);
      expectNoArtifactApprovalOrDelivery(held.run);
      const raw = rawAssessmentJson(sqlite, created.admitted.run.id);
      expect(raw).toMatchObject({
        stage: RESEARCH_ASSESSMENT_HELD_STAGE,
        outcome: "held",
        reasonCode: RESEARCH_ASSESSMENT_RESULT_REASON_CODE,
        assessment: null,
        approvalHash: null,
        externalEntryId: null,
      });
      expect(JSON.parse(raw.resultJson!)).toEqual({
        schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        decision: "skip",
        reason: "skip_coverage_current",
      });
      expect(JSON.parse(raw.dispatchJson!)).toEqual(held.dispatch);
      expect(JSON.parse(raw.intentJson!)).toMatchObject({ assignmentDigest: digest });
      expect(raw.intentJson).not.toContain(FINDING_VALUE);
      expect(raw.resultJson).not.toContain(FINDING_VALUE);

      // The scoped Jobs summary reads the completed result safely with zero new service calls.
      const summary = await readResearchAssessmentJobSummary(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
        () => NOW_MS,
      );
      expect(summary).toEqual({
        state: "available",
        summary: {
          status: "skip",
          title: "Editorial suggests no action",
          detail: "Editorial's research assessment recommends no editorial action for this topic.",
        },
      });
      const summaryText = JSON.stringify(summary);
      expect(summaryText).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      for (const forbidden of [
        FINDING_VALUE,
        "skip_coverage_current",
        OWNER,
        leaseOwner,
        PROVIDER_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        ASSIGNMENT_ID,
        PROFILE_ID,
        RESEARCH_ASSESSMENT_RESULT_SCHEMA,
        RESEARCH_ASSESSMENT_INTENT_SCHEMA,
        RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
      ]) {
        expect(summaryText).not.toContain(forbidden);
      }
      expect(
        await readResearchAssessmentJobSummary(
          database,
          OTHER_TENANT,
          created.job.id,
          created.admitted.run.id,
          () => NOW_MS,
        ),
      ).toEqual({ state: "rejected", reason: "not_found" });

      // A newer run now exists on the same job; the same scoped link for the completed execution
      // still renders its Editorial recommendation and adds no service calls.
      const newerAdmitted = await admitResearchAssessmentRun(
        database,
        await admissionInput(created.job, {
          requestId: "exec-acceptance-newer",
          leaseOwner: "newer-assessment-owner",
        }),
        NOW_MS + 60_000,
      );
      expect(newerAdmitted.status).toBe("claimed");
      expect(newerAdmitted.record.run.id).not.toBe(created.admitted.run.id);
      expect((await readContentJobRuns(database, created.job.id, { limit: 1 }))[0]?.id).toBe(
        newerAdmitted.record.run.id,
      );
      const afterReceipt = await loadResearchAssessmentReceipt(
        database,
        TENANT,
        created.job.id,
        receiptExecutionId,
        () => NOW_MS,
      );
      expect(afterReceipt).toEqual({
        state: "available",
        summary: {
          status: "skip",
          title: "Editorial suggests no action",
          detail: "Editorial's research assessment recommends no editorial action for this topic.",
        },
      });
      const afterReceiptHtml = renderToStaticMarkup(
        ResearchAssessmentReceipt({ receipt: afterReceipt }),
      );
      expect(afterReceiptHtml).toContain("Editorial suggests no action");
      expect(afterReceiptHtml).toContain(
        "Editorial&#x27;s research assessment recommends no editorial action for this topic.",
      );
      expect(afterReceiptHtml).not.toContain("Queued");
      expect(afterReceiptHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(afterReceiptHtml).not.toContain("<form");
      expect(afterReceiptHtml).not.toContain("<button");
      for (const forbidden of [
        created.job.id,
        created.admitted.run.id,
        newerAdmitted.record.run.id,
        TENANT,
        SITE,
        OWNER,
        leaseOwner,
        "newer-assessment-owner",
        FINDING_VALUE,
        PROVIDER_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        ASSIGNMENT_ID,
        PROFILE_ID,
        "research_assessment",
        "skip_coverage_current",
      ]) {
        expect(afterReceiptHtml).not.toContain(forbidden);
      }
      const afterPageHtml = renderToStaticMarkup(
        await JobDetailPage({
          params: Promise.resolve({ customerId: TENANT, jobId: created.job.id }),
          searchParams: Promise.resolve({ assessment: receiptExecutionId }),
        }),
      );
      expect(afterPageHtml).toContain("Editorial suggests no action");
      expect(afterPageHtml).toContain(
        "Editorial&#x27;s research assessment recommends no editorial action for this topic.",
      );
      expect(afterPageHtml).not.toContain("Queued");
      expect(afterPageHtml).not.toContain("data-refresh-while");
      expect(afterPageHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(afterPageHtml).not.toContain("<form");
      expect(afterPageHtml).not.toContain("<button");
      expect(afterPageHtml).not.toContain("Run now");
      expect(afterPageHtml).not.toContain("Approve");
      expect(afterPageHtml).not.toContain(created.job.instruction);
      for (const forbidden of [
        created.job.id,
        created.admitted.run.id,
        newerAdmitted.record.run.id,
        TENANT,
        SITE,
        OWNER,
        leaseOwner,
        "newer-assessment-owner",
        FINDING_VALUE,
        PROVIDER_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        ASSIGNMENT_ID,
        PROFILE_ID,
        "research_assessment",
        "skip_coverage_current",
      ]) {
        expect(afterPageHtml).not.toContain(forbidden);
      }
      expect(
        await loadResearchAssessmentReceipt(
          database,
          TENANT,
          created.job.id,
          newerAdmitted.record.run.id,
          () => NOW_MS + 60_000,
        ),
      ).toEqual({
        state: "available",
        summary: {
          status: "queued",
          title: "Queued",
          detail: "The Editorial research assessment is waiting to start.",
        },
      });
      const foreignReceipt = await loadResearchAssessmentReceipt(
        database,
        OTHER_TENANT,
        created.job.id,
        receiptExecutionId,
        () => NOW_MS,
      );
      expect(foreignReceipt).toEqual({ state: "unavailable" });
      const missingReceipt = await loadResearchAssessmentReceipt(
        database,
        TENANT,
        created.job.id,
        "missing-execution",
        () => NOW_MS,
      );
      expect(missingReceipt).toEqual({ state: "unavailable" });
      const foreignHtml = renderToStaticMarkup(
        ResearchAssessmentReceipt({ receipt: foreignReceipt }),
      );
      expect(foreignHtml).toBe(
        renderToStaticMarkup(ResearchAssessmentReceipt({ receipt: missingReceipt })),
      );
      expect(foreignHtml).toContain("This assessment receipt is not available.");
      expect(foreignHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(foreignHtml).not.toContain("<form");
      expect(foreignHtml).not.toContain("<button");
      for (const forbidden of [
        created.job.id,
        created.admitted.run.id,
        newerAdmitted.record.run.id,
        TENANT,
        OTHER_TENANT,
        SITE,
        OWNER,
        leaseOwner,
        FINDING_VALUE,
        PROVIDER_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        ASSIGNMENT_ID,
        PROFILE_ID,
        "research_assessment",
        "skip_coverage_current",
      ]) {
        expect(foreignHtml).not.toContain(forbidden);
      }
      expect(timeline).toHaveLength(3);
      expect(providerRequests).toHaveLength(2);
      expect(editorialRequests).toHaveLength(1);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeLookups).toHaveLength(1);
      expect(lookupServiceRequests).toHaveLength(1);
      expect(lookupServiceResponses).toHaveLength(1);
      expect(lookupCalls).toHaveLength(4);

      // Expired post-start assessment is reconciled directly by the bounded recovery service:
      // no enqueue, no provider/Editorial/generic call, and a stale delivery is terminal.
      const newerLeaseExpiredMs = Date.parse(newerAdmitted.record.run.leaseExpiresAt ?? "") + 1;
      const newerStarted = await beginResearchAssessmentAttempt(
        database,
        {
          customerId: TENANT,
          jobId: created.job.id,
          runId: newerAdmitted.record.run.id,
          leaseOwner: "newer-assessment-owner",
          attempt: newerAdmitted.record.run.attempt,
          leaseExpiresAt: newerAdmitted.record.run.leaseExpiresAt ?? "",
        },
        () => (NOW_MS + 60_000),
      );
      expect(newerStarted.state).toBe("started");
      if (newerStarted.state !== "started") return;
      const newerRecoverySend = vi.fn(async () => {
        throw new Error("inflight recovery must not enqueue");
      });
      const newerRecovered = await recoverExpiredResearchAssessments(
        { database },
        { send: newerRecoverySend, now: () => newerLeaseExpiredMs },
      );
      expect(newerRecoverySend).not.toHaveBeenCalled();
      expect(newerRecovered).toEqual([
        expect.objectContaining({
          runId: newerAdmitted.record.run.id,
          state: "reconciled",
        }),
      ]);
      const newerReconciled = newerRecovered[0]!;
      if (newerReconciled.state !== "reconciled") return;
      expect(newerReconciled.record.run).toMatchObject({
        outcome: "held",
        stage: RESEARCH_ASSESSMENT_RECONCILIATION_STAGE,
        reasonCode: RESEARCH_ASSESSMENT_RECONCILIATION_REASON_CODE,
        attempt: 2,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect(newerReconciled.record.result).toBeNull();
      const newerRecoveryNowMs = newerLeaseExpiredMs + 30_000;
      const recoveryRouterDeps: ContentJobQueueRouterDeps = {
        assessment: {
          provider,
          editorial: editorialClient,
          trustedReads: trustedReadsFor(newerStarted.record.run, fixture),
          now: () => newerRecoveryNowMs,
        },
        genericExecutor,
        now: () => newerRecoveryNowMs,
      };
      const staleNewer = await routeContentJobMessage(
        {
          database,
          message: queueMessage(newerStarted.record.run, "newer-assessment-owner"),
        },
        recoveryRouterDeps,
      );
      expect(staleNewer).toEqual({
        route: "assessment",
        outcome: { state: "rejected", reason: "terminal" },
      });
      expect(genericCalls).toBe(0);

      // Terminal duplicate, malformed delivery and cross-customer direct delivery are rejected
      // without another POST; routed assessment cases never touch the generic executor.
      const duplicateRouterDeps: ContentJobQueueRouterDeps = {
        assessment: {
          provider,
          editorial: editorialClient,
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
        genericExecutor,
        now: () => NOW_MS,
      };
      const duplicateOutcome = await routeContentJobMessage(
        { database, message: created.message },
        duplicateRouterDeps,
      );
      expect(duplicateOutcome).toEqual({
        route: "assessment",
        outcome: { state: "rejected", reason: "terminal" },
      });
      const malformedOutcome = await routeContentJobMessage(
        { database, message: { ...created.message, leaseOwner: "" } },
        duplicateRouterDeps,
      );
      expect(malformedOutcome).toEqual({
        route: "rejected",
        reason: "malformed_message",
      });
      expect(genericCalls).toBe(0);
      await expect(
        executeResearchAssessmentRun(
          { database, customerId: OTHER_TENANT, message: created.message },
          {
            provider,
            editorial: editorialClient,
            trustedReads: trustedReadsFor(created.admitted.run, fixture),
            now: () => NOW_MS,
          },
        ),
      ).resolves.toEqual({ state: "rejected", reason: "customer_mismatch" });
      expect(timeline).toHaveLength(3);
      expect(providerRequests).toHaveLength(2);
      expect(editorialRequests).toHaveLength(1);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeLookups).toHaveLength(1);
      expect(lookupServiceRequests).toHaveLength(1);
      expect(lookupServiceResponses).toHaveLength(1);
      expect(lookupCalls).toHaveLength(4);
      expect(
        await readResearchAssessmentRunForCustomer(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toEqual(held);
    }, 300_000);

    it("self-interrupts a denied callback into the fixed Interrupted receipt with no recommendation, duplicate call or retry", async () => {
      const checkout = requireEditorialCheckout();
      const { database, sqlite } = assessmentDatabase();
      seedTwoTenants(sqlite);
      const fixture = loadFixture();
      const job = await createManualJob(database);
      const captured: ContentJobMessage[] = [];
      const deniedForm = new FormData();
      deniedForm.set("requestId", "exec-denied-callback");
      const deniedAction = await requestManualResearchAssessmentAction(
        TENANT,
        job.id,
        deniedForm,
        {
          requireAccess: async () => ({
            sub: "fixture-owner",
            role: "customer",
            customerId: TENANT,
            exp: 2_000_000_000,
          }),
          db: async () => database,
          resolveAssignment: async () => [resolvedAssignmentCandidate(fixture, job)],
          send: async (message) => {
            captured.push(message);
          },
          now: () => NOW_MS,
        },
      );
      expect(deniedAction.kind).toBe("redirect");
      if (deniedAction.kind !== "redirect") return;
      expect(captured).toHaveLength(1);
      const deniedExecutionId =
        new URL(deniedAction.location, "https://platform.test").searchParams.get(
          RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
        ) ?? "";
      const deniedAdmitted = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        job.id,
        deniedExecutionId,
      );
      expect(deniedAdmitted).not.toBeNull();
      if (!deniedAdmitted) return;
      expect(deniedAction.location).toBe(
        researchAssessmentReceiptHref(TENANT, job.id, deniedExecutionId),
      );
      const created = {
        job,
        admitted: deniedAdmitted,
        run: deniedAdmitted.run,
        message: captured[0]!,
      };

      const timeline: string[] = [];
      const { fetchImpl, requests: providerRequests } = serveProviderFixture(fixture, timeline);
      const provider = providerClient(fetchImpl);
      const lookupReads = syntheticReads();
      const editorialRequests: CapturedEditorialRequest[] = [];
      const bridgeResponses: BridgeAssessmentResponse[] = [];
      const bridgeLookups: ResearchAssessmentLookupResponse[] = [];
      const lookupServiceRequests: CapturedLookupServiceRequest[] = [];
      const lookupServiceResponses: CapturedLookupServiceResponse[] = [];
      const editorialClient = createBridgeEditorialClient({
        checkout,
        timeline,
        editorialRequests,
        bridgeResponses,
        bridgeLookups,
        lookupServiceRequests,
        lookupServiceResponses,
        lookupReads: lookupReads.reads,
        transportToken: LOOKUP_SERVICE_DENIED_TOKEN,
      });
      let genericCalls = 0;
      const genericExecutor: ContentJobQueueGenericExecutor = async () => {
        genericCalls += 1;
        throw new Error("generic executor must not be called for an assessment");
      };
      const routed = await routeContentJobMessage(
        { database, message: created.message },
        {
          assessment: {
            provider,
            editorial: editorialClient,
            trustedReads: trustedReadsFor(created.admitted.run, fixture),
            now: () => NOW_MS,
          },
          genericExecutor,
          now: () => NOW_MS,
        },
      );
      expect(routed.route).toBe("assessment");
      if (routed.route !== "assessment") return;
      expect(genericCalls).toBe(0);
      expect(routed.outcome).toEqual({ state: "failed", reason: "editorial_unavailable" });
      expect(timeline).toEqual([
        `provider:GET:${fixture.requests.legacy.path}`,
        `provider:GET:${fixture.requests.companion.path}`,
        "editorial:POST:/v1/research-assessments",
      ]);
      expect(providerRequests).toHaveLength(2);
      expect(editorialRequests).toHaveLength(1);
      expect(bridgeLookups).toHaveLength(0);
      expect(lookupReads.calls).toHaveLength(0);
      expect(lookupServiceRequests).toHaveLength(1);
      const callbackRequest = lookupServiceRequests[0]!;
      expect(callbackRequest).toMatchObject({
        method: "POST",
        url: `${LOOKUP_SERVICE_BASE_URL}${RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH}`,
        path: RESEARCH_ASSESSMENT_LOOKUP_SERVICE_PATH,
        authorization: `Bearer ${LOOKUP_SERVICE_DENIED_TOKEN}`,
        accept: "application/json",
        contentType: "application/json",
      });
      expect(JSON.parse(callbackRequest.body)).toEqual({
        tenantId: TENANT,
        runId: INDEPENDENT_RUN_ID,
      });
      expect(lookupServiceResponses).toEqual([
        { status: 403, body: JSON.stringify({ error: "forbidden" }) },
      ]);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeResponses[0]!.status).toBe(503);
      expect(bridgeResponses[0]!.body).toEqual({ error: "assessment context unavailable" });
      expect(bridgeResponses[0]!.resolver_calls).toEqual([[TENANT, INDEPENDENT_RUN_ID]]);
      expect(bridgeResponses[0]!.lookup_transport_responses).toEqual(lookupServiceResponses);
      expect(JSON.stringify(bridgeResponses)).not.toContain(LOOKUP_SERVICE_TOKEN);
      expect(JSON.stringify(bridgeResponses)).not.toContain(LOOKUP_SERVICE_DENIED_TOKEN);

      const stored = await readResearchAssessmentRunForCustomer(
        database,
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      expect(stored).toMatchObject({
        run: {
          id: created.admitted.run.id,
          jobId: created.job.id,
          outcome: "held",
          stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
          reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
          attempt: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: isoInstant(NOW_MS),
        },
        dispatch: {
          schemaVersion: RESEARCH_ASSESSMENT_DISPATCH_SCHEMA,
          leaseOwner: created.admitted.run.leaseOwner,
          attempt: 1,
          leaseExpiresAt: isoInstant(NOW_MS + RESEARCH_ASSESSMENT_LEASE_MS),
        },
        result: null,
      });
      expect(stored!.run.reasonDetail).toContain("No recommendation was recorded");
      for (const forbidden of [
        "forbidden",
        "editorial_unavailable",
        "lookup_unavailable",
        "503",
        FINDING_VALUE,
        LOOKUP_SERVICE_DENIED_TOKEN,
        LOOKUP_SERVICE_TOKEN,
        EDITORIAL_WRITE_TOKEN,
        PROVIDER_TOKEN,
      ]) {
        expect(stored!.run.reasonDetail).not.toContain(forbidden);
      }
      expectNoArtifactApprovalOrDelivery(stored!.run);
      const raw = rawAssessmentJson(sqlite, created.admitted.run.id);
      expect(raw).toMatchObject({
        stage: RESEARCH_ASSESSMENT_INTERRUPTED_STAGE,
        outcome: "held",
        reasonCode: RESEARCH_ASSESSMENT_INTERRUPTED_REASON_CODE,
        assessment: null,
        approvalHash: null,
        externalEntryId: null,
      });
      expect(raw.resultJson).toBeNull();
      const interruptedSummary = {
        state: "available",
        summary: {
          status: "interrupted",
          title: "Interrupted",
          detail:
            "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
        },
      } as const;
      expect(
        await readResearchAssessmentJobSummary(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
          () => NOW_MS,
        ),
      ).toEqual(interruptedSummary);
      const receiptHref = researchAssessmentReceiptHref(
        TENANT,
        created.job.id,
        created.admitted.run.id,
      );
      const executionId =
        new URL(receiptHref, "https://platform.test").searchParams.get(
          RESEARCH_ASSESSMENT_RECEIPT_QUERY_PARAM,
        ) ?? "";
      const receipt = await loadResearchAssessmentReceipt(
        database,
        TENANT,
        created.job.id,
        executionId,
        () => NOW_MS + 1,
      );
      expect(receipt).toEqual(interruptedSummary);
      const receiptHtml = renderToStaticMarkup(ResearchAssessmentReceipt({ receipt }));
      expect(receiptHtml).toContain("Interrupted");
      expect(receiptHtml).toContain(
        "The Editorial research assessment was interrupted before a recommendation was recorded. No recommendation is available.",
      );
      expect(receiptHtml).not.toContain("Assessing");
      expect(receiptHtml).not.toContain("Queued");
      expect(receiptHtml).not.toContain("Editorial suggests");
      expect(receiptHtml).not.toContain("skip_coverage_current");
      expect(receiptHtml).not.toContain(FINDING_VALUE);
      expect(receiptHtml).not.toContain(LOOKUP_SERVICE_DENIED_TOKEN);
      expect(receiptHtml).not.toContain(LOOKUP_SERVICE_TOKEN);
      expect(receiptHtml).not.toMatch(/\b(draft|verified|approved|published|publish)\b/i);
      expect(receiptHtml).not.toContain("<form");
      expect(receiptHtml).not.toContain("<button");

      // Duplicate/replayed delivery and recovery sweeps make no new provider, callback or
      // Editorial calls and leave the safe interrupted receipt intact.
      const duplicateRouterDeps: ContentJobQueueRouterDeps = {
        assessment: {
          provider,
          editorial: editorialClient,
          trustedReads: trustedReadsFor(created.admitted.run, fixture),
          now: () => NOW_MS,
        },
        genericExecutor,
        now: () => NOW_MS,
      };
      const duplicate = await routeContentJobMessage(
        { database, message: created.message },
        duplicateRouterDeps,
      );
      expect(duplicate).toEqual({
        route: "assessment",
        outcome: { state: "rejected", reason: "terminal" },
      });
      expect(genericCalls).toBe(0);
      const recoverySend = vi.fn(async () => undefined);
      expect(
        await recoverExpiredResearchAssessments(
          { database },
          { send: recoverySend, now: () => LEASE_EXPIRED_MS },
        ),
      ).toEqual([]);
      expect(recoverySend).not.toHaveBeenCalled();
      expect(timeline).toHaveLength(3);
      expect(providerRequests).toHaveLength(2);
      expect(editorialRequests).toHaveLength(1);
      expect(bridgeResponses).toHaveLength(1);
      expect(bridgeLookups).toHaveLength(0);
      expect(lookupServiceRequests).toHaveLength(1);
      expect(lookupServiceResponses).toHaveLength(1);
      expect(lookupReads.calls).toHaveLength(0);
      expect(
        await readResearchAssessmentRunForCustomer(
          database,
          TENANT,
          created.job.id,
          created.admitted.run.id,
        ),
      ).toEqual(stored);
    }, 300_000);
  },
);
