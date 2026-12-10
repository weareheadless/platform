import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collectChatTurn, runChatTurn, saveOwnerMessage, siteIsWorking } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A turn that outlives the job that sent it is read back, not failed.
 *
 * The owner's longest real turn took ten minutes and twenty-eight seconds. The job that took her
 * click waited ten minutes for it, gave up, and told her "the workspace did not finish this turn in
 * time. Nothing was changed." — while the turn had in fact finished and written a whole answer. A
 * wait inside one request is a ceiling on the work; the workspace has its own budget, and a second
 * job can read the answer back without any ceiling at all.
 *
 * These tests are that second job: the turn is still running when the sending job lets go, the
 * answer is collected afterwards, and a failure lands in her chat in words, without the command the
 * workspace ran.
 */

const state = vi.hoisted(() => ({
  database: null as unknown,
  status: "running" as string,
  error: null as string | null,
  reply: "I widened the tracking on the line under your name; it ends where the name ends.",
  calls: [] as string[],
  timings: { started_at: 0 } as Record<string, unknown>,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

function workspace() {
  return vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    state.calls.push(url);
    if (url.endsWith("/chat")) {
      return new Response(JSON.stringify({ conversation_id: 7, job_id: 3 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/chat/conversations/7")) {
      return new Response(
        JSON.stringify({
          conversation: { id: 7 },
          messages: state.status === "done" ? [{ role: "assistant", text: state.reply }] : [],
          jobs: [{ id: 3, status: state.status, error: state.error, timings: state.timings }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    /* No working copy in these tests: the point is the answer, not the diff it left behind. */
    return new Response("Not found", { status: 404 });
  });
}

beforeEach(async () => {
  state.status = "running";
  state.error = null;
  state.calls = [];
  state.timings = { started_at: 0 };
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  workspace();
});

afterEach(() => vi.unstubAllGlobals());

async function ready() {
  const database = state.database as Awaited<ReturnType<typeof import("@/lib/db").db>>;
  const site = await database.prepare("SELECT * FROM sites WHERE id = 'site-a'").first<Record<string, unknown>>();
  const id = await saveOwnerMessage(database, "site-a", "space the letters out in the line under my name", "owner");
  return { database, site: site as never, id };
}

async function answers(): Promise<{ role: string; body: string }[]> {
  const database = state.database as Awaited<ReturnType<typeof import("@/lib/db").db>>;
  const read = await database
    .prepare("SELECT role, body FROM chat_messages WHERE site_id = 'site-a' ORDER BY created_at, rowid")
    .all<{ role: string; body: string }>();
  return read.results;
}

describe("a turn that outlives the job that sent it", () => {
  it("is handed to a collecting job instead of being failed at the sender's deadline", async () => {
    const { database, site, id } = await ready();

    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });

    // The sending job let go with the turn still running, and said so rather than lying about it.
    expect(followUp).toMatchObject({ conversationId: 7, jobId: 3 });
    const said = await answers();
    expect(said).toHaveLength(1);
    expect(said[0]?.role).toBe("user");
  });

  it("has its answer written into the chat when it finishes, with nothing of the command line in it", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });
    expect(followUp).not.toBeNull();

    state.status = "done";
    await expect(collectChatTurn(database, site, id, "owner", followUp!)).resolves.toBe("stored");

    const said = await answers();
    expect(said.at(-1)).toEqual({ role: "assistant", body: state.reply });
    // The line on the message is cleared once the turn stops working.
    const row = await database.prepare("SELECT progress FROM chat_messages WHERE id = ?1").bind(id).first<{ progress: string | null }>();
    expect(row?.progress ?? "").toBe("");
  });

  it("keeps the turn's measured timing beside its answer, so the chat can say where the time went", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });

    // Nine minutes of a real turn, in the shape the workspace stores: accepted, queued, then the
    // turn's own relative marks, with most of the turn inside tool calls.
    state.timings = {
      accepted_at: 1_000_000,
      queue_start_at: 1_000_200,
      "turn.opencode_start": 30,
      "turn.first_event": 1_030,
      "turn.opencode_exit": 520_000,
      "turn.final_answer": 520_200,
      "turn.tools": [{ tool: "shell", start: 2_000, end: 300_000 }],
      "turn.tool_ms": 298_000,
    };
    state.status = "done";
    await expect(collectChatTurn(database, site, id, "owner", followUp!)).resolves.toBe("stored");

    const row = await database
      .prepare("SELECT turn_timings FROM chat_messages WHERE site_id = 'site-a' AND role = 'assistant' ORDER BY created_at DESC LIMIT 1")
      .first<{ turn_timings: string | null }>();
    const timing = JSON.parse(row?.turn_timings ?? "null");
    expect(timing.ms).toBe(1_000_200 + 520_200 - 1_000_000);
    expect(timing.tools).toBe(1);
    expect(timing.phases.map((phase: { label: string }) => phase.label)).toContain("the turn's own work");
  });

  it("stores no timing for a turn that measured nothing, so the chat shows no line", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });
    state.timings = { started_at: 0 };
    state.status = "done";
    await expect(collectChatTurn(database, site, id, "owner", followUp!)).resolves.toBe("stored");

    const row = await database
      .prepare("SELECT turn_timings FROM chat_messages WHERE site_id = 'site-a' AND role = 'assistant' ORDER BY created_at DESC LIMIT 1")
      .first<{ turn_timings: string | null }>();
    expect(row?.turn_timings).toBeNull();
  });

  it("keeps saying it is still working while the workspace is still working", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });

    await expect(collectChatTurn(database, site, id, "owner", followUp!, 1)).resolves.toBe("waiting");
    const row = await database.prepare("SELECT progress FROM chat_messages WHERE id = ?1").bind(id).first<{ progress: string | null }>();
    expect(row?.progress).toBeTruthy();
    // A turn that keeps writing a line is still running, whatever the clock says.
    expect(
      siteIsWorking(
        { brief: null, brief_used_at: null },
        [{ role: "user", created_at: new Date(Date.now() - 20 * 60_000).toISOString(), progress: row?.progress ?? null }],
      ),
    ).toBe(true);
  });

  it("answers a failed turn in its own words, never with the command it ran", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });

    state.status = "error";
    state.error = "bash: sed -n '320,350p' src/components/Header.astro: no such file";
    await expect(collectChatTurn(database, site, id, "owner", followUp!)).resolves.toBe("stored");

    const body = (await answers()).at(-1)?.body ?? "";
    expect(body).not.toContain("sed");
    expect(body).not.toContain("Header.astro");
    expect(body).toContain("Nothing has gone live");
  });

  it("never answers the same message twice, however often it is read back", async () => {
    const { database, site, id } = await ready();
    const followUp = await runChatTurn(database, site, id, "owner", { waitMs: 40, pollMs: 10 });
    state.status = "done";

    await collectChatTurn(database, site, id, "owner", followUp!);
    await expect(collectChatTurn(database, site, id, "owner", followUp!)).resolves.toBe("stored");
    expect((await answers()).filter((message) => message.role === "assistant")).toHaveLength(1);
  });
});
