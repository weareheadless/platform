import { beforeEach, expect, it, vi } from "vitest";
import { olderResearch } from "@/app/c/[customerId]/updates/actions";
import { requireAccess } from "@/lib/auth";
import { readBindings } from "@/lib/views";
import { listResearchFindings } from "@/lib/research";

vi.mock("@/lib/crawlseo-refs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crawlseo-refs")>();
  const { stepsFromBindings } = await import("./fixtures/crawlseo-refs-mock");
  return {
    ...actual,
    readCrawlseoRefs: async (database: unknown, customerId: string) =>
      actual.crawlseoRefsFrom(customerId, stepsFromBindings(await (await import("@/lib/views")).readBindings(database as never, customerId))),
  };
});
vi.mock("@/lib/auth", () => ({ requireAccess: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: async () => ({}) }));
vi.mock("@/lib/views", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/views")>()),
  readBindings: vi.fn(),
}));
vi.mock("@/lib/research", () => ({ listResearchFindings: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it("checks access before resolving a research site for older results", async () => {
  vi.mocked(requireAccess).mockRejectedValueOnce(new Error("Denied"));
  await expect(olderResearch("other", "cursor")).rejects.toThrow("Denied");
  expect(readBindings).not.toHaveBeenCalled();
  expect(listResearchFindings).not.toHaveBeenCalled();
});

it("uses only the account's mapped research site, even with a foreign cursor", async () => {
  vi.mocked(readBindings).mockResolvedValue([{ system: "crawlseo_site", value: "mapped", note: null }]);
  await olderResearch("account", "foreign");
  expect(requireAccess).toHaveBeenCalledWith("account");
  expect(readBindings).toHaveBeenCalledWith({}, "account");
  expect(listResearchFindings).toHaveBeenCalledWith("platform:account", { market: true, limit: 60, cursor: "foreign" });
});

it("distinguishes missing integration from empty research", async () => {
  vi.mocked(readBindings).mockResolvedValue([]);
  expect(await olderResearch("account", "cursor")).toMatchObject({ notConfigured: true });
  expect(listResearchFindings).not.toHaveBeenCalled();
});
