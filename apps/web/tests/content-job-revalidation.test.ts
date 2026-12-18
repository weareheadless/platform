import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  approveContentJobArtifact,
  claimManualOccurrence,
  createContentJob,
  readContentJobRun,
  retryContentJobDelivery,
  runContentJob,
  type ContentJobDeps,
  type ContentJobMessage,
  type ContentJobRun,
  type EditorialClient,
} from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { readOwnerContentContext } from "@/lib/content-job-context";
import { HttpEditorialClient } from "@/lib/editorial-client";
import { CmsDestination, FakeProvider, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import type { D1Database } from "@/lib/d1";

/**
 * Q1f proof: approval and a fresh destination write re-observe Editorial through the pinned
 * frozen identity and require the current verified artifact to match the saved hash and exact
 * stored outputs (including typed fields). Transport is injected into the real client; no network
 * or live service is used. The producer fixtures are the local quality-wire exports.
 */

const FIXTURE_DIR = new URL("./fixtures/quality-wire/", import.meta.url);
const QUALITY_WIRE_TENANT = "quality-wire-demo";
const VERIFIED_POST_ID = "post_quality_wire_completed_verified_en";

type EnvelopeArtifact = {
  locale?: string;
  deliverable?: string;
  status?: string;
  hash?: string;
  document?: Record<string, unknown>;
  [key: string]: unknown;
};

type FixtureEnvelope = {
  schemaVersion?: unknown;
  requestId: string;
  tenant: string;
  state?: string;
  outcome?: string | null;
  artifacts?: EnvelopeArtifact[];
  evidence?: Record<string, unknown>;
  error?: string;
  refusal?: unknown;
  [key: string]: unknown;
};

type ProducerSample = {
  envelope: FixtureEnvelope;
};

function loadFixture(filename: string): ProducerSample {
  return JSON.parse(readFileSync(new URL(filename, FIXTURE_DIR), "utf8")) as ProducerSample;
}

const verifiedSample = loadFixture("completed_verified_en.json");
const deletedSample = loadFixture("ready_then_evidence_deleted_en.json");
const partialSample = loadFixture("completed_with_gaps_partial_en.json");
const heldSample = loadFixture("held_needs_input.json");

function verifiedEnvelope(): FixtureEnvelope {
  const envelope = structuredClone(verifiedSample.envelope);
  envelope.requestId = VERIFIED_POST_ID;
  envelope.tenant = QUALITY_WIRE_TENANT;
  return envelope;
}

function fixtureEnvelopeForPost(sample: ProducerSample, postId: string): FixtureEnvelope {
  const envelope = structuredClone(sample.envelope);
  envelope.requestId = postId;
  envelope.tenant = QUALITY_WIRE_TENANT;
  return envelope;
}

function deletedEnvelope(postId: string): FixtureEnvelope {
  return fixtureEnvelopeForPost(deletedSample, postId);
}

function withDocument(
  envelope: FixtureEnvelope,
  mutate: (document: Record<string, unknown>) => void,
): FixtureEnvelope {
  const next = structuredClone(envelope);
  const artifact = next.artifacts?.[0];
  if (!artifact?.document) throw new Error("fixture has no typed document");
  mutate(artifact.document);
  return next;
}

type FeedReply = { status?: number; json?: unknown; throwError?: Error };

type FeedBehavior = (method: string, pathname: string) => FeedReply | null | undefined;

type Feed = {
  fetch: typeof fetch;
  calls: { method: string; pathname: string }[];
  setEnvelope: (envelope: FixtureEnvelope) => void;
  setBehavior: (behavior: FeedBehavior | null) => void;
  observeCount: () => number;
  submitCount: () => number;
  postLookupCount: () => number;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createFeed(initial: FixtureEnvelope): Feed {
  let current = structuredClone(initial);
  let behavior: FeedBehavior | null = null;
  const calls: { method: string; pathname: string }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, pathname: url.pathname });
    if (method === "POST" && url.pathname === "/v1/generations") {
      return jsonResponse(202, {
        schemaVersion: "generation/1",
        requestId: current.requestId,
        tenant: current.tenant,
        state: "queued",
        outcome: null,
        artifactsAvailable: false,
        artifacts: [],
        evidence: { status: "none", supported: 0, unassessed: 0, unsupported: 0 },
        evidenceSource: null,
        delivery: { state: "pending" },
        error: "",
        nextActions: ["wait", "cancel"],
      });
    }
    const handled = behavior?.(method, url.pathname);
    if (handled) {
      if (handled.throwError) throw handled.throwError;
      return jsonResponse(handled.status ?? 200, handled.json ?? {});
    }
    if (method === "GET" && url.pathname === `/v1/generations/${encodeURIComponent(current.requestId)}`) {
      return jsonResponse(200, current);
    }
    if (url.pathname.startsWith("/v1/posts/")) {
      return jsonResponse(404, { error: "raw post routes are not expected" });
    }
    return jsonResponse(501, { error: `unexpected ${method} ${url.pathname}` });
  }) as typeof fetch;
  return {
    fetch: fetchImpl,
    calls,
    setEnvelope: (envelope) => {
      current = structuredClone(envelope);
    },
    setBehavior: (next) => {
      behavior = next;
    },
    observeCount: () =>
      calls.filter((call) => call.method === "GET" && call.pathname.startsWith("/v1/generations/")).length,
    submitCount: () => calls.filter((call) => call.method === "POST" && call.pathname === "/v1/generations").length,
    postLookupCount: () => calls.filter((call) => call.pathname.startsWith("/v1/posts/")).length,
  };
}

function message(run: ContentJobRun, leaseOwner = run.leaseOwner ?? ""): ContentJobMessage {
  return {
    kind: "content-job",
    version: 1,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    leaseOwner,
  };
}

async function drive(database: D1Database, runId: string, deps: ContentJobDeps) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, FIXED_NOW);
  for (let index = 0; index < 4 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, FIXED_NOW);
  }
  return result;
}

type Setup = {
  database: D1Database;
  sqlite: ReturnType<typeof testDatabase>["sqlite"];
  feed: Feed;
  editorial: HttpEditorialClient;
  destination: CmsDestination;
  deps: ContentJobDeps;
};

function setup(initial = verifiedEnvelope()): Setup {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  sqlite
    .prepare("UPDATE bindings SET value = ? WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'")
    .run(QUALITY_WIRE_TENANT);
  const feed = createFeed(initial);
  const editorial = new HttpEditorialClient({
    settings: async () => ({ baseUrl: "http://editorial.invalid", token: "fixture-token" }),
    ownerContext: (customerId) => readOwnerContentContext(database, customerId),
    fetch: feed.fetch,
    timeoutMs: 1_000,
  });
  const destination = new CmsDestination();
  const deps: ContentJobDeps = {
    now: () => FIXED_NOW,
    destinationFor: async (customerId, target) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    mappingFor: (customerId, destinationRef) => readContentJobMapping(database, customerId, destinationRef),
    provider: new FakeProvider(),
    editorial,
  };
  return { database, sqlite, feed, editorial, destination, deps };
}

let requestSeq = 0;

async function waitingRun(options: {
  envelope?: FixtureEnvelope;
  overrides?: Partial<Parameters<typeof createContentJob>[1]>;
} = {}) {
  const context = setup(options.envelope ?? verifiedEnvelope());
  requestSeq += 1;
  const job = await createContentJob(
    context.database,
    {
      customerId: "tenant-a",
      contentKind: "article",
      instruction: "Write the verified article",
      subject: "Verified article",
      destinationRef: "fixture-site",
      target: { collection: "posts" },
      locales: ["en"],
      delivery: "publish",
      createdBy: "fixture-owner",
      ...options.overrides,
    },
    FIXED_NOW,
  );
  const claimed = await claimManualOccurrence(context.database, "tenant-a", job.id, {
    requestId: `revalidation-${requestSeq}`,
    now: FIXED_NOW,
  });
  const result = await drive(context.database, claimed!.run.id, context.deps);
  expect(result.state).toBe("held");
  expect(result.run!.reasonCode).toBe("approval_required");
  const run = (await readContentJobRun(context.database, claimed!.run.id))!;
  return { ...context, job, run };
}

function draftState(run: ContentJobRun) {
  return {
    localeOutputsJson: run.localeOutputsJson,
    artifactHash: run.artifactHash,
    assessment: run.assessment,
    editorialEvidenceJson: run.editorialEvidenceJson,
    editorialPostId: run.editorialPostId,
    submissionTenant: run.submissionTenant,
    submissionDigest: run.submissionDigest,
  };
}

describe("Q1f re-observe before approval and fresh delivery", () => {
  it("re-observes the pinned verified artifact before approval and before the fresh write (positive control)", async () => {
    const { database, sqlite, feed, destination, deps, job, run } = await waitingRun();
    expect(feed.submitCount()).toBe(1);
    expect(feed.observeCount()).toBe(1);
    expect(destination.writeCalls).toBe(0);
    const original = draftState(run);
    // A changed live mapping cannot redirect the observation: the frozen submission tenant stays pinned.
    sqlite
      .prepare("UPDATE bindings SET value = ? WHERE customer_id = 'tenant-a' AND system = 'editorial_tenant'")
      .run("changed-live-editorial-tenant");

    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    expect("error" in approved).toBe(false);
    if ("error" in approved) throw new Error(approved.error);
    expect(feed.observeCount()).toBe(2);
    expect(feed.submitCount()).toBe(1);
    expect(destination.writeCalls).toBe(0);
    const approvedRun = (await readContentJobRun(database, run.id))!;
    expect(approvedRun.approvalActor).toBe("fixture-owner");
    expect(approvedRun.approvalHash).toBe(run.artifactHash);
    expect(draftState(approvedRun)).toEqual(original);

    const delivered = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(delivered.state).toBe("succeeded");
    expect(feed.observeCount()).toBe(3);
    expect(feed.submitCount()).toBe(1);
    expect(feed.postLookupCount()).toBe(0);
    expect(destination.writeCalls).toBe(1);
    expect(destination.entries.size).toBe(1);
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.outcome).toBe("succeeded");
    expect(stored.deliveryReceipt).toBeTruthy();
    expect(stored.externalEntryId).toBeTruthy();
    expect(draftState(stored)).toEqual(original);

    const duplicate = await runContentJob(database, message(delivered.run!), deps, FIXED_NOW);
    expect(duplicate.state).toBe("succeeded");
    expect(feed.observeCount()).toBe(3);
    expect(destination.writeCalls).toBe(1);
  });

  it("re-observes before a draft-authority destination write and blocks a mutated artifact without writing", async () => {
    // Draft authority (the EmDash shape): no approval, but a fresh write still re-observes.
    {
      const { database, feed, destination, deps } = setup();
      const job = await createContentJob(
        database,
        {
          customerId: "tenant-a",
          contentKind: "article",
          instruction: "Write a draft article",
          subject: "Draft article",
          destinationRef: "fixture-site",
          target: { collection: "posts" },
          locales: ["en"],
          delivery: "draft",
          createdBy: "fixture-owner",
        },
        FIXED_NOW,
      );
      const claimed = await claimManualOccurrence(database, "tenant-a", job.id, {
        requestId: "revalidation-draft-positive",
        now: FIXED_NOW,
      });
      const result = await drive(database, claimed!.run.id, deps);
      expect(result.state).toBe("succeeded");
      expect(feed.observeCount()).toBe(2);
      expect(destination.writeCalls).toBe(1);
      expect(destination.writes[0]?.action).toBe("draft");
      const stored = (await readContentJobRun(database, claimed!.run.id))!;
      expect(stored.approvalHash).toBeNull();
      expect(stored.deliveryReceipt).toBeTruthy();
    }

    // Mutated title/body with the same hash before the fresh draft write: held, no write.
    {
      const { database, feed, destination, deps } = setup();
      const created = await createContentJob(
        database,
        {
          customerId: "tenant-a",
          contentKind: "article",
          instruction: "Write a draft article",
          subject: "Draft article",
          destinationRef: "fixture-site",
          target: { collection: "posts" },
          locales: ["en"],
          delivery: "draft",
          createdBy: "fixture-owner",
        },
        FIXED_NOW,
      );
      const claimed = await claimManualOccurrence(database, "tenant-a", created.id, {
        requestId: "revalidation-draft-mutated",
        now: FIXED_NOW,
      });
      const run = (await readContentJobRun(database, claimed!.run.id))!;
      const first = await runContentJob(database, message(run), deps, FIXED_NOW);
      expect(first.state).toBe("running");
      const changed = withDocument(verifiedEnvelope(), (document) => {
        document.title = "Changed title with the same hash";
        document.body_markdown = "Changed body with the same hash.";
      });
      let generationReads = 0;
      feed.setBehavior((method, pathname) => {
        if (method === "GET" && pathname.startsWith("/v1/generations/")) {
          generationReads += 1;
          if (generationReads === 2) return { status: 200, json: changed };
        }
        return null;
      });
      const result = await drive(database, claimed!.run.id, deps);
      expect(generationReads).toBe(2);
      expect(result.state).toBe("held");
      expect(result.run!.reasonCode).toBe("artifact_changed");
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, claimed!.run.id))!;
      expect(stored.approvalHash).toBeNull();
      expect(stored.deliveryOperationKey).toBeNull();
      expect(stored.externalEntryId).toBeNull();
      expect(stored.deliveryReceipt).toBeNull();
    }
  });

  it("fails closed when evidence is lost before approval and keeps the original draft", async () => {
    const { database, feed, destination, deps, job, run } = await waitingRun();
    const original = draftState(run);
    feed.setEnvelope(deletedEnvelope(VERIFIED_POST_ID));

    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    expect(approved).toEqual({ error: "evidence_unavailable" });
    expect(feed.observeCount()).toBe(2);
    expect(feed.submitCount()).toBe(1);
    expect(feed.postLookupCount()).toBe(0);
    expect(destination.writeCalls).toBe(0);
    expect(destination.entries.size).toBe(0);

    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.approvalHash).toBeNull();
    expect(stored.approvalActor).toBeNull();
    expect(stored.outcome).toBe("held");
    expect(stored.reasonCode).toBe("evidence_unavailable");
    expect(stored.reasonDetail).toContain("retained source evidence is missing");
    for (const forbidden of ["src_wire_prices", "src_wire_supply", "corrupt for 2 source(s)"]) {
      expect(stored.reasonDetail).not.toContain(forbidden);
    }
    expect(draftState(stored)).toEqual(original);
  });

  it("fails closed when evidence is lost between approval and fresh delivery without writing or retrying", async () => {
    const { database, feed, destination, deps, job, run } = await waitingRun();
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const beforeDelivery = (await readContentJobRun(database, run.id))!;
    const original = draftState(beforeDelivery);
    const observationsBefore = feed.observeCount();
    feed.setEnvelope(deletedEnvelope(VERIFIED_POST_ID));

    const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("evidence_unavailable");
    expect(result.run!.reasonDetail).toContain("retained source evidence is missing");
    expect(feed.observeCount()).toBe(observationsBefore + 1);
    expect(feed.submitCount()).toBe(1);
    expect(destination.writeCalls).toBe(0);
    expect(destination.entries.size).toBe(0);

    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.outcome).toBe("held");
    expect(stored.deliveryOperationKey).toBeNull();
    expect(stored.externalEntryId).toBeNull();
    expect(stored.deliveryReceipt).toBeNull();
    expect(stored.approvalHash).toBe(beforeDelivery.approvalHash);
    expect(draftState(stored)).toEqual(original);

    // A repeat of the held execution does not observe again or write.
    const repeat = await runContentJob(database, message(result.run!), deps, FIXED_NOW);
    expect(repeat.state).toBe("held");
    expect(feed.observeCount()).toBe(observationsBefore + 1);
    expect(destination.writeCalls).toBe(0);
  });

  it("fails closed when the hash matches but typed content or body changed", async () => {
    const initialWithFields = withDocument(verifiedEnvelope(), (document) => {
      document.fields = [
        { slot: "title", value: "Original typed title" },
        { slot: "slug", value: "original-slug" },
      ];
    });

    // Changed typed fields between generation and approval.
    {
      const { database, destination, deps, job, run, feed } = await waitingRun({ envelope: initialWithFields });
      const original = draftState(run);
      expect(JSON.parse(original.localeOutputsJson ?? "[]")).toEqual([
        expect.objectContaining({
          fields: [
            { slot: "title", value: "Original typed title" },
            { slot: "slug", value: "original-slug" },
          ],
        }),
      ]);
      const changed = withDocument(initialWithFields, (document) => {
        document.fields = [
          { slot: "title", value: "Changed typed title" },
          { slot: "slug", value: "original-slug" },
        ];
      });
      feed.setEnvelope(changed);
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "artifact_changed" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.approvalHash).toBeNull();
      expect(stored.reasonCode).toBe("artifact_changed");
      expect(draftState(stored)).toEqual(original);
    }

    // Changed title/body with the same hash between approval and delivery.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      if ("error" in approved) throw new Error(approved.error);
      const before = (await readContentJobRun(database, run.id))!;
      const original = draftState(before);
      const changed = withDocument(verifiedEnvelope(), (document) => {
        document.title = "Changed title with the same hash";
        document.body_markdown = "Changed body with the same hash.";
      });
      feed.setEnvelope(changed);
      const observationsBefore = feed.observeCount();
      const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
      expect(result.state).toBe("held");
      expect(result.run!.reasonCode).toBe("artifact_changed");
      expect(result.run!.reasonDetail).toContain("changed in Editorial");
      expect(feed.observeCount()).toBe(observationsBefore + 1);
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.deliveryOperationKey).toBeNull();
      expect(draftState(stored)).toEqual(original);
    }
  });

  it("fails closed on missing pins, outage, pending and malformed observations with safe owner copy", async () => {
    // Missing pins fail before any Editorial request.
    for (const [name, column, expected] of [
      ["tenant", "submission_tenant", "editorial_tenant_unpinned"],
      ["digest", "submission_digest", "artifact_not_verifiable"],
      ["post", "editorial_post_id", "artifact_not_verifiable"],
    ] as const) {
      const { database, sqlite, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      sqlite.prepare(`UPDATE content_job_runs SET ${column} = NULL WHERE id = ?`).run(run.id);
      const observationsBefore = feed.observeCount();
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved, name).toEqual({ error: expected });
      expect(feed.observeCount(), name).toBe(observationsBefore);
      expect(destination.writeCalls, name).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode, name).toBe(expected);
      expect(stored.approvalHash, name).toBeNull();
      expect(stored.localeOutputsJson, name).toBe(original.localeOutputsJson);
      expect(stored.artifactHash, name).toBe(original.artifactHash);
      expect(stored.assessment, name).toBe(original.assessment);
      expect(stored.editorialEvidenceJson, name).toBe(original.editorialEvidenceJson);
    }

    // Outage: transport throw must not leak its message, no approval.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      feed.setBehavior((method, pathname) => {
        if (method === "GET" && pathname.startsWith("/v1/generations/")) {
          return { throwError: new Error("SECRET_UPSTREAM_OUTAGE") };
        }
        return null;
      });
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "editorial_unavailable" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("editorial_unavailable");
      expect(stored.reasonDetail).not.toContain("SECRET");
      expect(draftState(stored)).toEqual(original);
    }

    // Pending: a draft that is still running is not approved.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      feed.setBehavior((method, pathname) => {
        if (method === "GET" && pathname.startsWith("/v1/generations/")) {
          return { status: 200, json: { ...verifiedEnvelope(), state: "drafting", outcome: null } };
        }
        return null;
      });
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "artifact_pending" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("artifact_pending");
      expect(stored.reasonDetail).toContain("still checking");
      expect(draftState(stored)).toEqual(original);
    }

    // Malformed response: fail closed with local copy and no writes.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      feed.setBehavior((method, pathname) => {
        if (method === "GET" && pathname.startsWith("/v1/generations/")) {
          return { status: 200, json: { ...verifiedEnvelope(), artifacts: "not-an-array" } };
        }
        return null;
      });
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "editorial_bad_response" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("editorial_bad_response");
      expect(stored.reasonDetail).not.toContain("SECRET");
      expect(draftState(stored)).toEqual(original);
    }

    // Malformed settled shape from a typed double also fails closed.
    {
      const { database, destination, deps, job, run } = await waitingRun();
      const broken: EditorialClient = {
        submit: (input) => deps.editorial.submit(input),
        observe: async () => ({
          state: "settled",
          postId: run.editorialPostId!,
          artifactHash: run.artifactHash!,
          assessment: "verified",
          outputs: "not-an-array" as unknown as [],
        }),
      };
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, { editorial: broken });
      expect(approved).toEqual({ error: "artifact_not_verifiable" });
      expect(destination.writeCalls).toBe(0);
    }

    // An unassessed current state from the real partial-evidence fixture fails closed.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      feed.setEnvelope(fixtureEnvelopeForPost(partialSample, VERIFIED_POST_ID));
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "artifact_changed" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("artifact_changed");
      expect(stored.reasonDetail).toContain("no longer reports this draft as verified");
      expect(draftState(stored)).toEqual(original);
    }

    // A held current state from the real needs-input fixture fails closed with no raw prose.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      feed.setEnvelope(fixtureEnvelopeForPost(heldSample, VERIFIED_POST_ID));
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "artifact_held" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("artifact_held");
      expect(stored.reasonDetail).not.toContain("src_wire");
      expect(draftState(stored)).toEqual(original);
    }

    // A typed refusal present beside an otherwise matching settled artifact is never accepted.
    {
      const { database, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      const refused = {
        state: "settled",
        postId: run.editorialPostId!,
        artifactHash: run.artifactHash!,
        assessment: "verified",
        outputs: JSON.parse(run.localeOutputsJson ?? "[]"),
        refusal: {
          decision: "refuse",
          reason: "evidence_unavailable",
          rationale: "SECRET_PRODUCER_RATIONALE",
        },
      } as unknown as Awaited<ReturnType<EditorialClient["observe"]>>;
      const client: EditorialClient = {
        submit: (input) => deps.editorial.submit(input),
        observe: async () => refused,
      };
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, { editorial: client });
      expect(approved).toEqual({ error: "evidence_unavailable" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("evidence_unavailable");
      expect(stored.reasonDetail).not.toContain("SECRET");
      expect(draftState(stored)).toEqual(original);
    }

    // A changed artifact hash is rejected even when the outputs are otherwise still present.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const original = draftState(run);
      const changed = verifiedEnvelope();
      changed.artifacts![0]!.hash = "sha256:different_hash_for_the_same_draft";
      feed.setEnvelope(changed);
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(approved).toEqual({ error: "artifact_changed" });
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.reasonCode).toBe("artifact_changed");
      expect(stored.reasonDetail).toContain("changed in Editorial");
      expect(draftState(stored)).toEqual(original);
    }
  });

  it("keeps actor and customer isolation on approval", async () => {
    const { database, feed, destination, deps, job, run } = await waitingRun();
    const observationsBefore = feed.observeCount();

    const wrongCustomer = await approveContentJobArtifact(database, "tenant-b", job.id, run.id, "intruder", FIXED_NOW, deps);
    expect(wrongCustomer).toEqual({ error: "job_not_found" });
    expect(feed.observeCount()).toBe(observationsBefore);
    expect(destination.writeCalls).toBe(0);
    const stillWaiting = (await readContentJobRun(database, run.id))!;
    expect(stillWaiting.approvalHash).toBeNull();
    expect(stillWaiting.approvalActor).toBeNull();

    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "owner-a", FIXED_NOW, deps);
    expect("error" in approved).toBe(false);
    if ("error" in approved) throw new Error(approved.error);
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.approvalActor).toBe("owner-a");
    expect(stored.approvalHash).toBe(run.artifactHash);
  });

  it("does not let a late approval failure supersede a newer approval", async () => {
    const { database, sqlite, deps, job, run } = await waitingRun();
    const gateOf = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((release) => { resolve = release; });
      return { promise, resolve };
    };
    const failureGate = gateOf();
    const started = gateOf();
    const slowFailure: EditorialClient = {
      submit: (input) => deps.editorial.submit(input),
      observe: async () => {
        started.resolve();
        await failureGate.promise;
        return { state: "failed", postId: run.editorialPostId!, code: "editorial_unavailable", detail: "SECRET" };
      },
    };
    const late = approveContentJobArtifact(database, "tenant-a", job.id, run.id, "old-approver", FIXED_NOW, { editorial: slowFailure });
    await started.promise;
    const newer = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "new-approver", FIXED_NOW, deps);
    if ("error" in newer) {
      failureGate.resolve();
      throw new Error(newer.error);
    }
    // The newer approval later reaches a hold of its own; the older failed re-observation must
    // not replace that held reason, lease history, or approval record.
    const heldAt = new Date(FIXED_NOW + 60_000).toISOString();
    const heldDetail = "The page changed after the draft was made, so it was not overwritten.";
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'held', reason_code = 'destination_revision_conflict', reason_detail = ?,
                finished_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
          WHERE id = ?`,
      )
      .run(heldDetail, heldAt, heldAt, run.id);
    const afterNewApproval = draftState((await readContentJobRun(database, run.id))!);
    failureGate.resolve();
    expect(await late).toEqual({ error: "editorial_unavailable" });
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.outcome).toBe("held");
    expect(stored.reasonCode).toBe("destination_revision_conflict");
    expect(stored.reasonDetail).toBe(heldDetail);
    expect(stored.finishedAt).toBe(heldAt);
    expect(stored.approvalHash).toBe(newer.run.approvalHash);
    expect(stored.approvalActor).toBe("new-approver");
    expect(draftState(stored)).toEqual(afterNewApproval);
  });

  it("keeps receipt handling and ambiguous-write readback reconciliation independent of evidence", async () => {
    const { database, sqlite, feed, destination, deps, job, run } = await waitingRun();
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);

    destination.readFailures = 1;
    const ambiguous = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(ambiguous.state).toBe("delivery_unknown");
    expect(ambiguous.run!.externalEntryId).toBeTruthy();
    expect(ambiguous.run!.deliveryReceipt).toBeNull();
    expect(destination.writeCalls).toBe(1);
    expect(destination.entries.size).toBe(1);
    const writesAfterAmbiguous = destination.writeCalls;
    const observationsAfterAmbiguous = feed.observeCount();

    // Evidence disappears before reconciliation; reading the written history still succeeds.
    feed.setEnvelope(deletedEnvelope(VERIFIED_POST_ID));
    const retried = await retryContentJobDelivery(database, "tenant-a", job.id, run.id, FIXED_NOW);
    if ("error" in retried) throw new Error(retried.error);
    const reconciled = await runContentJob(database, message(retried.run), deps, FIXED_NOW);
    expect(reconciled.state).toBe("succeeded");
    expect(feed.observeCount()).toBe(observationsAfterAmbiguous);
    expect(destination.writeCalls).toBe(writesAfterAmbiguous);
    expect(destination.entries.size).toBe(1);
    const delivered = (await readContentJobRun(database, run.id))!;
    expect(delivered.deliveryReceipt).toBeTruthy();

    // A run already holding a receipt does not need the evidence again either.
    const leaseOwner = "receipt-branch-lease";
    sqlite
      .prepare(
        `UPDATE content_job_runs
            SET outcome = 'running', stage = 'draft_projected', finished_at = NULL,
                reason_code = NULL, reason_detail = NULL, lease_owner = ?, lease_expires_at = ?
          WHERE id = ?`,
      )
      .run(run.id, leaseOwner, new Date(FIXED_NOW + 10 * 60_000).toISOString());
    const receiptRun = (await readContentJobRun(database, run.id))!;
    const receiptResult = await runContentJob(database, message(receiptRun, leaseOwner), deps, FIXED_NOW);
    expect(receiptResult.state).toBe("succeeded");
    expect(feed.observeCount()).toBe(observationsAfterAmbiguous);
    expect(destination.writeCalls).toBe(writesAfterAmbiguous);
    expect((await readContentJobRun(database, run.id))!.deliveryReceipt).toBeTruthy();
  });

  it("fences approval and delivery after awaited re-observation", async () => {
    // Approval: saved outputs change after re-observation and before the CAS.
    {
      const { database, sqlite, deps, job, run } = await waitingRun();
      let raced = false;
      const racing = new Proxy(database, {
        get(target, property, receiver) {
          if (property === "prepare") {
            return (query: string) => {
              const statement = target.prepare(query);
              if (!query.includes("SET approval_hash")) return statement;
              return {
                bind: (...values: unknown[]) => {
                  const bound = statement.bind(...(values as never[]));
                  return {
                    first: <T = Record<string, unknown>>() => bound.first<T>(),
                    all: <T = Record<string, unknown>>() => bound.all<T>(),
                    run: async () => {
                      if (!raced) {
                        raced = true;
                        sqlite
                          .prepare("UPDATE content_job_runs SET locale_outputs_json = json_set(locale_outputs_json, '$[0].title', ?) WHERE id = ?")
                          .run("Changed typed title during approval await", run.id);
                      }
                      return bound.run();
                    },
                  };
                },
              } as unknown as ReturnType<typeof target.prepare>;
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as D1Database;
      const approved = await approveContentJobArtifact(racing, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      expect(raced).toBe(true);
      expect(approved).toEqual({ error: "artifact_changed" });
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.approvalHash).toBeNull();
      expect(stored.outcome).toBe("held");
    }

    // Delivery: lease is stolen while the fresh write's re-observation is awaited.
    {
      const { database, sqlite, feed, destination, deps, job, run } = await waitingRun();
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      if ("error" in approved) throw new Error(approved.error);
      const original = draftState((await readContentJobRun(database, run.id))!);
      let stolen = false;
      feed.setBehavior((method, pathname) => {
        if (!stolen && method === "GET" && pathname.startsWith("/v1/generations/")) {
          stolen = true;
          sqlite.prepare("UPDATE content_job_runs SET lease_owner = 'stolen-lease' WHERE id = ?").run(run.id);
        }
        return null;
      });
      const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
      expect(stolen).toBe(true);
      expect(result.state).toBe("lease_lost");
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.deliveryOperationKey).toBeNull();
      expect(draftState(stored)).toEqual(original);
    }

    // Delivery: the same owner's lease elapses on the fresh clock while observation is awaited.
    {
      const { database, feed, destination, deps, job, run } = await waitingRun();
      const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
      if ("error" in approved) throw new Error(approved.error);
      const original = draftState((await readContentJobRun(database, run.id))!);
      let now = FIXED_NOW;
      deps.now = () => now;
      feed.setBehavior((method, pathname) => {
        if (method === "GET" && pathname.startsWith("/v1/generations/")) now = FIXED_NOW + 11 * 60_000;
        return null;
      });
      const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
      expect(result.state).toBe("lease_lost");
      expect(destination.writeCalls).toBe(0);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.outcome).toBe("running");
      expect(stored.reasonCode).toBeNull();
      expect(stored.reasonDetail).toBeNull();
      expect(stored.leaseOwner).toBe(approved.leaseOwner);
      expect(stored.deliveryOperationKey).toBeNull();
      expect(stored.externalEntryId).toBeNull();
      expect(stored.deliveryReceipt).toBeNull();
      expect(draftState(stored)).toEqual(original);
    }

    // Delivery: concurrent receipt, external entry or operation-key state during observation is
    // left intact, never overwritten as artifact_changed and never followed by a fresh write.
    {
      const receipt = JSON.stringify({
        state: "ok",
        entryId: "existing-entry",
        revision: "rev-existing",
        live: true,
        url: "https://fixture.invalid/existing-entry",
        fields: {},
      });
      const cases: {
        name: string;
        apply: (sqlite: ReturnType<typeof testDatabase>["sqlite"], runId: string) => void;
        verify: (stored: ContentJobRun) => void;
      }[] = [
        {
          name: "receipt",
          apply: (sqlite, runId) => {
            sqlite.prepare("UPDATE content_job_runs SET delivery_receipt = ? WHERE id = ?").run(receipt, runId);
          },
          verify: (stored) => {
            expect(stored.deliveryReceipt).toBe(receipt);
            expect(stored.externalEntryId).toBeNull();
            expect(stored.deliveryOperationKey).toBeNull();
          },
        },
        {
          name: "external entry",
          apply: (sqlite, runId) => {
            sqlite
              .prepare("UPDATE content_job_runs SET external_entry_id = ?, external_revision = ? WHERE id = ?")
              .run("existing-entry", "rev-existing", runId);
          },
          verify: (stored) => {
            expect(stored.externalEntryId).toBe("existing-entry");
            expect(stored.externalRevision).toBe("rev-existing");
            expect(stored.deliveryReceipt).toBeNull();
            expect(stored.deliveryOperationKey).toBeNull();
          },
        },
        {
          name: "operation key",
          apply: (sqlite, runId) => {
            sqlite.prepare("UPDATE content_job_runs SET delivery_operation_key = ? WHERE id = ?").run("concurrent-delivery-key", runId);
          },
          verify: (stored) => {
            expect(stored.deliveryOperationKey).toBe("concurrent-delivery-key");
            expect(stored.externalEntryId).toBeNull();
            expect(stored.deliveryReceipt).toBeNull();
          },
        },
      ];
      for (const entry of cases) {
        const { database, sqlite, feed, destination, deps, job, run } = await waitingRun();
        const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
        if ("error" in approved) throw new Error(approved.error);
        const original = draftState((await readContentJobRun(database, run.id))!);
        let applied = false;
        feed.setBehavior((method, pathname) => {
          if (!applied && method === "GET" && pathname.startsWith("/v1/generations/")) {
            applied = true;
            entry.apply(sqlite, run.id);
          }
          return null;
        });
        const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
        expect(applied, entry.name).toBe(true);
        expect(result.state, entry.name).toBe("running");
        expect(destination.writeCalls, entry.name).toBe(0);
        expect(destination.entries.size, entry.name).toBe(0);
        const stored = (await readContentJobRun(database, run.id))!;
        expect(stored.outcome, entry.name).toBe("running");
        expect(stored.reasonCode, entry.name).toBeNull();
        expect(stored.reasonDetail, entry.name).toBeNull();
        expect(stored.leaseOwner, entry.name).toBe(approved.leaseOwner);
        entry.verify(stored);
        expect(draftState(stored), entry.name).toEqual(original);
      }
    }
  });
});
