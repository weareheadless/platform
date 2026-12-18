import { describe, expect, it } from "vitest";

import {
  CONTENT_KINDS,
  ContentJobError,
  approveContentJobArtifact,
  claimDueOccurrences,
  claimManualOccurrence,
  countContentJobRuns,
  createContentJob,
  frozenDefinition,
  generationPollBudget,
  listContentJobs,
  readContentJob,
  readContentJobRun,
  readContentJobRunForCustomer,
  recoverExpiredExecutions,
  resumeGenerationObservation,
  retryContentJobDelivery,
  runContentJob,
  setContentJobState,
  type ContentJob,
  type ContentJobMessage,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { destinationAuthorised, type DestinationAdapter } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { CmsDestination, FakeEditorial, FakeProvider, UnsupportedDestination, depsFor, fixedClock, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedBinding, seedProfile, seedTenant, testDatabase } from "./fixtures/fake-d1";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";

/**
 * The invariants of the content-job layer, exercised against the real migrations in SQLite.
 * Every test asserts both the result and the forbidden side effect: a claim that was refused,
 * a generation that was not started, a destination that was not written.
 */

function setup(): { database: D1Database; sqlite: ReturnType<typeof testDatabase>["sqlite"] } {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  return { database, sqlite };
}

async function makeJob(database: D1Database, overrides: Partial<Parameters<typeof createContentJob>[1]> = {}): Promise<ContentJob> {
  return createContentJob(
    database,
    {
      customerId: "tenant-a",
      contentKind: "article",
      instruction: "Write an article about the winter menu",
      destinationRef: "fixture-site",
      locales: ["en"],
      createdBy: "fixture-owner",
      ...overrides,
    },
    FIXED_NOW,
  );
}

/** The production rule the executor trusts: a reference the tenant does not hold is no destination. */
function mappedDeps(
  database: D1Database,
  destination: DestinationAdapter = new CmsDestination(),
  provider = new FakeProvider(),
  editorial = new FakeEditorial(),
  afterStage?: Parameters<typeof depsFor>[0]["afterStage"],
) {
  const deps = depsFor({ destination, provider, editorial, afterStage });
  return {
    ...deps,
    destinationFor: async (customerId: string, target: Parameters<typeof deps.destinationFor>[1]) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    // The real resolver, so every executor test also exercises the mapping holds.
    mappingFor: (customerId: string, destinationRef: string) => readContentJobMapping(database, customerId, destinationRef),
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

async function claim(database: D1Database, jobId: string, requestId = "request-1"): Promise<ContentJobRun> {
  const claimed = await claimManualOccurrence(database, "tenant-a", jobId, { requestId, now: FIXED_NOW });
  if (!claimed) throw new Error("claim returned nothing");
  return claimed.run;
}

async function drive(database: D1Database, runId: string, deps: ReturnType<typeof mappedDeps>, now = FIXED_NOW) {
  let run = (await readContentJobRun(database, runId))!;
  let result = await runContentJob(database, message(run), deps, now);
  for (let index = 0; index < 4 && result.state === "running"; index += 1) {
    run = (await readContentJobRun(database, runId))!;
    result = await runContentJob(database, message(run), deps, now);
  }
  return result;
}

describe("claiming an occurrence", () => {
  it("claims one manual submission once, even when it is submitted twice", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const first = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "same-request", now: FIXED_NOW });
    const second = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "same-request", now: FIXED_NOW });
    expect(first!.created).toBe(true);
    expect(second!.created).toBe(false);
    expect(second!.run.id).toBe(first!.run.id);
    expect(await countContentJobRuns(database, job.id)).toBe(1);

    const editorial = new FakeEditorial();
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);
    await runContentJob(database, message(first!.run), deps, FIXED_NOW);
    await runContentJob(database, message(second!.run), deps, FIXED_NOW);
    expect(editorial.generations.size).toBe(1);
    expect(editorial.submitCalls).toHaveLength(1);
  });

  it("returns the active execution for a second click without a request id", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const first = await claimManualOccurrence(database, "tenant-a", job.id, { now: FIXED_NOW });
    const second = await claimManualOccurrence(database, "tenant-a", job.id, { now: FIXED_NOW });
    expect(second!.created).toBe(false);
    expect(second!.run.id).toBe(first!.run.id);
    expect(await countContentJobRuns(database, job.id)).toBe(1);
  });

  it("claims one due slot once under duplicate and concurrent ticks", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" } });
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run("2026-12-07T09:00:00Z", job.id);
    const [one, two] = await Promise.all([claimDueOccurrences(database, FIXED_NOW), claimDueOccurrences(database, FIXED_NOW)]);
    expect(one.claims.length + two.claims.length).toBe(1);
    expect(await countContentJobRuns(database, job.id)).toBe(1);
    const third = await claimDueOccurrences(database, FIXED_NOW);
    expect(third.claims).toHaveLength(0);
  });

  it("rejects a claim for another tenant and never exposes its job or run", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    expect(await readContentJob(database, "tenant-b", job.id)).toBeNull();
    expect(await claimManualOccurrence(database, "tenant-b", job.id, { now: FIXED_NOW })).toBeNull();
    expect(await readContentJobRunForCustomer(database, "tenant-b", job.id, run.id)).toBeNull();
    expect(await setContentJobState(database, "tenant-b", job.id, "paused", FIXED_NOW)).toBeNull();
    await expect(
      createContentJob(
        database,
        {
          customerId: "tenant-b",
          contentKind: "article",
          instruction: "Try to write into tenant A's site",
          destinationRef: "fixture-site",
          createdBy: "tenant-b",
        },
        FIXED_NOW,
      ),
    ).rejects.toMatchObject({ code: "destination_not_mapped" });
    expect(await destinationAuthorised(database, "tenant-b", "fixture-site")).toBe(false);
  });
});

describe("resuming after a crash", () => {
  const stages = ["destination_resolved", "context_read", "manifest_pinned", "generation_submitted", "generation_settled", "draft_projected"];

  for (const crashStage of stages) {
    it(`reuses the same generation key after a crash at ${crashStage}`, async () => {
      const { database } = setup();
      const job = await makeJob(database);
      const run = await claim(database, job.id);
      const editorial = new FakeEditorial();
      if (crashStage === "generation_submitted") {
        editorial.submitResult = { state: "running", postId: "post-running" };
        editorial.observeResult = {
          state: "settled",
          postId: "post-running",
          artifactHash: "sha256:artifact-1",
          assessment: "verified",
          outputs: [{ locale: "en", title: "Fixture article", body: "Fixture body.", hash: "sha256:artifact-1" }],
        };
      }
      let crashed = false;
      const crashing = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial, async (stage) => {
        if (!crashed && stage === crashStage) {
          crashed = true;
          throw new Error(`crash at ${crashStage}`);
        }
      });
      await expect(runContentJob(database, message(run), crashing, FIXED_NOW)).rejects.toThrow(`crash at ${crashStage}`);
      const resumed = await drive(database, run.id, mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial));
      expect(resumed.state).toBe("succeeded");
      expect(editorial.generations.size).toBe(1);
      const keys = new Set(editorial.submitCalls.map((call) => call.generationKey));
      expect(keys.size).toBe(1);
      const stored = (await readContentJobRun(database, run.id))!;
      expect(stored.generationKey).toBe([...keys][0]);
    });
  }

  it("keeps one generation key when the submit response was lost", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    const editorial = new FakeEditorial();
    editorial.failAfterSubmitOnce = true;
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);
    await expect(runContentJob(database, message(run), deps, FIXED_NOW)).rejects.toThrow("response was lost");
    const resumed = await drive(database, run.id, deps);
    expect(resumed.state).toBe("succeeded");
    expect(editorial.generations.size).toBe(1);
    expect(editorial.submitCalls.map((call) => call.generationKey)).toEqual([run.generationKey, run.generationKey]);
  });

  it("does not start a second generation when the destination call crashed first", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    let fail = true;
    const broken = {
      ...mappedDeps(database),
      destinationFor: async () => {
        if (fail) {
          fail = false;
          throw new Error("destination lookup crashed");
        }
        return new CmsDestination();
      },
    };
    await expect(runContentJob(database, message(run), broken, FIXED_NOW)).rejects.toThrow("destination lookup crashed");
    expect(await countContentJobRuns(database, job.id)).toBe(1);
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.stage).toBe("claimed");
    expect(stored.generationKey).toBe(run.generationKey);
  });
});

describe("holds before generation", () => {
  it("does not treat a draft business record as owner-confirmed", async () => {
    const { database, sqlite } = setup();
    sqlite.prepare("UPDATE business_profiles SET status = 'draft' WHERE customer_id = 'tenant-a'").run();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(database, run.id, mappedDeps(database, new CmsDestination(), provider, editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("owner_facts_unconfirmed");
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("holds a missing mapping before any provider or generation call", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    sqlite.prepare("DELETE FROM bindings WHERE customer_id = 'tenant-a' AND value = 'fixture-site'").run();
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(database, run.id, mappedDeps(database, new CmsDestination(), provider, editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_setup_required");
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("holds an unsupported destination and an unsupported schema before spend", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const unsupported = new UnsupportedDestination();
    const result = await drive(database, run.id, mappedDeps(database, unsupported, provider, editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_setup_required");
    expect(unsupported.writeCalls).toBe(0);
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);

    const second = await makeJob(database);
    const run2 = await claim(database, second.id, "request-2");
    const schema = new CmsDestination();
    schema.schemaUnsupported = true;
    const result2 = await drive(database, run2.id, mappedDeps(database, schema, provider, editorial));
    expect(result2.run!.reasonCode).toBe("destination_schema_unsupported");
    expect(provider.composeCalls).toBe(0);
  });

  it("holds only a draft-authority job when the destination has no unpublished surface", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "draft" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    cms.draftCapability = false;
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(database, run.id, mappedDeps(database, cms, provider, editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_draft_unsupported");
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(cms.writeCalls).toBe(0);
  });

  it("lets a publish-authority job proceed when the destination cannot hold a draft", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    cms.draftCapability = false;
    const editorial = new FakeEditorial("verified");
    const result = await drive(database, run.id, mappedDeps(database, cms, new FakeProvider(), editorial));
    // Publish is universal: the job is written and waits for the platform's own approval.
    expect(result.run!.reasonCode).toBe("approval_required");
    expect(editorial.submitCalls).toHaveLength(1);
    expect(cms.writeCalls).toBe(0);
  });

  it("holds a resolve that is not ready before any provider or Editorial call", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    cms.setupRequired = true;
    const provider = new FakeProvider();
    const editorial = new FakeEditorial();
    const result = await drive(database, run.id, mappedDeps(database, cms, provider, editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_setup_required");
    expect(result.run!.stage).toBe("claimed");
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("records a provider failure as a coded failure, not as an empty evidence set", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id);
    const editorial = new FakeEditorial();
    const failed = new FakeProvider({ state: "failed", code: "provider_5xx", detail: "Upstream 503" });
    const result = await drive(database, run.id, mappedDeps(database, new CmsDestination(), failed, editorial));
    expect(result.state).toBe("failed");
    expect(result.run!.reasonCode).toBe("provider_5xx");
    expect(editorial.submitCalls).toHaveLength(0);

    const second = await makeJob(database);
    const run2 = await claim(database, second.id, "request-2");
    const empty = new FakeProvider({ state: "ok", manifest: { id: "m", hash: "h", itemCount: 0, gaps: [{ field: "passages_unavailable", why: "nothing was crawled" }], expiresAt: null } });
    const result2 = await drive(database, run2.id, mappedDeps(database, new CmsDestination(), empty, editorial));
    expect(result2.state).toBe("held");
    expect(result2.run!.reasonCode).toBe("evidence_empty");
    expect(editorial.submitCalls).toHaveLength(0);
  });

  it("never delivers a held or unassessed artifact", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("unassessed");
    const result = await drive(database, run.id, mappedDeps(database, cms, new FakeProvider(), editorial));
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("artifact_unassessed");
    expect(cms.writeCalls).toBe(0);

    const second = await makeJob(database, { delivery: "publish" });
    const run2 = await claim(database, second.id, "request-2");
    const held = new FakeEditorial("held");
    const result2 = await drive(database, run2.id, mappedDeps(database, cms, new FakeProvider(), held));
    expect(result2.state).toBe("held");
    expect(cms.writeCalls).toBe(0);
  });
});

describe("delivery", () => {
  it("delivers a draft-authority job to a destination's unpublished surface and records the entry id", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "draft" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("verified");
    const result = await drive(database, run.id, mappedDeps(database, cms, new FakeProvider(), editorial));

    expect(result.state).toBe("succeeded");
    expect(cms.writeCalls).toBe(1);
    expect(cms.writes[0]!.action).toBe("draft");
    expect(cms.entries.size).toBe(1);
    const [entry] = [...cms.entries.values()];
    expect(entry!.live).toBe(false);
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.externalEntryId).toBe(entry!.id);
    expect(stored.deliveryReceipt).toBeTruthy();
    expect(stored.approvalHash).toBeNull();
  });

  it("holds a publish-authority job before spend when the destination cannot publish", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    cms.publishCapability = false;
    const provider = new FakeProvider();
    const editorial = new FakeEditorial("verified");
    const result = await drive(database, run.id, mappedDeps(database, cms, provider, editorial));

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_publish_unsupported");
    expect(provider.composeCalls).toBe(0);
    expect(editorial.submitCalls).toHaveLength(0);
    expect(cms.writeCalls).toBe(0);
  });

  it("delivers an approved artifact once and never regenerates on a retry", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("verified");
    const deps = mappedDeps(database, cms, new FakeProvider(), editorial);
    const waiting = await drive(database, run.id, deps);
    expect(waiting.state).toBe("held");
    expect(waiting.run!.reasonCode).toBe("approval_required");
    expect(cms.writeCalls).toBe(0);

    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    expect("error" in approved).toBe(false);
    if ("error" in approved) return;
    const delivered = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(delivered.state).toBe("succeeded");
    expect(cms.writeCalls).toBe(1);
    expect(cms.entries.size).toBe(1);
    expect(editorial.generations.size).toBe(1);

    const duplicate = await runContentJob(database, message(delivered.run!), deps, FIXED_NOW);
    expect(duplicate.state).toBe("succeeded");
    expect(cms.writeCalls).toBe(1);
    expect(cms.entries.size).toBe(1);
    expect(editorial.submitCalls).toHaveLength(1);
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.deliveryReceipt).toBeTruthy();
  });

  it("refuses approval when the assessment is downgraded between the read and the update", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("verified");
    const deps = mappedDeps(database, cms, new FakeProvider(), editorial);
    const waiting = await drive(database, run.id, deps);
    expect(waiting.state).toBe("held");
    expect(waiting.run!.reasonCode).toBe("approval_required");
    expect(waiting.run!.assessment).toBe("verified");

    let downgraded = false;
    const raceStatement = (inner: D1PreparedStatement): D1PreparedStatement => ({
      bind: (...values) => raceStatement(inner.bind(...values)),
      first: <T = Record<string, unknown>>() => inner.first<T>(),
      all: <T = Record<string, unknown>>() => inner.all<T>(),
      run: async () => {
        if (!downgraded) {
          downgraded = true;
          // Simulate another writer reclassifying the artifact after approval's read.
          sqlite.prepare("UPDATE content_job_runs SET assessment = 'unassessed' WHERE id = ?").run(run.id);
        }
        return inner.run();
      },
    });
    const racing = new Proxy(database, {
      get(target, property, receiver) {
        if (property === "prepare") {
          return (query: string) => {
            const statement = target.prepare(query);
            return query.includes("SET approval_hash") ? raceStatement(statement) : statement;
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as D1Database;

    const approved = await approveContentJobArtifact(racing, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    expect(downgraded).toBe(true);
    expect(approved).toEqual({ error: "artifact_unassessed" });
    const stored = (await readContentJobRun(database, run.id))!;
    expect(stored.assessment).toBe("unassessed");
    expect(stored.approvalHash).toBeNull();
    expect(stored.outcome).toBe("held");
    expect(cms.writeCalls).toBe(0);
  });

  it("reconciles a written entry after a read-back failure without a second write", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish" });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("verified");
    const deps = mappedDeps(database, cms, new FakeProvider(), editorial);
    await drive(database, run.id, deps);
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    cms.readFailures = 1;
    const written = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(written.state).toBe("delivery_unknown");
    expect(written.run!.externalEntryId).toBeTruthy();
    const writesAfterUnknown = cms.writeCalls;
    const retried = await retryContentJobDelivery(database, "tenant-a", job.id, run.id, FIXED_NOW);
    if ("error" in retried) throw new Error(retried.error);
    const reconciled = await runContentJob(database, message(retried.run), deps, FIXED_NOW);
    expect(reconciled.state).toBe("succeeded");
    expect(cms.writeCalls).toBe(writesAfterUnknown);
    expect(cms.entries.size).toBe(1);
  });

  it("does not overwrite an entry when the base revision conflicts", async () => {
    const { database } = setup();
    const cms = new CmsDestination();
    cms.seedEntry("posts", "entry-existing", "rev-2", { title: "Owner's version", body: "Keep me." });
    const job = await makeJob(database, {
      delivery: "publish",
      target: { collection: "posts", entryId: "entry-existing", baseRevision: "rev-1" },
    });
    const run = await claim(database, job.id);
    const deps = mappedDeps(database, cms);
    await drive(database, run.id, deps);
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_revision_conflict");
    const stored = cms.entries.get("posts:entry-existing")!;
    expect(stored.revision).toBe("rev-2");
    expect(stored.fields.title).toBe("Owner's version");
    expect(stored.fields.body).toBe("Keep me.");
  });
});

describe("schedule dispatch", () => {
  it("claims a once slot once and schedules nothing after it", async () => {
    const { database } = setup();
    const job = await makeJob(database, {
      schedule: { kind: "once", timezone: "UTC", onceAt: "2026-12-08T09:00:00Z" },
    });
    const before = await claimDueOccurrences(database, FIXED_NOW);
    expect(before.claims).toHaveLength(0);
    const at = await claimDueOccurrences(database, Date.parse("2026-12-08T09:00:00Z"));
    expect(at.claims).toHaveLength(1);
    const stored = await readContentJob(database, "tenant-a", job.id);
    expect(stored!.nextDueAt).toBeNull();
  });

  it("records a missed window as one missed slot and jumps to the future", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" } });
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run("2026-12-01T09:00:00Z", job.id);
    const result = await claimDueOccurrences(database, FIXED_NOW);
    expect(result.claims).toHaveLength(0);
    expect(result.missed).toBe(1);
    const runs = (await import("@/lib/content-jobs")).readContentJobRuns;
    const history = await runs(database, job.id, { limit: 10 });
    expect(history).toHaveLength(1);
    expect(history[0]!.outcome).toBe("missed");
    expect(history[0]!.reasonCode).toBe("slot_missed");
    const stored = await readContentJob(database, "tenant-a", job.id);
    expect(stored!.missedSlots).toBe(1);
    expect(stored!.nextDueAt).toBe("2026-12-08T09:00:00Z");
  });

  it("pauses future occurrences and resumes at the next future one", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" } });
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run("2026-12-07T09:00:00Z", job.id);
    const paused = await setContentJobState(database, "tenant-a", job.id, "paused", FIXED_NOW);
    expect(paused!.state).toBe("paused");
    const none = await claimDueOccurrences(database, FIXED_NOW);
    expect(none.claims).toHaveLength(0);
    const resumed = await setContentJobState(database, "tenant-a", job.id, "active", FIXED_NOW);
    expect(resumed!.nextDueAt).toBe("2026-12-08T09:00:00Z");
  });

  it("does not pay weekly for the same open hold", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { delivery: "publish", schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" } });
    const run = await claim(database, job.id);
    const editorial = new FakeEditorial("verified");
    await drive(database, run.id, mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial));
    const held = (await readContentJobRun(database, run.id))!;
    expect(held.outcome).toBe("held");
    expect(held.reasonCode).toBe("approval_required");
    const submissionsAfterHold = editorial.submitCalls.length;
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run("2026-12-14T09:00:00Z", job.id);
    const sweep = await claimDueOccurrences(database, Date.parse("2026-12-14T09:00:00Z"));
    expect(sweep.claims).toHaveLength(0);
    expect(sweep.blocked).toBe(1);
    expect(editorial.submitCalls.length).toBe(submissionsAfterHold);
    const stored = await readContentJob(database, "tenant-a", job.id);
    expect(stored!.nextDueAt).toBe("2026-12-15T09:00:00Z");
  });

  it("rejects a queued message from a stale schedule revision", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database, { schedule: { kind: "recurring", timezone: "UTC", cron: "0 9 * * *" } });
    sqlite.prepare("UPDATE content_jobs SET next_due_at = ? WHERE id = ?").run("2026-12-07T09:00:00Z", job.id);
    const due = await claimDueOccurrences(database, FIXED_NOW);
    const run = due.claims[0]!.run;
    const stale: ContentJobMessage = { ...message(run), definitionRevision: run.definitionRevision - 1 };
    const editorial = new FakeEditorial();
    const result = await runContentJob(database, stale, mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial), FIXED_NOW);
    expect(result.state).toBe("missed");
    expect(result.run!.reasonCode).toBe("stale_schedule_revision");
    expect(editorial.submitCalls).toHaveLength(0);
  });
});

describe("validating a job's inputs", () => {
  function jobCount(sqlite: ReturnType<typeof setup>["sqlite"]): number {
    return (sqlite.prepare("SELECT COUNT(*) AS n FROM content_jobs").get() as { n: number }).n;
  }

  it("refuses an overlong instruction instead of shortening it, and writes no job", async () => {
    const { database, sqlite } = setup();
    await expect(makeJob(database, { instruction: "x".repeat(4_001) }))
      .rejects.toMatchObject({ code: "invalid_instruction" });
    expect(jobCount(sqlite)).toBe(0);
  });

  it("refuses an overlong destination reference, and writes no job", async () => {
    const { database, sqlite } = setup();
    await expect(makeJob(database, { destinationRef: "d".repeat(201) }))
      .rejects.toMatchObject({ code: "invalid_destination" });
    expect(jobCount(sqlite)).toBe(0);
  });

  it("refuses an overlong subject and an overlong entry id, and writes no job", async () => {
    const { database, sqlite } = setup();
    await expect(makeJob(database, { subject: "s".repeat(301) }))
      .rejects.toMatchObject({ code: "invalid_subject" });
    await expect(makeJob(database, { target: { collection: "posts", entryId: "e".repeat(201) } }))
      .rejects.toMatchObject({ code: "invalid_target" });
    expect(jobCount(sqlite)).toBe(0);
  });

  it("keeps a field exactly at its limit, with whitespace normalised and nothing dropped", async () => {
    const { database } = setup();
    const atLimit = "a".repeat(3_999) + "b";
    const job = await makeJob(database, { instruction: atLimit });
    expect(job.instruction).toHaveLength(4_000);
    expect(job.instruction).toBe(atLimit);
    const spaced = await makeJob(database, { instruction: "  Write\n\nabout\ttea.  ", subject: "  Winter   menu " });
    expect(spaced.instruction).toBe("Write about tea.");
    expect(spaced.subject).toBe("Winter menu");
  });
});

describe("the destination mapping", () => {
  it("carries a drafts collection and visibility slot through create, read, the frozen definition and the adapter", async () => {
    const { database } = setup();
    const target = { collection: "posts", draftsCollection: "posts__drafts", visibilitySlot: "published" };
    const job = await makeJob(database, { contentKind: "collection_entry", delivery: "publish", target });

    expect(job.target).toEqual({ collection: "posts", entryId: null, baseRevision: null, draftsCollection: "posts__drafts", visibilitySlot: "published" });
    const reread = await readContentJob(database, "tenant-a", job.id);
    expect(reread!.target).toEqual(job.target);

    const run = await claim(database, job.id);
    const frozen = JSON.parse(run.definitionJson) as { target: unknown };
    expect(frozen.target).toEqual(job.target);

    const cms = new CmsDestination();
    const deps = mappedDeps(database, cms, new FakeProvider(), new FakeEditorial("verified"));
    await drive(database, run.id, deps);
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);

    expect(result.state).toBe("succeeded");
    expect(cms.writes).toHaveLength(1);
    expect(cms.writes[0]!.target.draftsCollection).toBe("posts__drafts");
    expect(cms.writes[0]!.target.visibilitySlot).toBe("published");
  });

  it("refuses an overlong drafts collection or visibility slot rather than clipping it", async () => {
    const { database, sqlite } = setup();
    await expect(makeJob(database, { target: { collection: "posts", draftsCollection: "d".repeat(121) } }))
      .rejects.toMatchObject({ code: "invalid_target" });
    await expect(makeJob(database, { target: { collection: "posts", visibilitySlot: "v".repeat(121) } }))
      .rejects.toMatchObject({ code: "invalid_target" });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM content_jobs").get() as { n: number }).n).toBe(0);
  });
});

describe("locale delivery", () => {
  it("holds a two-locale job whose second language was never generated, instead of succeeding", async () => {
    const { database } = setup();
    // The fake Editorial answers for the first requested locale only, as a real service can.
    const job = await makeJob(database, { delivery: "publish", locales: ["en", "es"] });
    const run = await claim(database, job.id);
    const cms = new CmsDestination();
    const editorial = new FakeEditorial("verified");
    const deps = mappedDeps(database, cms, new FakeProvider(), editorial);
    const result = await drive(database, run.id, deps);

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("locale_not_delivered");
    expect(result.run!.reasonDetail).toContain("es");
    expect(cms.writeCalls).toBe(0);
    // Approving it does not turn one language into two: the run holds again, and still nothing
    // is written.
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const retried = await runContentJob(database, message(approved.run), deps, FIXED_NOW);
    expect(retried.state).toBe("held");
    expect(retried.run!.reasonCode).toBe("locale_not_delivered");
    expect(cms.writeCalls).toBe(0);
  });

  it("does not call a two-locale draft 'made' when one language is missing", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "draft", locales: ["en", "es"] });
    const run = await claim(database, job.id);
    const result = await drive(database, run.id, mappedDeps(database, new CmsDestination(), new FakeProvider(), new FakeEditorial("verified")));

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("locale_not_delivered");
    expect(result.run!.reasonDetail).toContain("es");
  });

  it("holds rather than delivering one language when the destination has no slots for the other", async () => {
    const { database } = setup();
    const job = await makeJob(database, { delivery: "publish", locales: ["en", "es"] });
    const run = await claim(database, job.id);
    const editorial = new FakeEditorial("verified");
    editorial.submitResult = {
      state: "settled",
      postId: "post-two-locales",
      artifactHash: "sha256:artifact-two",
      assessment: "verified",
      outputs: [
        { locale: "en", title: "Winter menu", body: "Soup is on the menu.", hash: "sha256:artifact-two" },
        { locale: "es", title: "Menú de invierno", body: "La sopa está en el menú.", hash: "sha256:artifact-two-es" },
      ],
    };
    const cms = new CmsDestination();
    cms.unmappedLocales = ["es"];
    const deps = mappedDeps(database, cms, new FakeProvider(), editorial);
    await drive(database, run.id, deps);
    const approved = await approveContentJobArtifact(database, "tenant-a", job.id, run.id, "fixture-owner", FIXED_NOW, deps);
    if ("error" in approved) throw new Error(approved.error);
    const result = await runContentJob(database, message(approved.run), deps, FIXED_NOW);

    expect(result.state).toBe("held");
    expect(result.run!.reasonCode).toBe("destination_locale_unmapped");
    expect(result.run!.reasonDetail).toContain("es");
    expect(cms.entries.size).toBe(0);
  });
});

describe("listing", () => {
  it("counts the whole filtered set, not one page", async () => {
    const { database } = setup();
    for (let index = 0; index < 3; index += 1) {
      await makeJob(database, {
        contentKind: index === 0 ? "social" : "article",
        instruction: `Fixture job ${index}`,
        destinationRef: "fixture-site",
      });
    }
    const page = await listContentJobs(database, { customerId: "tenant-a", limit: 1, offset: 0 });
    expect(page).toHaveLength(1);
    const { countContentJobs } = await import("@/lib/content-jobs");
    const counts = await countContentJobs(database, { customerId: "tenant-a", contentKind: "article" });
    expect(counts.total).toBe(2);
    expect(counts.byState.active).toBe(2);
  });

  it("validates kinds, locales, schedules and targets", async () => {
    const { database } = setup();
    await expect(makeJob(database, { contentKind: "video" as never })).rejects.toBeInstanceOf(ContentJobError);
    await expect(makeJob(database, { locales: ["not a locale!"] })).rejects.toMatchObject({ code: "invalid_locale" });
    await expect(makeJob(database, { schedule: { kind: "recurring", timezone: "Mars/Olympus", cron: "0 9 * * *" } }))
      .rejects.toMatchObject({ code: "invalid_timezone" });
    await expect(makeJob(database, { contentKind: "collection_entry" })).rejects.toMatchObject({ code: "invalid_target" });
    expect(CONTENT_KINDS).toContain("newsletter");
  });
});

describe("a generation that outlasted its execution", () => {
  it("is resumed to observe the post Editorial already has, never to ask again", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-slow", now: FIXED_NOW });
    // What a timeout leaves behind: failed, with the post id, and the lease released.
    sqlite
      .prepare(
        "UPDATE content_job_runs SET outcome = 'failed', reason_code = 'generation_incomplete', editorial_post_id = 'post_1', lease_expires_at = ? WHERE id = ?",
      )
      .run(new Date(FIXED_NOW).toISOString(), claimed!.run.id);

    const resumed = await resumeGenerationObservation(database, claimed!.run.id, FIXED_NOW + 60_000);
    expect(resumed?.run.outcome).toBe("running");
    expect(resumed?.run.stage).toBe("generation_submitted");
    expect(resumed?.run.editorialPostId).toBe("post_1");
    expect(resumed?.run.reasonCode).toBeNull();
    expect(resumed?.leaseOwner).toMatch(/[0-9a-f-]{8,}/);
  });

  it("refuses a failure that has no post waiting", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-none", now: FIXED_NOW });
    sqlite
      .prepare("UPDATE content_job_runs SET outcome = 'failed', reason_code = 'generation_incomplete', lease_expires_at = ? WHERE id = ?")
      .run(new Date(FIXED_NOW).toISOString(), claimed!.run.id);

    expect(await resumeGenerationObservation(database, claimed!.run.id, FIXED_NOW + 60_000)).toBeNull();
  });

  it("does not steal an execution another owner is still running", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "request-live", now: FIXED_NOW });

    expect(await resumeGenerationObservation(database, claimed!.run.id, FIXED_NOW + 60_000)).toBeNull();
  });
});

describe("waiting on Editorial", () => {
  it("does not consume the writer window while queued, and never resubmits", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id, "request-queued-writer");
    const editorial = new FakeEditorial();
    editorial.submitResult = { state: "running", postId: "post-queued", code: "editorial_queued" };
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);
    let result = await runContentJob(database, message(run), deps, FIXED_NOW);
    for (let poll = 1; poll <= 30; poll += 1) {
      const current = (await readContentJobRun(database, run.id))!;
      result = await runContentJob(database, message(current), deps, FIXED_NOW + poll * 20_000);
      expect(result.state).toBe("running");
      expect(result.run!.attempt).toBe(1);
    }
    editorial.observeResult = { state: "running", postId: "post-queued" };
    const current = (await readContentJobRun(database, run.id))!;
    result = await runContentJob(database, message(current), deps, FIXED_NOW + 31 * 20_000);
    expect(result.state).toBe("running");
    expect(result.run!.attempt).toBe(2);
    expect(editorial.submitCalls).toHaveLength(1);
  });

  it("bounds failed queue reads without losing the post id", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id, "request-stuck-queue");
    const editorial = new FakeEditorial();
    editorial.submitResult = { state: "running", postId: "post-queued", code: "editorial_queued" };
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);
    let result = await runContentJob(database, message(run), deps, FIXED_NOW);
    editorial.observeResult = { state: "running", postId: "post-queued", code: "editorial_unavailable" };
    for (let poll = 1; poll <= generationPollBudget(frozenDefinition(job)) && result.state === "running"; poll += 1) {
      const current = (await readContentJobRun(database, run.id))!;
      result = await runContentJob(database, message(current), deps, FIXED_NOW + poll * 20_000);
    }
    expect(result.state).toBe("failed");
    expect(result.run!.editorialPostId).toBe("post-queued");
    expect(result.run!.reasonCode).toBe("generation_incomplete");
    expect(editorial.submitCalls).toHaveLength(1);
  });

  it("keeps observing a writer for spaced polls instead of failing within seconds", async () => {
    const { database } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id, "request-slow-writer");
    const editorial = new FakeEditorial();
    editorial.submitResult = { state: "running", postId: "post-slow" };
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);

    let polls = 0;
    let result = await runContentJob(database, message(run), deps, FIXED_NOW);
    while (result.state === "running") {
      polls += 1;
      const current = (await readContentJobRun(database, run.id))!;
      // Every poll carries the lease forward: waiting on a writer is not a dead execution.
      expect(Date.parse(current.leaseExpiresAt!)).toBeGreaterThan(FIXED_NOW + polls * 20_000);
      result = await runContentJob(database, message(current), deps, FIXED_NOW + polls * 20_000);
    }

    // Four 30-minute writer calls for one locale plus a ten-minute margin: 7800 s / 20 s = 390 polls.
    expect(polls).toBe(generationPollBudget(frozenDefinition(job)) - 1);
    expect(polls).toBe(389);
    expect(result.state).toBe("failed");
    expect(result.run!.reasonCode).toBe("generation_incomplete");
    expect(result.run!.editorialPostId).toBe("post-slow");
    // One submission only: the whole wait observed the post Editorial already had.
    expect(editorial.submitCalls).toHaveLength(1);
  });
});

describe("generation observation budget", () => {
  it("allows four 30-minute writer calls plus a ten-minute margin for one locale", async () => {
    const { database } = setup();
    const job = await makeJob(database, { locales: ["en"] });
    const definition = frozenDefinition(job);
    // (4 * 1800 + 600) / 20 = 390 polls.
    expect(generationPollBudget(definition)).toBe(390);
    expect(generationPollBudget({ ...definition, policy: {} })).toBe(390);
    // A stored deadline is not a cap on the structural writer window.
    expect(generationPollBudget({ ...definition, policy: { deadline_seconds: 900 } })).toBe(390);
  });

  it("gives a bilingual brief room for both locales", async () => {
    const { database } = setup();
    const job = await makeJob(database, { locales: ["en", "es"] });
    // (4 * 1800 * 2 + 600) / 20 = 750 polls.
    expect(generationPollBudget(frozenDefinition(job))).toBe(750);
  });

  it("reads locale count from a stored brief and caps the window at six hours", async () => {
    const { database } = setup();
    const single = await makeJob(database, { locales: ["en"] });
    const base = frozenDefinition(single);
    expect(generationPollBudget({ ...base, locales: [], brief: { locales: ["en", "es"] } })).toBe(750);
    // 4 * 1800 * 4 + 600 = 29400 seconds, capped at 21600 seconds = 1080 polls.
    expect(generationPollBudget({ ...base, locales: ["en", "es", "fr", "de"] })).toBe(1080);
    expect(generationPollBudget({ ...base, locales: ["en", "es", "fr", "de"], policy: { deadline_seconds: 3600 } })).toBe(1080);
    // A short stored deadline cannot shorten the structural window either.
    expect(generationPollBudget({ ...base, policy: { deadline_seconds: 600 } })).toBe(390);
  });

  it("fails with generation_incomplete after the bilingual budget, never resubmitting", async () => {
    const { database } = setup();
    const job = await makeJob(database, { locales: ["en", "es"] });
    const run = await claim(database, job.id, "request-slow-bilingual");
    const editorial = new FakeEditorial();
    editorial.submitResult = { state: "running", postId: "post-bilingual" };
    const deps = mappedDeps(database, new CmsDestination(), new FakeProvider(), editorial);

    let polls = 0;
    let result = await runContentJob(database, message(run), deps, FIXED_NOW);
    while (result.state === "running") {
      polls += 1;
      const current = (await readContentJobRun(database, run.id))!;
      result = await runContentJob(database, message(current), deps, FIXED_NOW + polls * 20_000);
    }

    expect(polls).toBe(generationPollBudget(frozenDefinition(job)) - 1);
    expect(polls).toBe(749);
    expect(result.state).toBe("failed");
    expect(result.run!.reasonCode).toBe("generation_incomplete");
    expect(result.run!.editorialPostId).toBe("post-bilingual");
    expect(editorial.submitCalls).toHaveLength(1);
  });
});

describe("recovering an execution whose lease expired", () => {
  it("picks up a wait on an existing post instead of calling it exhausted", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id, "request-polls");
    // Many polls are a wait, not a crash loop: even past the six-hour budget and MAX_ATTEMPTS,
    // the post exists and reading it costs nothing.
    sqlite
      .prepare(
        "UPDATE content_job_runs SET stage = 'generation_submitted', editorial_post_id = 'post_9', attempt = ?, lease_expires_at = ? WHERE id = ?",
      )
      .run(generationPollBudget(frozenDefinition(job)) + 1, new Date(FIXED_NOW - 1_000).toISOString(), run.id);

    const recovered = await recoverExpiredExecutions(database, FIXED_NOW);
    expect(recovered.map((item) => item.run.id)).toContain(run.id);
    expect(recovered[0]!.leaseOwner).toMatch(/^recover:/);
    expect((await readContentJobRun(database, run.id))!.reasonCode).toBeNull();
  });

  it("still ends an execution that keeps stopping before it finishes", async () => {
    const { database, sqlite } = setup();
    const job = await makeJob(database);
    const run = await claim(database, job.id, "request-crashes");
    sqlite
      .prepare("UPDATE content_job_runs SET stage = 'manifest_pinned', attempt = 9, lease_expires_at = ? WHERE id = ?")
      .run(new Date(FIXED_NOW - 1_000).toISOString(), run.id);

    expect(await recoverExpiredExecutions(database, FIXED_NOW)).toEqual([]);
    const after = (await readContentJobRun(database, run.id))!;
    expect(after.outcome).toBe("failed");
    expect(after.reasonCode).toBe("attempts_exhausted");
  });
});
