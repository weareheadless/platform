import { beforeEach, expect, it, vi } from "vitest";
import { olderResearch } from "@/app/c/[customerId]/updates/actions";
import { requireAccess } from "@/lib/auth";
import { readBindings } from "@/lib/views";
import { listResearchFindings } from "@/lib/research";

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
  expect(listResearchFindings).toHaveBeenCalledWith("mapped", { market: true, limit: 60, cursor: "foreign" });
});

it("distinguishes missing integration from empty research", async () => {
  vi.mocked(readBindings).mockResolvedValue([]);
  expect(await olderResearch("account", "cursor")).toMatchObject({ notConfigured: true });
  expect(listResearchFindings).not.toHaveBeenCalled();
});
