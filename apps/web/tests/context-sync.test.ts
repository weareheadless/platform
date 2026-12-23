import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  bindings: vi.fn(),
  prepare: vi.fn(),
  knowledge: vi.fn(),
}));

vi.mock("@/lib/crawlseo-refs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/crawlseo-refs")>();
  const { stepsFromBindings } = await import("./fixtures/crawlseo-refs-mock");
  return {
    ...actual,
    readCrawlseoRefs: async (database: unknown, customerId: string) =>
      actual.crawlseoRefsFrom(customerId, stepsFromBindings(await mocks.bindings(database as never, customerId))),
  };
});
vi.mock("@/lib/crawlseo", () => ({ crawlseoPost: mocks.post }));
vi.mock("@/lib/views", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/views")>()),
  readBindings: mocks.bindings,
}));
vi.mock("@/lib/owner-knowledge", () => ({ publishOwnerKnowledge: mocks.knowledge }));

import { syncProfile } from "@/lib/context-sync";
import type { BusinessProfile } from "@/lib/profile";

const profile: BusinessProfile = {
  id: "profile-1",
  customer_id: "customer-1",
  site_id: "site-1",
  status: "ready",
  name: "Fern & Fig",
  language: "en",
  audience: "People in Ghent who live in flats",
  market: "Ghent",
  brand_voice: "Warm and plain",
  services: ["houseplants", "repotting"],
  topics: ["plant care"],
  goals: ["be found for plant shop Ghent"],
  competitors: [],
  facts: ["Open Tuesday to Saturday"],
  brandscript: null,
  brief: "A plant shop in Ghent.",
  photos: [],
  sync_state: null,
  sync_detail: null,
  synced_at: null,
  revision: 1,
  published_json: null,
  knowledge_document_id: null,
  knowledge_revision: null,
  knowledge_state: null,
  knowledge_detail: null,
  knowledge_published_at: null,
  created_at: "2026-01-01",
  updated_at: "2026-01-01",
};

function database() {
  const run = vi.fn().mockResolvedValue({});
  const bind = vi.fn(() => ({ run }));
  mocks.prepare.mockReturnValue({ bind });
  return { prepare: mocks.prepare } as unknown as Parameters<typeof syncProfile>[0];
}

describe("syncing the owner's record to CrawlSEO", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.post.mockResolvedValue({ ok: true });
    mocks.knowledge.mockResolvedValue({ state: "unchanged", revision: null });
  });

  it("pushes the projection and records that it landed", async () => {
    mocks.bindings.mockResolvedValue([{ system: "crawlseo_site", value: "site-abc", note: null }]);
    const result = await syncProfile(database(), "customer-1", profile);

    expect(result.state).toBe("synced");
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/internal/platform/sites/platform%3Acustomer-1/context",
      {
        language: "en",
        audience: "People in Ghent who live in flats",
        market: "Ghent",
        brandVoice: "Warm and plain",
        services: ["houseplants", "repotting"],
        topics: ["plant care"],
        goals: ["be found for plant shop Ghent"],
      },
      25_000,
    );
    expect(mocks.prepare).toHaveBeenCalledWith(expect.stringContaining("sync_state = ?2"));
    expect(String(mocks.prepare.mock.calls[0]?.[0] ?? "")).not.toContain("updated_at");
  });

  it("says the account is not connected instead of pretending it synced", async () => {
    mocks.bindings.mockResolvedValue([]);
    const result = await syncProfile(database(), "customer-1", profile);
    expect(result.state).toBe("not-connected");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("keeps the refusal's own words when the push fails", async () => {
    mocks.bindings.mockResolvedValue([{ system: "crawlseo_site", value: "site-abc", note: null }]);
    mocks.post.mockRejectedValue(new Error("CrawlSEO /context returned 400: Invalid audience"));
    const result = await syncProfile(database(), "customer-1", profile);
    expect(result).toMatchObject({ state: "failed", detail: "CrawlSEO /context returned 400: Invalid audience" });
  });

  it("fails a timed-out context write without retrying it", async () => {
    mocks.bindings.mockResolvedValue([{ system: "crawlseo_site", value: "site-abc", note: null }]);
    mocks.post.mockRejectedValue(new Error("The operation was aborted due to timeout"));
    const result = await syncProfile(database(), "customer-1", profile);
    expect(result).toMatchObject({ state: "failed", detail: "The operation was aborted due to timeout" });
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("never throws, so a failed sync cannot stop a site being built", async () => {
    mocks.bindings.mockRejectedValue(new Error("D1 is down"));
    await expect(syncProfile(database(), "customer-1", profile)).resolves.toBeDefined();
  });
});
