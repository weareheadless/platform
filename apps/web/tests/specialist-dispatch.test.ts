import { beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueSiteJob, isSiteJobMessage, runSiteJob, type SiteJob } from "@/lib/site-jobs";

const { answerSpecialist, db, getCloudflareContext, readSiteById, send } = vi.hoisted(() => ({
  answerSpecialist: vi.fn(),
  db: vi.fn(),
  getCloudflareContext: vi.fn(),
  readSiteById: vi.fn(),
  send: vi.fn<(body: SiteJob) => Promise<void>>(),
}));

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext }));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/specialist-reply", () => ({ answerSpecialist }));
vi.mock("@/lib/agent", () => ({ carriedConversation: vi.fn() }));
vi.mock("@/lib/owner-media", () => ({ uploadOwnerPhotos: vi.fn() }));
vi.mock("@/lib/profile", () => ({ readIntake: vi.fn(), readProfileForSite: vi.fn() }));
vi.mock("@/lib/code-proposals", () => ({ readProposal: vi.fn() }));
vi.mock("@/lib/publish-operations", () => ({ runPublishOperation: vi.fn() }));
vi.mock("@/lib/tenant-provisioning", () => ({ processDueTenantProvisioning: vi.fn() }));
vi.mock("@/lib/site-release", () => ({ readRelease: vi.fn(), refreshRelease: vi.fn() }));
vi.mock("@/lib/media-analysis", () => ({ runMediaAnalysisJob: vi.fn() }));
vi.mock("@/lib/sites", () => ({ readSiteById, claimFirstBuild: vi.fn(), runSiteCreation: vi.fn() }));
vi.mock("@/lib/ingest/runner", () => ({ runIngestBatchJob: vi.fn(), runIngestMediaJob: vi.fn() }));
vi.mock("@/lib/webmaster", () => ({
  collectChatTurn: vi.fn(), firstBuildTurn: vi.fn(), resumeProposalReviewRecord: vi.fn(),
  runChatTurn: vi.fn(), setProgress: vi.fn(),
}));

const job = { kind: "specialist-turn", siteId: "site-a", turnId: "turn-a", attempt: "attempt-a" } as const;
const database = { prepare: vi.fn(), batch: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  answerSpecialist.mockResolvedValue(undefined);
  db.mockResolvedValue(database);
  getCloudflareContext.mockResolvedValue({ env: {} });
  send.mockResolvedValue(undefined);
});

describe("specialist-turn site jobs", () => {
  it("sends only the identifiers and dispatches the validated queue body once", async () => {
    getCloudflareContext.mockResolvedValue({ env: { SITE_JOBS: { send } } });
    await expect(enqueueSiteJob(job, { inline: false })).resolves.toBe("queued");
    expect(send).toHaveBeenCalledExactlyOnceWith(job);
    expect(answerSpecialist).not.toHaveBeenCalled();
    expect(db).not.toHaveBeenCalled();

    const body: unknown = send.mock.calls[0]?.[0];
    // Same validation gate as the Worker's queue handler.
    expect(isSiteJobMessage(body)).toBe(true);
    if (isSiteJobMessage(body)) await runSiteJob(body);

    expect(answerSpecialist).toHaveBeenCalledExactlyOnceWith(database, job);
    expect(readSiteById).not.toHaveBeenCalled();
  });

  describe.each(["siteId", "turnId", "attempt"] as const)("%s", (field) => {
    it("rejects a body missing the identifier", () => {
      const body: Record<string, unknown> = { ...job };
      delete body[field];
      expect(isSiteJobMessage(body)).toBe(false);
    });

    it.each(["", 123, null])("rejects invalid identifier %j", (value) => {
      expect(isSiteJobMessage({ ...job, [field]: value })).toBe(false);
    });
  });

  it("does not execute inline without the binding when inline is false", async () => {
    await expect(enqueueSiteJob(job, { inline: false })).resolves.toBe("done");
    expect(send).not.toHaveBeenCalled();
    expect(db).not.toHaveBeenCalled();
    expect(answerSpecialist).not.toHaveBeenCalled();
  });
});
