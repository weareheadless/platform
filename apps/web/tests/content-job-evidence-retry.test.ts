import { describe, expect, it } from "vitest";
import { claimManualOccurrence, readContentJobRun, runContentJob, createContentJob, type ContentJobRun, type ContentJobMessage } from "@/lib/content-jobs";
import { destinationAuthorised } from "@/lib/content-destinations";
import { readContentJobMapping } from "@/lib/content-job-mapping";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const transient = (code = "evidence_timeout") => ({ state: "failed" as const, code, detail: "transient test failure" });

async function setup(provider = new FakeProvider()) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  const job = await createContentJob(database, {
    customerId: "tenant-a", contentKind: "article", instruction: "Write an article",
    destinationRef: "fixture-site", locales: ["en"], createdBy: "fixture-owner",
  }, FIXED_NOW);
  const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "retry-test", now: FIXED_NOW });
  if (!claimed) throw new Error("claim failed");
  const destination = new CmsDestination();
  const baseDeps = depsFor({ destination, provider, editorial: new FakeEditorial() });
  const deps = {
    ...baseDeps,
    destinationFor: async (customerId: string, target: Parameters<typeof baseDeps.destinationFor>[1]) =>
      (await destinationAuthorised(database, customerId, target.reference)) ? destination : null,
    mappingFor: (customerId: string, ref: string) => readContentJobMapping(database, customerId, ref),
  };
  const message: ContentJobMessage = {
    kind: "content-job", version: 1, executionId: claimed.run.id,
    definitionRevision: claimed.run.definitionRevision, leaseOwner: claimed.run.leaseOwner!,
  };
  return { database, provider, deps, message, run: claimed.run };
}

describe("content-job evidence transient retries", () => {
  it("uses 60/300/900 second backoffs, preserves failure details, then fails attempt four", async () => {
    const provider = new FakeProvider(transient());
    const { database, deps, message, run } = await setup(provider);
    let now = FIXED_NOW;
    for (const [attempt, delay] of [[2, 60], [3, 300], [4, 900]] as const) {
      const result = await runContentJob(database, message, deps, now);
      expect(result).toMatchObject({ state: "running", delaySeconds: delay, run: {
        stage: "context_read", attempt, reasonCode: "evidence_timeout", reasonDetail: "transient test failure",
      } });
      if (result.state !== "running") throw new Error("expected retrying run");
      expect(Date.parse(result.run.leaseExpiresAt!)).toBeGreaterThanOrEqual(now + delay * 1000 + 10 * 60_000);
      now += delay * 1000;
    }
    const final = await runContentJob(database, message, deps, now);
    expect(final).toMatchObject({ state: "failed", run: { attempt: 4, reasonCode: "evidence_timeout" } });
    expect((await readContentJobRun(database, run.id))?.outcome).toBe("failed");
  });

  it("retries unavailable evidence and resets attempt/reason when manifest is pinned", async () => {
    const provider = new FakeProvider(transient("evidence_unavailable"));
    const { database, deps, message } = await setup(provider);
    const waiting = await runContentJob(database, message, deps, FIXED_NOW);
    expect(waiting).toMatchObject({ state: "running", delaySeconds: 60, run: { reasonCode: "evidence_unavailable", attempt: 2 } });
    provider.result = { state: "ok", manifest: { id: "m1", hash: "h1", itemCount: 1, gaps: [], expiresAt: null } };
    const seen: ContentJobRun[] = [];
    deps.afterStage = (_stage, run) => { if (run.stage === "manifest_pinned") seen.push(run); };
    await runContentJob(database, message, deps, FIXED_NOW + 60_000);
    expect(seen[0]).toMatchObject({ stage: "manifest_pinned", attempt: 1, reasonCode: null, reasonDetail: null });
  });

  it.each(["provider_auth", "provider_bad_request"])("does not retry %s", async (code) => {
    const provider = new FakeProvider(transient(code));
    const { database, deps, message } = await setup(provider);
    expect(await runContentJob(database, message, deps, FIXED_NOW)).toMatchObject({ state: "failed", run: { reasonCode: code } });
  });
});
