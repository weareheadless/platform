import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The content of the revision a turn itself prepares.
 *
 * A prepared revision is the site's own source, served by the site's own runtime, and that runtime
 * has no engine and no database: the content it draws is frozen beside the revision under its
 * identity (`lib/review-content.ts`). Freezing only when the owner's window asked for a preview left
 * the revision a turn prepares with no content at all — the window then opened the development
 * reader's "no snapshot" refusal instead of the site.
 *
 * So the freeze moved to the one place every recording of a working copy goes through
 * (`recordWorkingCopy`, reached by the inline turn and by the collecting job). These tests hold
 * that: the exact identity is frozen, a turn with no revision freezes nothing, a failure is logged
 * and said in the conversation without losing the turn's answer or its proposal, and the collecting
 * job is covered too.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  /** Every (site, identity) whose content was frozen, in order. */
  frozen: [] as { site: string; identity: string }[],
  /** What the workspace refuses the write with, when it refuses one at all. */
  refusal: null as string | null,
  reply: "I put the place on the name's line; it ends where the name ends.",
  status: "done" as string,
  calls: [] as string[],
}));

const identity = "rev-1111222233334444";

const working = {
  dirty: true,
  files: ["src/components/Header.astro"],
  diff: "- the name\n+ the name, with the place",
  patch: null,
  revision: { identity, state: "prepared", base_commit: "db6e951" },
};

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

/* The content itself is `tests/review-content.test.ts`'s subject. What is under test here is which
   revision the turn freezes, how often, and what a refused write leaves behind. */
vi.mock("@/lib/review-content", () => ({
  /* The turn asks before it writes (`ensureReviewContent`): what this fake records is the revision
     that was frozen, and a refusal is thrown the way the real one throws it — with the runtime's
     own body in the sentence. */
  ensureReviewContent: async (_database: unknown, site: { id: string }, revisionIdentity: string) => {
    if (state.refusal) throw new Error(state.refusal);
    state.frozen.push({ site: site.id, identity: revisionIdentity });
    return { digest: "0".repeat(64), bytes: 1_024 };
  },
  writeReviewContent: async (_database: unknown, site: { id: string }, revisionIdentity: string) => {
    if (state.refusal) throw new Error(state.refusal);
    state.frozen.push({ site: site.id, identity: revisionIdentity });
    return { digest: "0".repeat(64), bytes: 1_024 };
  },
}));

/** A workspace that answers one finished turn, and the working copy it claims to hold. */
function workspace(): void {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    state.calls.push(url);
    if (url.includes("/chat/status")) return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/working-copy"))
      return new Response(JSON.stringify(working), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/chat/conversations/7"))
      return new Response(
        JSON.stringify({
          conversation: { id: 7 },
          messages: state.status === "done" ? [{ role: "assistant", text: state.reply }] : [],
          jobs: [{ id: 3, status: state.status, error: null, timings: { started_at: 0 } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    return new Response("Not found", { status: 404 });
  });
}

let site: Parameters<typeof import("@/lib/webmaster").recordWorkingCopy>[1];

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  state.frozen.length = 0;
  state.refusal = null;
  state.status = "done";
  state.calls.length = 0;
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, code_repo) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready', 'owner/site')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  site = (await database.prepare("SELECT * FROM sites WHERE id = 'site-a'").first<Record<string, unknown>>()) as never;
  workspace();
});

afterEach(() => vi.unstubAllGlobals());

async function proposals(): Promise<{ id: string; preview_json: string | null }[]> {
  const read = await state.database.prepare("SELECT id, preview_json FROM code_proposals").all<{ id: string; preview_json: string | null }>();
  return read.results;
}

async function messages(): Promise<{ role: string; body: string; author: string | null }[]> {
  const read = await state.database
    .prepare("SELECT role, body, author FROM chat_messages WHERE site_id = 'site-a' ORDER BY created_at, rowid")
    .all<{ role: string; body: string; author: string | null }>();
  return read.results;
}

describe("the content a turn's own revision is frozen with", () => {
  it("freezes exactly the identity the turn left prepared", async () => {
    const { recordWorkingCopy } = await import("@/lib/webmaster");

    await recordWorkingCopy(state.database, site, "put the place on the name's line", "Done.", working, "owner");

    expect(state.frozen).toEqual([{ site: "site-a", identity }]);
    // The row the window opens on names the same revision, so the document and its content agree.
    const [row] = await proposals();
    expect(JSON.parse(row!.preview_json!).revision.identity).toBe(identity);
  });

  it("freezes nothing when the turn prepared no revision", async () => {
    const { recordWorkingCopy } = await import("@/lib/webmaster");

    // A change carried only by a sketch: a labelled approximation, with no revision to render.
    await recordWorkingCopy(
      state.database,
      site,
      "make the gap 12",
      "Done.",
      { dirty: true, files: ["src/components/Header.astro"], diff: "- gap: 14px;\n+ gap: 12px;", patch: { css: ".brand { gap: 12px !important; }", html: [] } },
      "owner",
    );
    // And a turn that left no working copy at all.
    await recordWorkingCopy(state.database, site, "does it look right?", "It looks right.", null, "owner");

    expect(state.frozen).toEqual([]);
  });

  it("freezes the identity once per recording, and the same change recorded twice is recorded twice", async () => {
    const { recordWorkingCopy } = await import("@/lib/webmaster");

    await recordWorkingCopy(state.database, site, "put the place on the name's line", "Done.", working, "owner");
    expect(state.frozen).toHaveLength(1);

    /* "Does it look right?" leaves the same working copy behind: one row, not two — and one freeze
       for that recording, not one for each way the row can be written. The second recording freezes
       again on purpose: a revision recorded while it was still preparing cannot take content (the
       runtime refuses it), so this is where that write is retried. */
    await recordWorkingCopy(state.database, site, "does it look right?", "It looks right.", working, "owner");
    expect(state.frozen).toEqual([
      { site: "site-a", identity },
      { site: "site-a", identity },
    ]);
    expect(await proposals()).toHaveLength(1);
  });

  it("logs a refused freeze and notes it against the site, and the turn's answer and proposal are still saved", async () => {
    const { collectChatTurn, saveOwnerMessage } = await import("@/lib/webmaster");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    state.refusal = "The workspace would not take this review's content (500): no room for this revision";
    const asked = await saveOwnerMessage(state.database, "site-a", "put the place on the name's line", "owner");

    await expect(collectChatTurn(state.database, site, asked, "owner", { conversationId: 7, jobId: 3, shippedAt: Date.now() })).resolves.toBe("stored");

    // Logged for us, with the site and the revision, and never thrown into the answer she reads.
    const line = logged.mock.calls.map((call) => call.map(String).join(" ")).find((text) => text.includes("could not freeze revision"));
    expect(line).toContain(`[webmaster] site-a could not freeze revision ${identity}'s content`);

    const said = await messages();
    // The turn's own answer is stored as it came back…
    expect(said.find((message) => message.role === "assistant" && message.body === state.reply)).toBeTruthy();
    // …the refusal is noted beside it, where a refused press is noted, in her words…
    const note = said.find((message) => message.author === "webmaster")!;
    expect(note.role).toBe("assistant");
    expect(note.body).toContain("could not be frozen");
    expect(note.body).not.toContain("stack");
    // …and the proposal still names the revision the workspace prepared.
    const [row] = await proposals();
    expect(JSON.parse(row!.preview_json!).revision.identity).toBe(identity);
    logged.mockRestore();
  });

  it("says nothing to the owner when the only refusal is that the revision is not prepared yet", async () => {
    const { collectChatTurn, saveOwnerMessage } = await import("@/lib/webmaster");
    const noted = vi.spyOn(console, "info").mockImplementation(() => {});
    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    /* The runtime's own words for a revision it has not finished preparing. Nothing has failed: the
       frame freezes the content when it draws the revision, so the owner must not be told that her
       preview could not be frozen — that sentence is the scare this test exists to keep out. */
    state.refusal =
      'The workspace would not take this review\'s content (404): {"error": "that revision is not prepared, so it has no review content"}';
    const asked = await saveOwnerMessage(state.database, "site-a", "put the place on the name's line", "owner");

    await expect(collectChatTurn(state.database, site, asked, "owner", { conversationId: 7, jobId: 3, shippedAt: Date.now() })).resolves.toBe(
      "stored",
    );

    // A log line, at info level, naming the revision that is merely on its way…
    const line = noted.mock.calls.map((call) => call.map(String).join(" ")).find((text) => text.includes("not frozen yet"));
    expect(line).toContain(`[webmaster] site-a revision ${identity}'s content is not frozen yet`);
    // …and no message of ours in her conversation, and no error logged for it.
    expect((await messages()).some((message) => message.author === "webmaster")).toBe(false);
    expect(complained.mock.calls.map((call) => call.map(String).join(" ")).filter((text) => text.includes("could not freeze"))).toEqual([]);
    // The turn's answer and its proposal are untouched by any of this.
    expect((await messages()).some((message) => message.body === state.reply)).toBe(true);
    const [row] = await proposals();
    expect(JSON.parse(row!.preview_json!).revision.identity).toBe(identity);
    noted.mockRestore();
    complained.mockRestore();
  });

  it("freezes the collecting job's revision too, not only the inline turn's", async () => {
    const { collectChatTurn, saveOwnerMessage } = await import("@/lib/webmaster");
    const asked = await saveOwnerMessage(state.database, "site-a", "put the place on the name's line", "owner");

    /* The job that took the click let go while the turn was still running; this is the job that
       reads the same conversation back (lib/site-jobs.ts, `chat-collect`) — the other caller of
       `recordWorkingCopy`, driven here rather than through the queue. */
    await expect(collectChatTurn(state.database, site, asked, "owner", { conversationId: 7, jobId: 3, shippedAt: Date.now() })).resolves.toBe("stored");

    expect(state.frozen).toEqual([{ site: "site-a", identity }]);
    expect((await messages()).map((message) => message.role)).toEqual(["user", "assistant"]);
  });
});
