import { beforeEach, describe, expect, it, vi } from "vitest";

import { marketRatingAction, writeFindingAction } from "@/app/c/[customerId]/site/[siteId]/feed-actions";
import { ContentJobError } from "@/lib/content-jobs";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  db: vi.fn(),
  readSiteForCustomer: vi.fn(),
  readBindings: vi.fn(),
  listResearchFindings: vi.fn(),
  saveRating: vi.fn(),
  forwardRating: vi.fn(),
  readProfile: vi.fn(),
  createContentJob: vi.fn(),
  claimManualOccurrence: vi.fn(),
  dispatchContentJob: vi.fn(),
  contentJobQueue: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string): never => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("@/lib/crawlseo-refs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crawlseo-refs")>();
  const { stepsFromBindings } = await import("./fixtures/crawlseo-refs-mock");
  return {
    ...actual,
    readCrawlseoRefs: async (database: unknown, customerId: string) =>
      actual.crawlseoRefsFrom(customerId, stepsFromBindings(await mocks.readBindings(database as never, customerId))),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth", () => ({ requireAccess: mocks.requireAccess }));
vi.mock("@/lib/db", () => ({ db: mocks.db }));
vi.mock("@/lib/sites", () => ({ readSiteForCustomer: mocks.readSiteForCustomer }));
vi.mock("@/lib/views", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/views")>()),
  readBindings: mocks.readBindings,
}));
vi.mock("@/lib/ratings", () => ({ isRating: (v: string) => v === "relevant" || v === "ignored", saveRating: mocks.saveRating }));
vi.mock("@/lib/research", () => ({
  forwardRating: mocks.forwardRating,
  listResearchFindings: mocks.listResearchFindings,
}));
vi.mock("@/lib/research-instruction", () => ({ findingInstructionFor: () => "brief", topicInstructionFor: () => "topic" }));
vi.mock("@/lib/profile", () => ({ readProfile: mocks.readProfile }));
vi.mock("@/lib/content-jobs", () => ({
  claimManualOccurrence: mocks.claimManualOccurrence,
  contentJobQueue: mocks.contentJobQueue,
  ContentJobError: class ContentJobError extends Error {
    code = "refused";
  },
  createContentJob: mocks.createContentJob,
  dispatchContentJob: mocks.dispatchContentJob,
}));

const finding = { id: "f1", theme: "Theme", summary: "Summary", sources: [] };
let statements: { sql: string; binds: unknown[] }[] = [];
let database: { prepare: (sql: string) => unknown };

beforeEach(() => {
  vi.clearAllMocks();
  statements = [];
  database = {
    prepare: (sql: string) => {
      const entry = { sql, binds: [] as unknown[] };
      statements.push(entry);
      const statement = {
        bind: (...binds: unknown[]) => {
          entry.binds = binds;
          return statement;
        },
        run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
      };
      return statement;
    },
  };
  mocks.db.mockResolvedValue(database);
  mocks.readSiteForCustomer.mockResolvedValue({ id: "site-1", customer_id: "acct" });
  mocks.readBindings.mockResolvedValue([{ system: "crawlseo_site", value: "research-site" }]);
  mocks.listResearchFindings.mockResolvedValue({ total: 1, items: [finding], nextCursor: null, notConfigured: false, failed: false });
  mocks.forwardRating.mockResolvedValue(true);
  mocks.readProfile.mockResolvedValue({ language: "en", audience: null });
  mocks.contentJobQueue.mockResolvedValue({});
});

describe("market rating action", () => {
  it("saves relevant and ignored ratings after checking the exact item", async () => {
    await marketRatingAction("acct", "site-1", "f1", new FormData());
    const relevant = new FormData();
    relevant.set("rating", "relevant");
    await marketRatingAction("acct", "site-1", "f1", relevant);
    expect(mocks.listResearchFindings).toHaveBeenCalledWith("platform:acct", { market: true, id: "f1" });
    expect(mocks.saveRating).toHaveBeenCalledWith(database, "site-1", "f1", "relevant", null);
    expect(mocks.forwardRating).toHaveBeenCalledWith("platform:acct", "f1", "relevant", null);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/c/acct/updates");
  });

  it("clears a rating without saving a new one", async () => {
    const clear = new FormData();
    clear.set("rating", "clear");
    await marketRatingAction("acct", "site-1", "f1", clear);
    expect(mocks.saveRating).not.toHaveBeenCalled();
    expect(statements[0]?.sql).toContain("DELETE FROM research_ratings");
    expect(statements[0]?.binds).toEqual(["site-1", "f1"]);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/c/acct/updates");
  });

  it("does not write when the item is not in this account's market research or the read fails", async () => {
    mocks.listResearchFindings.mockResolvedValueOnce({ total: 0, items: [], nextCursor: null, notConfigured: false, failed: false });
    const save = new FormData();
    save.set("rating", "relevant");
    await marketRatingAction("acct", "site-1", "foreign", save);
    expect(mocks.saveRating).not.toHaveBeenCalled();

    mocks.listResearchFindings.mockResolvedValueOnce({ total: 1, items: [finding], nextCursor: null, notConfigured: false, failed: true });
    await marketRatingAction("acct", "site-1", "f1", save);
    expect(mocks.saveRating).not.toHaveBeenCalled();
  });

  it("does not read or change market ratings for an unowned site", async () => {
    mocks.readSiteForCustomer.mockResolvedValueOnce(null);
    const save = new FormData();
    save.set("rating", "relevant");
    await marketRatingAction("acct", "foreign", "f1", save);
    expect(mocks.readSiteForCustomer).toHaveBeenCalledWith(database, "acct", "foreign");
    expect(mocks.listResearchFindings).not.toHaveBeenCalled();
    expect(mocks.saveRating).not.toHaveBeenCalled();
  });
});

describe("writing from a market finding", () => {
  it("re-reads the exact market item by id and redirects to updates when it cannot be found", async () => {
    mocks.listResearchFindings.mockResolvedValueOnce({ total: 0, items: [], nextCursor: null, notConfigured: false, failed: false });
    await expect(writeFindingAction("acct", "site-1", "news-99"))
      .rejects.toThrow("NEXT_REDIRECT:/c/acct/updates?write=unavailable&siteId=site-1");
    expect(mocks.listResearchFindings).toHaveBeenCalledWith("platform:acct", { market: true, id: "news-99" });
    expect(mocks.createContentJob).not.toHaveBeenCalled();
  });

  it("keeps the return site on a new draft without assigning a publication destination", async () => {
    mocks.createContentJob.mockResolvedValueOnce({ id: "job-1" });
    await expect(writeFindingAction("acct", "site-1", "f1"))
      .rejects.toThrow("NEXT_REDIRECT:/c/acct/jobs/job-1?marketingSite=site-1");
    expect(mocks.createContentJob).toHaveBeenCalledWith(database, expect.objectContaining({
      delivery: "draft", destinationRef: "", target: null,
    }));
  });

  it("keeps the exact site on the Updates redirect when the writer declines a draft", async () => {
    mocks.readSiteForCustomer.mockResolvedValueOnce({ id: "site/a&b", customer_id: "acct" });
    mocks.createContentJob.mockRejectedValueOnce(new ContentJobError("refused"));
    await expect(writeFindingAction("acct", "site/a&b", "f1"))
      .rejects.toThrow("NEXT_REDIRECT:/c/acct/updates?write=unavailable&siteId=site%2Fa%26b");
  });
});
