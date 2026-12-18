import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  approveContentJobArtifact,
  claimManualOccurrence,
  createContentJob,
  readContentJobRun,
  readContentJobRunForCustomer,
  resumeGenerationObservation,
  runContentJob,
  type ContentJobDeps,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { readOwnerContentContext } from "@/lib/content-job-context";
import { parseEditorialEvidenceSummary } from "@/lib/editorial-evidence";
import { HttpEditorialClient } from "@/lib/editorial-client";
import { HttpEvidenceProviderClient } from "@/lib/evidence-client";
import { CmsDestination, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub } from "./fixtures/http-stub";

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/auth", () => ({ requireAccess: vi.fn(async () => ({ role: "operator", sub: "fixture-owner" })) }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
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

import JobDetailPage from "../src/app/c/[customerId]/jobs/[jobId]/page";

/**
 * Refusal-contract proof: vendored retention-projection fixtures -> real HTTP clients -> executor
 * -> Jobs detail. No live service, queue or credential is used; the Editorial raw post endpoint is
 * available to the stub only so attempts to trust its stale `verified` state would be visible.
 */

const FIXTURE_DIR = new URL("./fixtures/quality-wire/", import.meta.url);
const MANIFEST_HASH = "sha256:2f83cc8d";
const BOUNDED_DETAIL =
  "Editorial refused this content because its retained source evidence is missing or unreadable. The readable draft is kept, but it cannot be verified, approved or delivered.";

const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

type FixtureArtifact = {
  locale: string;
  status?: string;
  content_hash?: string;
  title?: string;
  body_markdown?: string;
  [key: string]: unknown;
};

type EnvelopeArtifact = {
  locale: string;
  deliverable?: string;
  status?: string;
  hash?: string;
  document?: Record<string, unknown>;
  [key: string]: unknown;
};

type ProducerSample = {
  schemaVersion: string;
  caseId: string;
  brief: { tenant: string; locales: string[]; [key: string]: unknown };
  rawPost?: Record<string, unknown>;
  rawPostState?: string;
  envelope: {
    schemaVersion: string;
    requestId: string;
    tenant: string;
    state: string;
    outcome: string | null;
    artifactsAvailable: boolean;
    artifacts: EnvelopeArtifact[];
    evidence: Record<string, unknown>;
    error: string;
    refusal?: unknown;
    [key: string]: unknown;
  };
  artifacts: Record<string, FixtureArtifact>;
};

function loadFixture(filename: string): ProducerSample {
  return JSON.parse(readFileSync(new URL(filename, FIXTURE_DIR), "utf8")) as ProducerSample;
}

function expectedArticleOutput(sample: ProducerSample, locale: string) {
  const artifact = sample.artifacts[locale];
  if (!artifact) throw new Error(`fixture has no ${locale} artifact`);
  const envelopeArtifact = sample.envelope.artifacts.find((entry) => entry.locale === locale);
  const document = envelopeArtifact?.document ?? {};
  const slug = typeof document.slug === "string" && document.slug ? document.slug : undefined;
  const excerpt = typeof document.excerpt === "string" && document.excerpt ? document.excerpt : undefined;
  const metaTitle = typeof document.meta_title === "string" && document.meta_title ? document.meta_title : undefined;
  const metaDescription =
    typeof document.meta_description === "string" && document.meta_description ? document.meta_description : undefined;
  return {
    locale,
    title: artifact.title,
    body: artifact.body_markdown,
    hash: artifact.content_hash,
    ...(slug ? { slug } : {}),
    ...(excerpt ? { excerpt } : {}),
    ...(metaTitle || metaDescription
      ? {
          seo: {
            ...(metaTitle ? { title: metaTitle } : {}),
            ...(metaDescription ? { description: metaDescription } : {}),
          },
        }
      : {}),
  };
}

function manifestDocument() {
  return {
    schemaVersion: "manifest/1",
    id: "m_refusal_e2e",
    hash: MANIFEST_HASH,
    tenantId: "tenant-a",
    siteId: "fixture-site-crawl",
    purpose: "article",
    scope: { market: null, city: null, topics: [], languages: ["en"], window: null },
    pins: { context: {}, knowledge: null, crawl: [], research: [] },
    business: {},
    withdrawn: [],
    passages: [
      {
        passageId: "p_1",
        runId: null,
        sourceId: "src_1",
        kind: "crawl",
        url: "https://fixture.invalid/1",
        title: "The winter menu",
        publisher: "Fixture",
        publishedAt: null,
        fetchedAt: "2026-12-01T00:00:00Z",
        contentHash: "sha256:p1",
        language: "en",
        quote: "Soup is on the winter menu.",
        internalUseOnly: false,
      },
    ],
    conflicts: [],
    gaps: [],
    createdAt: "2026-12-08T00:00:00Z",
    expiresAt: "2027-01-07T00:00:00Z",
  };
}

function message(run: ContentJobRun): ContentJobMessage {
  return {
    kind: "content-job",
    version: 1,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    leaseOwner: run.leaseOwner ?? "",
  };
}

async function drive(database: import("@/lib/d1").D1Database, runId: string, deps: ContentJobDeps) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, FIXED_NOW);
  for (let index = 0; index < 6 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, FIXED_NOW);
  }
  return result;
}

type Routes = {
  generationPosts: number;
  generationReads: number;
  postReads: number;
  artifactReads: string[];
};

async function stubForSample(sample: ProducerSample): Promise<{ stub: Stub; routes: Routes }> {
  const routes: Routes = { generationPosts: 0, generationReads: 0, postReads: 0, artifactReads: [] };
  const postId = sample.envelope.requestId;
  const stub = await startStub((request) => {
    if (request.method === "GET" && request.pathname === "/v1/research-runs") {
      return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
    }
    if (request.method === "POST" && request.pathname === "/v1/manifests") {
      return { status: 201, json: { id: "m_refusal_e2e", hash: MANIFEST_HASH } };
    }
    if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
      return { status: 200, json: manifestDocument() };
    }
    if (request.method === "POST" && request.pathname === "/v1/generations") {
      routes.generationPosts += 1;
      return {
        status: 202,
        json: {
          schemaVersion: "generation/1",
          requestId: postId,
          tenant: sample.envelope.tenant,
          state: "queued",
          outcome: null,
          artifactsAvailable: false,
          artifacts: [],
          evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
          evidenceSource: null,
          delivery: { state: "pending" },
          error: "",
          nextActions: ["wait", "cancel"],
        },
      };
    }
    if (request.method === "GET" && request.pathname === `/v1/generations/${encodeURIComponent(postId)}`) {
      routes.generationReads += 1;
      return { status: 200, json: sample.envelope };
    }
    if (request.method === "GET" && request.pathname === `/v1/posts/${encodeURIComponent(postId)}`) {
      routes.postReads += 1;
      return sample.rawPost
        ? { status: 200, json: sample.rawPost }
        : { status: 404, json: { error: "not found" } };
    }
    const artifactPrefix = `/v1/posts/${encodeURIComponent(postId)}/artifact/`;
    if (request.method === "GET" && request.pathname.startsWith(artifactPrefix)) {
      const locale = decodeURIComponent(request.pathname.slice(artifactPrefix.length));
      routes.artifactReads.push(locale);
      const artifact = sample.artifacts[locale];
      return artifact ? { status: 200, json: artifact } : { status: 404, json: { error: "no artifact" } };
    }
    return { status: 501, json: { error: `unexpected ${request.method} ${request.pathname}` } };
  });
  other.push(stub);
  return { stub, routes };
}

function depsFor(database: import("@/lib/d1").D1Database, stub: Stub, destination: CmsDestination): ContentJobDeps {
  return {
    now: () => FIXED_NOW,
    destinationFor: async (customerId, target) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    mappingFor: (customerId, destinationRef) => readContentJobMapping(database, customerId, destinationRef),
    provider: new HttpEvidenceProviderClient({
      settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
      ownerContext: (customerId) => readOwnerContentContext(database, customerId),
      timeoutMs: 1_000,
    }),
    editorial: new HttpEditorialClient({
      settings: async () => ({ baseUrl: stub.url, token: "editorial-token" }),
      ownerContext: (customerId) => readOwnerContentContext(database, customerId),
      timeoutMs: 1_000,
    }),
  };
}

async function setup(sample: ProducerSample) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  sqlite
    .prepare("UPDATE bindings SET value = 'quality-wire-demo' WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'")
    .run();
  const { stub, routes } = await stubForSample(sample);
  const destination = new CmsDestination();
  return { database, sqlite, stub, routes, destination, deps: depsFor(database, stub, destination) };
}

async function renderJob(jobId: string, customerId = "tenant-a"): Promise<string> {
  return renderToStaticMarkup(
    await JobDetailPage({
      params: Promise.resolve({ customerId, jobId }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describe("Editorial envelope refusal HTTP -> executor -> Jobs detail", () => {
  it("keeps the clean control verified and readable with no refusal copy", async () => {
    const sample = loadFixture("completed_verified_en.json");
    const { database, routes, destination, deps } = await setup(sample);
    const en = sample.artifacts.en!;
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write the clean evidence control",
        subject: "Clean evidence control",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
      requestId: "refusal-clean-control",
      now: FIXED_NOW,
    });
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("succeeded");
    const run = (await readContentJobRun(database, claimed!.run.id))!;
    expect(run.outcome).toBe("succeeded");
    expect(run.assessment).toBe("verified");
    expect(run.reasonCode).toBeNull();
    expect(parseEditorialEvidenceSummary(run.editorialEvidenceJson, ["en"])).toEqual({
      aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
      locales: [{ locale: "en", supported: 2, unassessed: 0, unsupported: 0 }],
    });
    expect(JSON.parse(run.localeOutputsJson ?? "[]")).toEqual([expectedArticleOutput(sample, "en")]);
    expect(routes.generationReads).toBe(2);
    expect(routes.postReads).toBe(0);
    expect(routes.artifactReads).toEqual([]);
    expect(destination.writeCalls).toBe(1);
    expect(destination.readCalls).toBe(1);
    expect(run.deliveryReceipt).not.toBeNull();

    state.database = database;
    const html = await renderJob(job.id);
    expect(html).toContain("Assessment</dt><dd>verified");
    expect(html).toContain("Aggregate: 2 supported · 0 unassessed · 0 unsupported");
    expect(html).toContain("en: 2 supported · 0 unassessed · 0 unsupported");
    expect(html).toContain("Read draft");
    expect(html).toContain(en.title!);
    expect(html).not.toContain("data-evidence-reason");
    expect(html).not.toContain("retained source evidence is missing");
  });

  const refusalCases = [
    {
      name: "ready_then_evidence_deleted_en",
      filename: "ready_then_evidence_deleted_en.json",
      mutate: (_sample: ProducerSample) => undefined,
      secrets: [] as string[],
    },
    {
      name: "published_history_then_evidence_deleted_en",
      filename: "published_history_then_evidence_deleted_en.json",
      mutate: (_sample: ProducerSample) => undefined,
      secrets: [] as string[],
    },
    {
      name: "published contradiction with verified statuses and arbitrary details",
      filename: "published_history_then_evidence_deleted_en.json",
      mutate: (sample: ProducerSample) => {
        sample.envelope.state = "published";
        sample.envelope.outcome = "completed";
        for (const artifact of sample.envelope.artifacts) artifact.status = "verified";
        sample.envelope.error = "SECRET_ARBITRARY_ERROR";
        sample.envelope.refusal = {
          ...(sample.envelope.refusal as Record<string, unknown>),
          rationale: "SECRET_ARBITRARY_RATIONALE",
        };
      },
      secrets: ["SECRET_ARBITRARY_ERROR", "SECRET_ARBITRARY_RATIONALE"],
    },
  ];

  for (const entry of refusalCases) {
    it(`fails closed for ${entry.name} without raw lookup, retry, approval or redelivery`, async () => {
      const sample = structuredClone(loadFixture(entry.filename));
      entry.mutate(sample);
      const { database, routes, destination, deps } = await setup(sample);
      const en = sample.artifacts.en!;
      const job = await createContentJob(
        database,
        {
          customerId: "tenant-a",
          contentKind: "article",
          instruction: `Write ${entry.name}`,
          subject: `Refusal ${entry.name}`,
          destinationRef: "fixture-site",
          target: { collection: "posts" },
          locales: ["en"],
          delivery: "publish",
          createdBy: "fixture-owner",
        },
        FIXED_NOW,
      );
      const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
        requestId: `refusal-${entry.name}`,
        now: FIXED_NOW,
      });
      const result = await drive(database, claimed!.run.id, deps);

      expect(result.state, entry.name).toBe("held");
      const stored = (await readContentJobRun(database, claimed!.run.id))!;
      expect(stored.outcome, entry.name).toBe("held");
      expect(stored.assessment, entry.name).toBe("held");
      expect(stored.reasonCode, entry.name).toBe("evidence_unavailable");
      expect(stored.reasonDetail, entry.name).toBe(BOUNDED_DETAIL);
      expect(stored.approvalHash, entry.name).toBeNull();
      expect(stored.deliveryOperationKey, entry.name).toBeNull();
      expect(stored.externalEntryId, entry.name).toBeNull();
      expect(stored.deliveryReceipt, entry.name).toBeNull();
      expect(JSON.parse(stored.localeOutputsJson ?? "[]"), entry.name).toEqual([
        expectedArticleOutput(sample, "en"),
      ]);
      expect(parseEditorialEvidenceSummary(stored.editorialEvidenceJson, ["en"]), entry.name).toEqual({
        aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
        locales: [{ locale: "en", supported: 2, unassessed: 0, unsupported: 0 }],
        assessmentReason: "evidence_unavailable",
      });
      expect(routes.generationPosts, entry.name).toBe(1);
      expect(routes.generationReads, entry.name).toBe(1);
      expect(routes.postReads, entry.name).toBe(0);
      expect(routes.artifactReads, entry.name).toEqual([]);
      expect(destination.writeCalls, entry.name).toBe(0);
      expect(destination.readCalls, entry.name).toBe(0);
      expect(await approveContentJobArtifact(database, "tenant-a", job.id, stored.id, "fixture-owner", FIXED_NOW), entry.name)
        .toEqual({ error: "artifact_unassessed" });
      expect(await resumeGenerationObservation(database, stored.id, FIXED_NOW), entry.name).toBeNull();
      expect(await readContentJobRunForCustomer(database, "tenant-b", job.id, stored.id), entry.name).toBeNull();

      state.database = database;
      const html = await renderJob(job.id);
      expect(html, entry.name).toContain("Read draft");
      expect(html, entry.name).toContain(en.title!);
      expect(html, entry.name).toContain("retained source evidence is missing");
      expect(html, entry.name).toContain('data-evidence-reason="evidence_unavailable"');
      expect(html, entry.name).toContain("Retained evidence is missing or unreadable");
      expect(html, entry.name).not.toContain("Assessment</dt><dd>verified");
      expect(html, entry.name).not.toContain("Approve and deliver");
      expect(html, entry.name).not.toContain("Check delivery");
      expect(html, entry.name).not.toContain("Keep waiting");
      expect(html, entry.name).not.toContain("src_wire_prices");
      expect(html, entry.name).not.toContain("corrupt for 2 source(s)");
      for (const secret of entry.secrets) expect(html, entry.name).not.toContain(secret);
      await expect(renderJob(job.id, "tenant-b"), entry.name).rejects.toThrow();
    });
  }

  it("fails closed for a present malformed refusal beside positive counts and verified statuses", async () => {
    const sample = structuredClone(loadFixture("completed_verified_en.json"));
    expect(sample.envelope.evidence).toMatchObject({ status: "supported", supported: 2, unassessed: 0, unsupported: 0 });
    expect(sample.envelope.artifacts.every((artifact) => artifact.status === "verified")).toBe(true);
    sample.envelope.refusal = null;
    const { database, routes, destination, deps } = await setup(sample);
    const en = sample.artifacts.en!;
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write the malformed-refusal case",
        subject: "Malformed refusal case",
        destinationRef: "fixture-site",
        target: { collection: "posts" },
        locales: ["en"],
        delivery: "publish",
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
      requestId: "refusal-malformed-present",
      now: FIXED_NOW,
    });
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("held");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.outcome).toBe("held");
    expect(stored.assessment).toBe("held");
    expect(stored.reasonCode).toBe("editorial_held");
    expect(stored.reasonDetail).toBe(
      "Editorial refused this content. The readable draft is kept, but it cannot be verified, approved or delivered.",
    );
    expect(stored.approvalHash).toBeNull();
    expect(stored.deliveryReceipt).toBeNull();
    expect(JSON.parse(stored.localeOutputsJson ?? "[]")).toEqual([expectedArticleOutput(sample, "en")]);
    expect(parseEditorialEvidenceSummary(stored.editorialEvidenceJson, ["en"])).toEqual({
      aggregate: { supported: 2, unassessed: 0, unsupported: 0 },
      locales: [{ locale: "en", supported: 2, unassessed: 0, unsupported: 0 }],
      assessmentReason: "assessment_held",
    });
    expect(routes.generationPosts).toBe(1);
    expect(routes.generationReads).toBe(1);
    expect(routes.postReads).toBe(0);
    expect(routes.artifactReads).toEqual([]);
    expect(destination.writeCalls).toBe(0);
    expect(await approveContentJobArtifact(database, "tenant-a", job.id, stored.id, "fixture-owner", FIXED_NOW))
      .toEqual({ error: "artifact_unassessed" });

    state.database = database;
    const html = await renderJob(job.id);
    expect(html).toContain("Read draft");
    expect(html).toContain(en.title!);
    expect(html).toContain('data-evidence-reason="assessment_held"');
    expect(html).not.toContain("Assessment</dt><dd>verified");
    expect(html).not.toContain("Approve and deliver");
    expect(html).not.toContain("Check delivery");
  });

  it("keeps the legacy post refusal fallback for a held envelope without an envelope refusal", async () => {
    const sample = loadFixture("held_needs_input.json");
    const { database, routes, deps } = await setup(sample);
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write the legacy held case",
        subject: "Legacy held case",
        destinationRef: "fixture-site",
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
      requestId: "refusal-legacy-fallback",
      now: FIXED_NOW,
    });
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("held");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.reasonCode).toBe("editorial_held");
    expect(stored.reasonDetail).toContain("only 2 readable source(s); the brief requires 5");
    expect(routes.postReads).toBe(1);
  });
});
