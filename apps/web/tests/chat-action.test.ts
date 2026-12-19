import { describe, expect, it, vi } from "vitest";

/**
 * The composer's request must not run the turn.
 *
 * A chat turn is model rounds and publishes and may run for minutes; a page's request is cut at
 * about thirty seconds. The owner's report was exactly that: Enter, the send button greyed, and
 * nothing in the conversation. The request now stores the words and enqueues the job, so the chat
 * can show them at once and the answer arrives from the queue.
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

const { askAssistantAction } = await import("@/app/c/[customerId]/assistant-actions");
const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function ready() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
    .run();
  state.database = database;
  return sqlite;
}

describe("asking the assistant", () => {
  it("stores the message and enqueues one turn, and answers without running it", async () => {
    const sqlite = ready();
    const conversation = await askAssistantAction("tenant-a", "make the hero feel warmer");

    const stored = sqlite.prepare("SELECT id, role, body FROM chat_messages WHERE site_id = 'site-a'").all() as { id: string; role: string; body: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ role: "user", body: "make the hero feel warmer" });
    expect(state.queue.send).toHaveBeenCalledOnce();
    expect(state.queue.send).toHaveBeenCalledWith({ kind: "chat-turn", siteId: "site-a", author: "owner", messageId: stored[0]!.id });

    // The panel is handed the conversation as it now is: the words plus the fact that a turn runs.
    expect(conversation?.messages.map((message) => message.role)).toEqual(["user"]);
    expect(conversation?.working).toBe(true);
  });
});
