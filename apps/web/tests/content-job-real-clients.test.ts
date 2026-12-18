import { afterEach, describe, expect, it } from "vitest";

import {
  claimManualOccurrence,
  createContentJob,
  readContentJobRun,
  runContentJob,
  type ContentJobMessage,
  type ContentJobRun,
  type EditorialClient,
  type EvidenceProviderClient,
} from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { readOwnerContentContext } from "@/lib/content-job-context";
import { HttpEditorialClient } from "@/lib/editorial-client";
import { HttpEvidenceProviderClient } from "@/lib/evidence-client";
import { CmsDestination, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub } from "./fixtures/http-stub";
import type { D1Database } from "@/lib/d1";

/**
 * The executor, end to end, with the real HTTP clients and the real mapping resolver in place
 * of the test doubles. The only in-memory part left is the destination adapter.
 *
 * The stub answers recorded service bodies. No live Editorial, provider or destination is
 * contacted: the server is a local socket that the test opens and closes.
 */

const MANIFEST_HASH = "sha256:2f83cc8d";

const other: Stub[] = [];

afterEach(async () => {
  await Promise.all(other.splice(0).map((stub) => stub.close()));
});

function setup(): { database: D1Database; sqlite: ReturnType<typeof testDatabase>["sqlite"] } {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  return { database, sqlite };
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

async function drive(database: D1Database, runId: string, deps: ReturnType<typeof realDeps>) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, FIXED_NOW);
  for (let index = 0; index < 6 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, FIXED_NOW);
  }
  return result;
}

function realDeps(stub: Stub, database: D1Database, timeoutMs = 1000) {
  const provider: EvidenceProviderClient = new HttpEvidenceProviderClient({
    settings: async () => ({ baseUrl: stub.url, token: "provider-token" }),
    ownerContext: (customerId) => readOwnerContentContext(database, customerId),
    timeoutMs,
  });
  const editorial: EditorialClient = new HttpEditorialClient({
    settings: async () => ({ baseUrl: stub.url, token: "editorial-token" }),
    ownerContext: (customerId) => readOwnerContentContext(database, customerId),
    timeoutMs,
  });
  const destination = new CmsDestination();
  return {
    now: () => FIXED_NOW,
    destinationFor: async (customerId: string, target: { reference: string }) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    mappingFor: (customerId: string, destinationRef: string) => readContentJobMapping(database, customerId, destinationRef),
    provider,
    editorial,
  };
}

function manifestDocument(purpose: string) {
  return {
    schemaVersion: "manifest/1",
    id: "m_7afbdf4a80e6a60f952a9014",
    hash: MANIFEST_HASH,
    tenantId: "tenant-a",
    siteId: "fixture-site-crawl",
    purpose,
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
      {
        passageId: "p_2",
        runId: null,
        sourceId: "src_2",
        kind: "crawl",
        url: "https://fixture.invalid/2",
        title: "Opening hours",
        publisher: "Fixture",
        publishedAt: null,
        fetchedAt: "2026-12-01T00:00:00Z",
        contentHash: "sha256:p2",
        language: "en",
        quote: "Open Tuesday to Sunday.",
        internalUseOnly: false,
      },
    ],
    conflicts: [],
    gaps: [{ field: "research_unavailable", why: "no finished research run was supplied" }],
    createdAt: "2026-12-08T00:00:00Z",
    expiresAt: "2027-01-07T00:00:00Z",
  };
}

function recordedService(overrides: { collectionEntryRejects?: boolean; readyEvidence?: Record<string, unknown> } = {}) {
  let submittedTenant = "fixture-site-editorial";
  return async (request: { method: string; pathname: string; body: unknown }) => {
    if (request.method === "GET" && request.pathname === "/v1/research-runs") {
      // Nothing finished for this fixture: the manifest is composed without pinned research.
      return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
    }
    if (request.method === "POST" && request.pathname === "/v1/manifests") {
      return { status: 201, json: { id: "m_7afbdf4a80e6a60f952a9014", hash: MANIFEST_HASH } };
    }
    if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
      // A forward-looking provider accepts `collection_entry`; today's deployed enum does not.
      return { status: 200, json: manifestDocument("article") };
    }
    if (request.method === "POST" && request.pathname === "/v1/generations") {
      const body = request.body as { deliverable?: string; tenant?: string };
      if (typeof body.tenant === "string" && body.tenant) submittedTenant = body.tenant;
      if (overrides.collectionEntryRejects && body.deliverable === "collection_entry") {
        return {
          status: 422,
          json: {
            detail: [
              {
                loc: ["body", "deliverable"],
                msg: "Input should be 'article', 'guide', 'translation', 'newsletter_edition', 'social_copy', 'site_copy' or ''",
                type: "literal_error",
                input: "collection_entry",
              },
            ],
          },
        };
      }
      return {
        status: 202,
        json: {
          schemaVersion: "generation/1",
          requestId: "post_1",
          tenant: submittedTenant,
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
    if (request.method === "GET" && request.pathname === "/v1/generations/post_1") {
      return {
        status: 200,
        json: {
          schemaVersion: "generation/1",
          requestId: "post_1",
          tenant: submittedTenant,
          state: "ready",
          outcome: "completed",
          artifactsAvailable: true,
          artifacts: [
            {
              locale: "en",
              deliverable: "article",
              role: "original",
              parentRevision: "",
              hash: "sha256:artifact-en",
              status: "verified",
              revision: 1,
              document: {},
            },
          ],
          evidence: overrides.readyEvidence ?? { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
          evidenceSource: null,
          delivery: { state: "not_requested" },
          error: "",
          nextActions: ["publish", "cancel"],
        },
      };
    }
    if (request.method === "GET" && request.pathname === "/v1/posts/post_1/artifact/en") {
      return {
        status: 200,
        json: {
          post_id: "post_1",
          locale: "en",
          deliverable: "article",
          title: "What is on the winter menu",
          body_markdown: "Soup, and more soup.",
          content_hash: "sha256:artifact-en",
        },
      };
    }
    return { status: 501, json: { error: "not implemented" } };
  };
}

describe("the executor with the real clients", () => {
  it("runs an article from compose to a projected draft", async () => {
    const { database } = setup();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write about the winter menu", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-1", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("succeeded");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.providerManifestId).toBe("m_7afbdf4a80e6a60f952a9014");
    expect(stored.providerManifestHash).toBe(MANIFEST_HASH);
    expect(stored.providerManifestItemCount).toBe(2);
    expect(JSON.parse(stored.providerGapsJson ?? "[]")).toEqual([
      { field: "research_unavailable", why: "no finished research run was supplied" },
    ]);
    expect(stored.artifactHash).toBe("sha256:artifact-en");
    expect(stored.assessment).toBe("verified");
    expect(JSON.parse(stored.localeOutputsJson ?? "[]")).toEqual([
      { locale: "en", title: "What is on the winter menu", body: "Soup, and more soup.", hash: "sha256:artifact-en" },
    ]);

    const generation = stub.requests.find((request) => request.pathname === "/v1/generations")!.body as Record<string, unknown>;
    expect(generation).toMatchObject({
      tenant: "fixture-site-editorial",
      locales: ["en"],
      deliverable: "article",
      evidence: { manifest_hash: MANIFEST_HASH },
      policy: { publish: false, approval: "none", on_unverified: "hold" },
      metadata: { platform_job_id: job.id, platform_run_id: claimed!.run.id, platform_customer_id: "tenant-a" },
    });
    expect(String(generation.idempotency_key)).toBe(claimed!.run.generationKey);
    for (const path of stub.paths()) expect(path).not.toMatch(/publish|approve/);
  });

  it("persists an unassessed draft when evidence counts are missing", async () => {
    const { database } = setup();
    const stub = await startStub(recordedService({ readyEvidence: { status: "supported" } }));
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write about the winter menu", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-missing-evidence", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("held");
    expect(result.run?.reasonCode).toBe("artifact_unassessed");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.assessment).toBe("unassessed");
    expect(stored.outcome).toBe("held");
    expect(JSON.parse(stored.localeOutputsJson ?? "[]")).toEqual([
      { locale: "en", title: "What is on the winter menu", body: "Soup, and more soup.", hash: "sha256:artifact-en" },
    ]);
  });

  it("observes against the pinned submission tenant after the live mapping changes", async () => {
    const { database, sqlite } = setup();
    const queued = {
      schemaVersion: "generation/1",
      requestId: "post_pinned",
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
    };
    const stub = await startStub((request) => {
      if (request.method === "GET" && request.pathname === "/v1/research-runs") {
        return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
      }
      if (request.method === "POST" && request.pathname === "/v1/manifests") {
        return { status: 201, json: { id: "m_7afbdf4a80e6a60f952a9014", hash: MANIFEST_HASH } };
      }
      if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
        return { status: 200, json: manifestDocument("article") };
      }
      if (request.method === "POST" && request.pathname === "/v1/generations") {
        return { status: 202, json: queued };
      }
      if (request.method === "GET" && request.pathname === "/v1/generations/post_pinned") {
        return {
          status: 200,
          json: {
            ...queued,
            state: "ready",
            outcome: "completed",
            artifactsAvailable: true,
            artifacts: [{
              locale: "en",
              deliverable: "article",
              role: "original",
              parentRevision: "",
              hash: "sha256:pinned-en",
              status: "verified",
              revision: 1,
              document: {
                schemaVersion: "deliverable/1",
                kind: "article",
                locale: "en",
                title: "Pinned tenant draft",
                body_markdown: "Still the pinned tenant.",
              },
            }],
            evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
            nextActions: ["publish", "cancel"],
          },
        };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write about the winter menu", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-pinned-tenant", now: FIXED_NOW });
    const first = await runContentJob(database, message((await readContentJobRun(database, claimed!.run.id))!), deps, FIXED_NOW);
    expect(first.state).toBe("running");
    expect((await readContentJobRun(database, claimed!.run.id))!.submissionTenant).toBe("fixture-site-editorial");

    // The live mapping changes after submit; observation must stay on the pinned request tenant.
    sqlite.prepare("UPDATE bindings SET value = 'changed-editorial' WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'").run();
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("succeeded");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.assessment).toBe("verified");
    expect(stored.submissionTenant).toBe("fixture-site-editorial");
    // One observation after the queued submit, then one fresh re-observation before the draft write.
    expect(stub.requests.filter((request) => request.pathname === "/v1/generations/post_pinned")).toHaveLength(2);
  });

  it("fails closed for an unpinned legacy pending run without substituting the mapping", async () => {
    const { database, sqlite } = setup();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write about the winter menu", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-legacy-unpinned", now: FIXED_NOW });
    const first = await runContentJob(database, message((await readContentJobRun(database, claimed!.run.id))!), deps, FIXED_NOW);
    expect(first.state).toBe("running");

    // Legacy pending rows predate the pinned submission identity; a live mapping must not stand in.
    sqlite.prepare("UPDATE content_job_runs SET submission_tenant = NULL, submission_digest = NULL WHERE id = ?").run(claimed!.run.id);
    sqlite.prepare("UPDATE bindings SET value = 'changed-editorial' WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'").run();
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("failed");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.reasonCode).toBe("editorial_tenant_unpinned");
    expect(stored.reasonDetail).toContain("Start a new draft");
    expect(stored.localeOutputsJson).toBeNull();
    expect(stub.requests.filter((request) => request.pathname.startsWith("/v1/generations/post_"))).toHaveLength(0);
    expect(stub.paths().some((path) => /publish|approve/.test(path))).toBe(false);
  });

  it("keeps a saved historical draft readable when its row has no pinned tenant", async () => {
    const { database, sqlite } = setup();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write about the winter menu", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-historical-draft", now: FIXED_NOW });
    const first = await runContentJob(database, message((await readContentJobRun(database, claimed!.run.id))!), deps, FIXED_NOW);
    expect(first.state).toBe("running");
    const result = await drive(database, claimed!.run.id, deps);
    expect(result.state).toBe("succeeded");

    sqlite.prepare("UPDATE content_job_runs SET submission_tenant = NULL, submission_digest = NULL WHERE id = ?").run(claimed!.run.id);
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.outcome).toBe("succeeded");
    expect(JSON.parse(stored.localeOutputsJson ?? "[]")).toEqual([
      { locale: "en", title: "What is on the winter menu", body: "Soup, and more soup.", hash: "sha256:artifact-en" },
    ]);
  });

  it("drives a collection_entry run to the service's own 422", async () => {
    const { database } = setup();
    const stub = await startStub(recordedService({ collectionEntryRejects: true }));
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "collection_entry",
        instruction: "Add the winter menu as a collection entry",
        destinationRef: "fixture-site",
        target: { collection: "posts" },
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-collection", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    // The deployed Editorial has no `collection_entry` deliverable yet, so this is the honest
    // outcome of a real call until its branch ships the document.
    expect(result.state).toBe("failed");
    expect(result.run!.reasonCode).toBe("editorial_invalid_brief");
    expect(result.run!.reasonDetail).toContain("deliverable");

    const purpose = (stub.requests.find((request) => request.method === "POST" && request.pathname === "/v1/manifests")!.body as { purpose?: string }).purpose;
    expect(purpose).toBe("collection_entry");
    const generation = stub.requests.find((request) => request.pathname === "/v1/generations")!.body as Record<string, unknown>;
    expect(generation).toMatchObject({ format: "page_update", deliverable: "collection_entry" });
    for (const path of stub.paths()) expect(path).not.toMatch(/publish|approve/);
  });

  it("rejects an observed artifact whose deliverable does not match the pinned content kind before storing outputs", async () => {
    const { database } = setup();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "collection_entry",
        instruction: "Add the winter menu as a collection entry",
        destinationRef: "fixture-site",
        target: { collection: "posts" },
        locales: ["en"],
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-collection-mismatch", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    // The producer answered with an article artifact for a collection_entry run. The pinned
    // contentKind from the frozen definition rejects it before any outputs are stored.
    expect(result.state).toBe("failed");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.reasonCode).toBe("editorial_bad_response");
    expect(stored.localeOutputsJson).toBeNull();
    expect(stored.artifactHash).toBeNull();
    expect(stub.requests.filter((request) => request.pathname === "/v1/generations/post_1")).toHaveLength(1);
    expect(stub.requests.filter((request) => request.pathname.startsWith("/v1/posts/post_1/artifact/"))).toHaveLength(0);
    for (const path of stub.paths()) expect(path).not.toMatch(/publish|approve/);
  });

  it.each(["unchanged", "tenant", "brief"])("fences lost-submit replay: %s", async (change) => {
    const { database, sqlite } = setup();
    let generationPosts = 0;
    const queued = {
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
    };
    const stub = await startStub((request) => {
      if (request.method === "GET" && request.pathname === "/v1/research-runs") {
        return { status: 200, json: { schemaVersion: "research-runs/1", items: [] } };
      }
      if (request.method === "POST" && request.pathname === "/v1/manifests") {
        return { status: 201, json: { id: "m_7afbdf4a80e6a60f952a9014", hash: MANIFEST_HASH } };
      }
      if (request.method === "GET" && request.pathname.startsWith("/v1/manifests/")) {
        return { status: 200, json: manifestDocument("article") };
      }
      if (request.method === "POST" && request.pathname === "/v1/generations") {
        generationPosts += 1;
        // The first submit never reaches the caller: the stub answers too late. The second is
        // the service's idempotent replay of the same key.
        return generationPosts === 1 ? { status: 202, json: queued, delayMs: 300 } : { status: 200, json: queued };
      }
      if (request.method === "GET" && request.pathname === "/v1/generations/post_1") {
        return {
          status: 200,
          json: {
            ...queued,
            state: "ready",
            outcome: "completed",
            artifactsAvailable: true,
            artifacts: [
              { locale: "en", deliverable: "article", role: "original", parentRevision: "", hash: "sha256:artifact-en", status: "verified", revision: 1, document: {} },
            ],
            evidence: { status: "supported", supported: 2, unassessed: 0, unsupported: 0 },
          },
        };
      }
      if (request.pathname === "/v1/posts/post_1/artifact/en") {
        return { status: 200, json: { post_id: "post_1", locale: "en", deliverable: "article", title: "Reconciled", body_markdown: "Same key, one post.", content_hash: "sha256:artifact-en" } };
      }
      return { status: 501, json: { error: "not implemented" } };
    });
    other.push(stub);
    const deps = realDeps(stub, database, 40);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write something resilient", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-timeout", now: FIXED_NOW });
    if (change !== "unchanged") {
      await runContentJob(database, message(claimed!.run), deps, FIXED_NOW);
      if (change === "tenant") sqlite.exec("UPDATE bindings SET value='other' WHERE system='editorial_tenant'");
      else sqlite.exec("UPDATE business_profiles SET name='Changed'");
      await drive(database, claimed!.run.id, deps);
      expect((await readContentJobRun(database, claimed!.run.id))?.reasonCode).toBe("submission_changed");
      expect(stub.requests.filter((r) => r.pathname === "/v1/generations")).toHaveLength(1);
      return;
    }
    const result = await drive(database, claimed!.run.id, deps);

    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.generationKey).toBeTruthy();
    const generationRequests = stub.requests.filter(
      (request) => request.method === "POST" && request.pathname === "/v1/generations",
    );
    expect(generationRequests).toHaveLength(2);
    const keys = generationRequests.map((request) => (request.body as { idempotency_key?: string }).idempotency_key);
    expect(keys).toEqual([stored.generationKey, stored.generationKey]);
    expect(generationRequests[0]!.rawBody).toBe(generationRequests[1]!.rawBody);
    expect(result.state).toBe("succeeded");
    expect(stored.outcome).toBe("succeeded");
    expect(stored.editorialPostId).toBe("post_1");
    expect(stored.reasonCode).toBeNull();
  });

  it("holds a missing Editorial tenant before any request", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'").run();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write something", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-unmapped", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("editorial_tenant_unmapped");
    expect(stub.requests).toHaveLength(0);
  });

  it("holds a missing site mapping before any request", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'tenant-a' AND system = 'crawlseo_site'").run();
    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-a", contentKind: "article", instruction: "Write something", destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-unmapped-site", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_not_mapped");
    expect(result.run!.reasonDetail).toContain("site");
    expect(stub.requests).toHaveLength(0);
  });
});

describe("a job with no destination", () => {
  it("runs the pipeline to an artifact and delivers nothing", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-b", "no-site");
    // A tenant the platform maps a project and an Editorial tenant for, and no site at all.
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'tenant-b' AND system IN ('crawlseo_site', 'wix_site')").run();

    const stub = await startStub(recordedService());
    other.push(stub);
    const deps = realDeps(stub, database);

    const job = await createContentJob(
      database,
      { customerId: "tenant-b", contentKind: "article", instruction: "Write what the research supports", destinationRef: "", locales: ["en"], createdBy: "fixture-owner" },
      FIXED_NOW,
    );
    expect(job.destinationRef).toBe("");

    const claimed = await claimManualOccurrence(database, "tenant-b", job.id, { requestId: "request-artifact", now: FIXED_NOW });
    const result = await drive(database, claimed!.run.id, deps);

    expect(result.state).toBe("succeeded");
    const stored = (await readContentJobRun(database, claimed!.run.id))!;
    expect(stored.outcome).toBe("succeeded");
    expect(stored.reasonDetail).toContain("no destination");
    expect(stored.editorialPostId).toBeTruthy();
    expect(stored.providerManifestId).toBeTruthy();
    // Nothing was delivered: no write and no readback were attempted.
    expect(stub.paths().some((path) => /publish|approve/.test(path))).toBe(false);
  });

  it("refuses to publish into a destination it does not have", async () => {
    const { database } = setup();
    await expect(
      createContentJob(
        database,
        { customerId: "tenant-a", contentKind: "article", instruction: "Anything", destinationRef: "", delivery: "publish", createdBy: "fixture-owner" },
        FIXED_NOW,
      ),
    ).rejects.toThrow(/no destination cannot publish/);
  });
});
