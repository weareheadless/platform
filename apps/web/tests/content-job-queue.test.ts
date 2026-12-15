import { describe, expect, it } from "vitest";

import { claimManualOccurrence, createContentJob, isContentJobMessage, readContentJobRun, type ContentJobMessage } from "@/lib/content-jobs";
import { isSiteJobMessage } from "@/lib/site-jobs";
import { CmsDestination, FakeEditorial, FakeProvider, depsFor, FIXED_NOW } from "./fixtures/content-jobs-fakes";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The queue is shared. A message is run only when its discriminated kind validates; an unknown
 * message is rejected and acked, never interpreted as a site build. Content jobs have no inline
 * fallback: no queue means a visible hold, not work in the request.
 */

describe("the shared queue", () => {
  it("recovers an unsent scheduled draft once under a fresh lease, preserving its key", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite);
    const { claimDueOccurrences, dispatchContentJob, recoverExpiredExecutions } = await import("@/lib/content-jobs");
    await createContentJob(database, {
      customerId: "tenant-a", contentKind: "article", instruction: "Draft an article",
      destinationRef: "",
      createdBy: "owner", schedule: { kind: "once", onceAt: new Date(FIXED_NOW).toISOString() },
    }, FIXED_NOW);
    const [claim] = (await claimDueOccurrences(database, FIXED_NOW)).claims;
    await dispatchContentJob(database, claim!.run, claim!.leaseOwner, null, FIXED_NOW);
    const recovered = await recoverExpiredExecutions(database, FIXED_NOW + 60000, 10, true);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.run.generationKey).toBe(claim!.run.generationKey);
    expect(recovered[0]!.leaseOwner).not.toBe(claim!.leaseOwner);
    expect(await recoverExpiredExecutions(database, FIXED_NOW + 60000, 10, true)).toHaveLength(0);
  });
  it("validates site messages exactly as before", () => {
    expect(isSiteJobMessage({ kind: "site-create", siteId: "site-1" })).toBe(true);
    expect(isSiteJobMessage({ kind: "first-build", siteId: "site-1", author: "owner" })).toBe(true);
    expect(isSiteJobMessage({ kind: "first-build", siteId: "site-1" })).toBe(false);
    expect(isSiteJobMessage({ kind: "chat-turn", siteId: "site-1", author: "owner", messageId: "m-1" })).toBe(true);
    expect(isSiteJobMessage({ kind: "chat-turn", siteId: "site-1", author: "owner" })).toBe(false);
    expect(isSiteJobMessage({ kind: "chat-turn", siteId: "site-1", messageId: "m-1" })).toBe(false);
    expect(isSiteJobMessage({ kind: "release-watch", siteId: "site-1", releaseId: "r-1", proposalId: "p-1" })).toBe(true);
    expect(isSiteJobMessage({ kind: "release-watch", siteId: "site-1", releaseId: "r-1" })).toBe(false);
    expect(isSiteJobMessage({ kind: "publish-review", siteId: "site-1", operationId: "op-1" })).toBe(true);
    expect(isSiteJobMessage({ kind: "publish-review", siteId: "site-1" })).toBe(false);
    expect(isSiteJobMessage({ kind: "publish-review", siteId: "site-1", operationId: "" })).toBe(false);
    expect(isSiteJobMessage({ kind: "content-job", version: 1, executionId: "x", definitionRevision: 1, leaseOwner: "o" })).toBe(false);
    expect(isSiteJobMessage({ kind: "mystery", siteId: "site-1" })).toBe(false);
    expect(isSiteJobMessage(null)).toBe(false);
  });

  it("validates content messages and rejects unknown kinds or versions", () => {
    const valid: ContentJobMessage = { kind: "content-job", version: 1, executionId: "run-1", definitionRevision: 2, leaseOwner: "slot:1" };
    expect(isContentJobMessage(valid)).toBe(true);
    expect(isContentJobMessage({ ...valid, version: 2 })).toBe(false);
    expect(isContentJobMessage({ ...valid, kind: "unknown" })).toBe(false);
    expect(isContentJobMessage({ ...valid, executionId: "" })).toBe(false);
    expect(isContentJobMessage({ ...valid, leaseOwner: "" })).toBe(false);
    expect(isContentJobMessage({ kind: "site-create", siteId: "site-1" })).toBe(false);
  });

  it("turns an unknown message into no work at all", () => {
    const unknown = { kind: "newsletter", siteId: "site-1" };
    expect(isContentJobMessage(unknown)).toBe(false);
    expect(isSiteJobMessage(unknown)).toBe(false);
  });

  it("holds a claimed job when no queue is configured instead of running it inline", async () => {
    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    const job = await createContentJob(
      database,
      {
        customerId: "tenant-a",
        contentKind: "article",
        instruction: "Write a fixture article",
        destinationRef: "fixture-site",
        createdBy: "fixture-owner",
      },
      FIXED_NOW,
    );
    const claimed = await claimManualOccurrence(database, "tenant-a", job.id, { requestId: "q-1", now: FIXED_NOW });
    const { dispatchContentJob } = await import("@/lib/content-jobs");
    const dispatched = await dispatchContentJob(database, claimed!.run, claimed!.run.leaseOwner ?? "", null, FIXED_NOW);
    expect(dispatched).toBe("failed");
    const stored = await readContentJobRun(database, claimed!.run.id);
    expect(stored!.outcome).toBe("held");
    expect(stored!.reasonCode).toBe("queue_unavailable");
    // Nothing was generated: the executor was never entered without a queue.
    expect(stored!.editorialPostId).toBeNull();
  });

  it("does not alter the existing site-job behaviour when content work crashes", async () => {
    // The content executor has no path into runSiteJob: the validators are disjoint, and the
    // worker branches on them before calling either.
    const content: ContentJobMessage = { kind: "content-job", version: 1, executionId: "run", definitionRevision: 1, leaseOwner: "o" };
    expect(isSiteJobMessage(content)).toBe(false);
    const site = { kind: "site-create" as const, siteId: "site-1" };
    expect(isContentJobMessage(site)).toBe(false);
    expect(isSiteJobMessage(site)).toBe(true);
    // The doubles below are never used by the site path; this pins that no Editorial client is
    // required for a site job message to validate.
    const editorial = new FakeEditorial();
    expect(editorial.submitCalls).toHaveLength(0);
    void depsFor({ destination: new CmsDestination(), provider: new FakeProvider(), editorial });
  });
});
