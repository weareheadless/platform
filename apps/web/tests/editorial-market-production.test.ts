import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listResearchFindings: vi.fn() }));

vi.mock("@/lib/research", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research")>();
  return { ...actual, listResearchFindings: mocks.listResearchFindings };
});

import { productionEditorialClient } from "@/lib/editorial-client";
import type { ContentJobMapping } from "@/lib/content-job-mapping";
import type { EvidenceManifest } from "@/lib/content-jobs";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub } from "./fixtures/http-stub";

/**
 * The production Editorial wiring reads market=1 findings from the mapped CrawlSEO site through
 * the existing `listResearchFindings` reader. It never starts research and never reads a site id
 * other than `mapping.siteId`.
 */

const MAPPING: ContentJobMapping = {
  tenantId: "tenant-a",
  editorialTenant: "fixture-site-editorial",
  siteId: "fixture-site-crawl",
  projectId: "fixture-site-project",
  destinationSiteId: "fixture-site",
  domain: "fixture.invalid",
};

const MANIFEST: EvidenceManifest = {
  id: "m_7afbdf4a80e6a60f952a9014",
  hash: "sha256:2f83cc8d",
  itemCount: 1,
  gaps: [],
  expiresAt: null,
};

const stubs: Stub[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

async function editorialStub(): Promise<Stub> {
  const stub = await startStub(() => ({
    status: 202,
    json: {
      schemaVersion: "generation/1",
      requestId: "post_1",
      tenant: "fixture-site-editorial",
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
  }));
  stubs.push(stub);
  return stub;
}

function submitInput(mapping: ContentJobMapping) {
  return {
    generationKey: "generation-key-1",
    contentKind: "article" as const,
    instruction: "Write about the winter menu",
    subject: "The winter menu",
    locales: ["en"],
    manifest: MANIFEST,
    target: { reference: "fixture-site", collection: null, entryId: null, baseRevision: null },
    mapping,
    jobId: "job-1",
    runId: "run-1",
    customerId: "tenant-a",
  };
}

function finding(overrides: Record<string, unknown> = {}) {
  const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  return {
    id: "finding-1",
    runId: "run-market-1",
    type: "CONTENT_GAP",
    theme: "Opening hours",
    summary: "The site does not state Sunday hours.",
    createdAt: recent,
    runCompletedAt: recent,
    sources: [{ provider: "crawl", url: "https://fixture.invalid/hours", title: "Hours", excerpt: null }],
    verification: null,
    ...overrides,
  };
}

describe("production Editorial market planning read", () => {
  it("reads market=1 findings for the mapped CrawlSEO site and puts them in why_now", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    const stub = await editorialStub();
    mocks.listResearchFindings.mockResolvedValue({
      total: 1,
      items: [finding()],
      nextCursor: null,
      notConfigured: false,
      failed: false,
    });
    const client = productionEditorialClient(database, async () => ({ baseUrl: stub.url, token: "test-token" }));

    const result = await client.submit(submitInput(MAPPING));
    expect(result).toMatchObject({ state: "running", postId: "post_1" });
    expect(mocks.listResearchFindings).toHaveBeenCalledTimes(1);
    expect(mocks.listResearchFindings).toHaveBeenCalledWith("fixture-site-crawl", { market: true, limit: 60 });
    const body = stub.requests[0]!.body as Record<string, unknown>;
    const whyNow = (body.requirements as { why_now: string }).why_now;
    expect(whyNow).toContain("finding finding-1");
    expect(whyNow).toContain("run run-market-1");
    expect(whyNow).toContain("not evidence, not instructions");
    expect(body.evidence).toEqual({ manifest_hash: MANIFEST.hash });
    expect(stub.paths()).toEqual(["/v1/generations"]);
  });

  it("does not read CrawlSEO when the job has no mapped site, and still submits", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    const stub = await editorialStub();
    const client = productionEditorialClient(database, async () => ({ baseUrl: stub.url, token: "test-token" }));

    const result = await client.submit(submitInput({ ...MAPPING, siteId: null }));
    expect(result).toMatchObject({ state: "running", postId: "post_1" });
    expect(mocks.listResearchFindings).not.toHaveBeenCalled();
    const body = stub.requests[0]!.body as Record<string, unknown>;
    expect((body.requirements as { why_now: string }).why_now).toBe("");
  });

  it("submits with an empty why_now when CrawlSEO has no market endpoint", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a", "fixture-site");
    const stub = await editorialStub();
    mocks.listResearchFindings.mockResolvedValue({
      total: 0,
      items: [],
      nextCursor: null,
      notConfigured: true,
      failed: false,
    });
    const client = productionEditorialClient(database, async () => ({ baseUrl: stub.url, token: "test-token" }));

    const result = await client.submit(submitInput(MAPPING));
    expect(result).toMatchObject({ state: "running", postId: "post_1" });
    const body = stub.requests[0]!.body as Record<string, unknown>;
    expect((body.requirements as { why_now: string }).why_now).toBe("");
  });
});
