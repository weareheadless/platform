import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The operator route must take the owner's path, not the dashboard-side loop:
 * POST stores the user message and queues the same chat turn the owner's chat queues,
 * and GET reads back whether that turn has been answered.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  enqueue: vi.fn(async (_job: unknown) => undefined),
}));

let sqlite: import("better-sqlite3").Database;

vi.mock("@/lib/env", () => ({
  setting: async () => undefined,
  requireSetting: async (name: string) => {
    if (name === "OPS_TOKEN") return "ops-token-fixture";
    throw new Error(`${name} is not configured`);
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/site-jobs", () => ({
  enqueueSiteJob: (job: unknown) => state.enqueue(job),
}));

const { GET, POST } = await import("@/app/api/ops/assistant/route");
const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

const OPS = "ops-token-fixture";

function post(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/assistant", { method: "POST", headers, body: JSON.stringify(body) });
}

function get(params: Record<string, string>, token: string | null = OPS): Request {
  const url = new URL("https://platform.test/api/ops/assistant");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request(url, { method: "GET", headers });
}

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  seedTenant(sqlite, "tenant-a");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')").run();
  state.database = made.database;
  state.enqueue.mockReset();
  state.enqueue.mockResolvedValue(undefined);
});

describe("operator assistant route", () => {
  it("refuses POST without a token or with the wrong one", async () => {
    expect((await POST(post({ customerId: "tenant-a", text: "hi" }, null))).status).toBe(403);
    expect((await POST(post({ customerId: "tenant-a", text: "hi" }, "wrong-token"))).status).toBe(403);
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("requires text on POST", async () => {
    const response = await POST(post({ customerId: "tenant-a", text: "   " }));
    expect(response.status).toBe(400);
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("stores one owner message and queues exactly one chat turn, answering 202 at once", async () => {
    const response = await POST(post({ customerId: "tenant-a", text: "  make the hero warmer  " }));
    expect(response.status).toBe(202);

    const stored = sqlite.prepare("SELECT id, role, body, author FROM chat_messages WHERE site_id = 'site-a'").all() as {
      id: string;
      role: string;
      body: string;
      author: string;
    }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ role: "user", body: "make the hero warmer", author: "weareheadless" });

    expect(state.enqueue).toHaveBeenCalledOnce();
    expect(state.enqueue).toHaveBeenCalledWith({
      kind: "chat-turn",
      siteId: "site-a",
      author: "weareheadless",
      messageId: stored[0]!.id,
    });
    expect(await response.json()).toEqual({ siteId: "site-a", messageId: stored[0]!.id, queued: true });
  });

  it("answers 503 and stores the apology when the queue refuses the turn", async () => {
    state.enqueue.mockRejectedValueOnce(new Error("queue down"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await POST(post({ customerId: "tenant-a", text: "hello" }));
    expect(response.status).toBe(503);

    const stored = sqlite.prepare("SELECT id, role, body FROM chat_messages WHERE site_id = 'site-a' ORDER BY created_at").all() as {
      id: string;
      role: string;
      body: string;
    }[];
    expect(stored.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(stored[1]!.body).toBe("Sorry, something went wrong on my side and I couldn't start. Nothing was changed on your site. Try again in a moment.");
    expect(await response.json()).toEqual({ error: "could not queue the turn", siteId: "site-a", messageId: stored[0]!.id });
    expect(errorLog).toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("reads whether the named message has been answered", async () => {
    const posted = await POST(post({ customerId: "tenant-a", text: "is this answered?" }));
    expect(posted.status).toBe(202);
    const { messageId } = (await posted.json()) as { messageId: string };

    const pending = await GET(get({ customerId: "tenant-a", messageId }));
    expect(pending.status).toBe(200);
    expect(await pending.json()).toMatchObject({
      siteId: "site-a",
      messageId,
      answered: false,
      messages: [{ role: "user", body: "is this answered?", changed: [] }],
    });

    sqlite
      .prepare(
        "INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('assistant-1', 'site-a', 'assistant', 'yes', 'webmaster', '2099-01-01T00:00:00.000Z')",
      )
      .run();

    const answered = await GET(get({ customerId: "tenant-a", siteId: "site-a", messageId }));
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ siteId: "site-a", messageId, answered: true });
  });
});
