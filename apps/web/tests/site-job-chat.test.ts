import { describe, expect, it, vi } from "vitest";

/**
 * A chat-turn job answers its own message and nothing else.
 *
 * The job kinds share one queue and one `runSiteJob`. A chat turn must not touch the first-build
 * path (which claims the brief), must run on a site whose brief was never stored — a site built
 * before briefs existed still has a conversation — and must not run on a site that is not ready.
 */

const state = vi.hoisted(() => ({
  database: null as unknown,
  chat: vi.fn(async () => undefined),
  build: vi.fn(async () => undefined),
  claim: vi.fn(async () => true),
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/webmaster", () => ({ runChatTurn: state.chat, firstBuildTurn: state.build, collectChatTurn: vi.fn(async () => "waiting") }));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  claimBrief: state.claim,
}));

const { runSiteJob } = await import("@/lib/site-jobs");
const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function site(status: "ready" | "creating" = "ready") {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', ?)")
    .run(status);
  state.database = database;
  return database;
}

describe("a chat-turn job", () => {
  it("answers the stored message on a ready site with no brief, without touching the build path", async () => {
    const database = site();
    await runSiteJob({ kind: "chat-turn", siteId: "site-a", author: "owner", messageId: "message-1" });
    expect(state.chat).toHaveBeenCalledWith(database, expect.objectContaining({ id: "site-a" }), "message-1", "owner");
    expect(state.claim).not.toHaveBeenCalled();
    expect(state.build).not.toHaveBeenCalled();
  });

  it("does nothing on a site that is not ready", async () => {
    state.chat.mockClear();
    site("creating");
    await runSiteJob({ kind: "chat-turn", siteId: "site-a", author: "owner", messageId: "message-1" });
    expect(state.chat).not.toHaveBeenCalled();
  });
});
