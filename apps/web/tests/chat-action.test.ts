import { describe, expect, it, vi } from "vitest";

/**
 * The composer's request must not run the turn, and it must be about the website the owner chose.
 *
 * A chat turn is model rounds and may run for minutes; a page's request is cut at about thirty
 * seconds, so the request stores the words and enqueues the job. The site the browser names is a
 * request: only this customer's own ready website is honoured, a business with several websites
 * must choose one, and a refused ask stores and queues nothing.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  queue: { send: vi.fn(async () => undefined) },
  revalidated: [] as string[],
}));

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => state.revalidated.push(path) }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { SITE_JOBS: state.queue }, ctx: { waitUntil: () => undefined } }),
}));

const { askAssistantAction, readAssistantAction } = await import("@/app/c/[customerId]/assistant-actions");
const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

type Row = { id: string; customer: string; status?: string; at: string };

function sites(rows: Row[]) {
  state.queue.send.mockClear();
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  for (const row of rows) {
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, name, url, status, created_at) VALUES (?, ?, ?, 'https://fixture.invalid', ?, ?)")
      .run(row.id, row.customer, `Name ${row.id}`, row.status ?? "ready", row.at);
  }
  state.database = database;
  return sqlite;
}

const stored = (sqlite: ReturnType<typeof sites>) =>
  sqlite.prepare("SELECT site_id, role, body FROM chat_messages ORDER BY site_id").all() as { site_id: string; role: string; body: string }[];

const A = { id: "site-a", customer: "tenant-a", at: "2026-01-01T00:00:00Z" };
const B = { id: "site-b", customer: "tenant-a", at: "2026-02-01T00:00:00Z" };
const FOREIGN = { id: "site-x", customer: "tenant-b", at: "2026-03-01T00:00:00Z" };

describe("asking the assistant", () => {
  it("single website: no selection needed; stores the message and enqueues one turn without running it", async () => {
    const sqlite = sites([A]);
    const conversation = await askAssistantAction("tenant-a", null, "make the hero feel warmer");

    const rows = sqlite.prepare("SELECT id, role, body FROM chat_messages WHERE site_id = 'site-a'").all() as { id: string; role: string; body: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "user", body: "make the hero feel warmer" });
    expect(state.queue.send).toHaveBeenCalledOnce();
    expect(state.queue.send).toHaveBeenCalledWith({ kind: "chat-turn", siteId: "site-a", author: "owner", messageId: rows[0]!.id });

    expect(conversation.kind).toBe("conversation");
    if (conversation.kind !== "conversation") return;
    expect(conversation.siteId).toBe("site-a");
    expect(conversation.messages.map((message) => message.role)).toEqual(["user"]);
    expect(conversation.working).toBe(true);
  });

  it("sibling: the selected website gets the turn, never the newest one, and each thread stays its own", async () => {
    const sqlite = sites([A, B]);
    const view = await askAssistantAction("tenant-a", "site-a", "fix the footer");
    expect(view).toMatchObject({ kind: "conversation", siteId: "site-a", requested: "site-a" });
    expect(stored(sqlite)).toEqual([{ site_id: "site-a", role: "user", body: "fix the footer" }]);
    expect(state.queue.send).toHaveBeenCalledWith(expect.objectContaining({ siteId: "site-a" }));

    const sibling = await readAssistantAction("tenant-a", "site-b");
    expect(sibling).toMatchObject({ kind: "conversation", siteId: "site-b", messages: [] });
  });

  it("no selection with several websites: asks the owner to choose and stores nothing", async () => {
    const sqlite = sites([A, B]);
    for (const view of [await readAssistantAction("tenant-a"), await askAssistantAction("tenant-a", null, "hello")]) {
      expect(view).toMatchObject({ kind: "choose", reason: "choose", requested: null });
      if (view.kind === "choose") expect(view.sites.map((site) => site.id)).toEqual(["site-a", "site-b"]);
    }
    expect(stored(sqlite)).toEqual([]);
    expect(state.queue.send).not.toHaveBeenCalled();
  });

  it("foreign: another business's website is refused, not swapped for one of ours, and never listed", async () => {
    const sqlite = sites([A, FOREIGN]);
    const view = await askAssistantAction("tenant-a", "site-x", "change it");
    expect(view).toMatchObject({ kind: "choose", reason: "unknown", requested: "site-x" });
    if (view.kind === "choose") expect(view.sites.map((site) => site.id)).toEqual(["site-a"]);
    expect(await readAssistantAction("tenant-a", "site-x")).toMatchObject({ kind: "choose", reason: "unknown" });
    expect(stored(sqlite)).toEqual([]);
    expect(state.queue.send).not.toHaveBeenCalled();
  });

  it("stale: a website that is no longer ready, or no longer exists, is refused; malformed ids too", async () => {
    const sqlite = sites([A, { ...B, status: "failed" }]);
    expect(await askAssistantAction("tenant-a", "site-b", "hi")).toMatchObject({ kind: "choose", reason: "not_ready", requested: "site-b" });
    expect(await askAssistantAction("tenant-a", "site-gone", "hi")).toMatchObject({ kind: "choose", reason: "unknown" });
    expect(await askAssistantAction("tenant-a", " ", "hi")).toMatchObject({ kind: "choose", reason: "unknown" });
    expect(await askAssistantAction("tenant-a", " site-a ", "hi")).toMatchObject({ kind: "choose", reason: "unknown" });
    expect(await readAssistantAction("tenant-a", "site-a ")).toMatchObject({ kind: "choose", reason: "unknown" });
    expect(await askAssistantAction("tenant-a", ["site-a"] as unknown as string, "hi")).toMatchObject({ kind: "choose", reason: "unknown", requested: null });
    expect(stored(sqlite)).toEqual([]);
    expect(state.queue.send).not.toHaveBeenCalled();
    // The one ready website still answers without a selection: a failed sibling is not a choice.
    expect(await readAssistantAction("tenant-a")).toMatchObject({ kind: "conversation", siteId: "site-a" });
  });
});
