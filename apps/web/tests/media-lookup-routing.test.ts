import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runChatTurn, saveOwnerMessage } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A standalone media lookup with a real site connection: the answer comes from the live library
 * and the turn stops there. No workspace call, no checkout, no draft, no review, and no vision
 * wait — and a library that cannot be read answers honestly instead of becoming a coding turn.
 */

const state = vi.hoisted(() => ({
  database: null as unknown,
  media: null as unknown,
  mcpFails: false,
  mcpCalls: [] as { method: string; params: unknown }[],
  queue: [] as unknown[],
  workspaceCalls: [] as string[],
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      SITE_JOBS: { send: async (body: unknown) => { state.queue.push(body); } },
    },
    ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) },
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "mcp-token",
}));

vi.mock("@/lib/site-mcp", () => ({
  mcp: async (_url: string, _token: string, method: string, params: unknown) => {
    state.mcpCalls.push({ method, params });
    if (state.mcpFails) throw new Error("MCP tools/call: media_list failed");
    return { content: [{ text: JSON.stringify(state.media) }] };
  },
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => {
    throw new Error("no model configured in this test");
  },
}));

vi.mock("@/lib/record-step", () => ({
  runRecordStep: async () => ({
    classification: "media_lookup",
    changes: [],
    saved: [],
    profile: null,
    draftFilled: false,
    answer: null,
    workspaceNote: null,
  }),
}));

function world() {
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
  return database;
}

async function site(database: Awaited<ReturnType<typeof import("@/lib/db").db>>) {
  return (await database.prepare("SELECT * FROM sites WHERE id = 'site-a'").first<Record<string, unknown>>()) as never;
}

async function answers(database: Awaited<ReturnType<typeof import("@/lib/db").db>>) {
  const rows = await database
    .prepare("SELECT role, body FROM chat_messages WHERE site_id = 'site-a' ORDER BY created_at, rowid")
    .all<{ role: string; body: string }>();
  return rows.results;
}

beforeEach(() => {
  state.database = null;
  state.media = {
    files: [
      {
        id: "m-today",
        filename: "photoshoot-1.jpg",
        storageKey: "uploads/m-today.jpg",
        mimeType: "image/jpeg",
        uploadedAt: "2026-12-20T09:14:00Z",
      },
      {
        id: "m-old",
        filename: "photoshoot-2.jpg",
        storageKey: "uploads/m-old.jpg",
        mimeType: "image/jpeg",
        uploadedAt: "2026-12-18T10:00:00Z",
      },
    ],
  };
  state.mcpFails = false;
  state.mcpCalls = [];
  state.queue = [];
  state.workspaceCalls = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    state.workspaceCalls.push(String(input));
    return new Response("the workspace must not be called for a media lookup", { status: 500 });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("a media lookup on a site with a workspace", () => {
  it("answers from the live library and never reaches the workspace", async () => {
    const database = world();
    // One item already has a stored analysis; the other does not. The lookup reads the one and
    // queues the other without waiting for the vision job.
    await database
      .prepare(
        "INSERT INTO media_analysis (site_id, media_id, status, attempts, description, created_at, updated_at) VALUES (?1, ?2, 'done', 1, ?3, ?4, ?4)",
      )
      .bind("site-a", "m-today", "Studio portrait of a couple", "2026-12-20T09:20:00Z")
      .run();
    const id = await saveOwnerMessage(database, "site-a", "Can you check for photos I uploaded today?", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    expect(state.workspaceCalls).toEqual([]);
    expect(state.mcpCalls).toEqual([{ method: "tools/call", params: { name: "media_list", arguments: { limit: 20 } } }]);
    // Only the unanalysed item is queued; the analysed one is answered from its stored record.
    expect(state.queue).toEqual([{ kind: "media-analysis", siteId: "site-a", mediaId: "m-old" }]);

    const said = await answers(database);
    expect(said.at(-1)?.role).toBe("assistant");
    const body = said.at(-1)?.body ?? "";
    expect(body).toContain("2026-12-20 09:14 UTC: Studio portrait of a couple");
    expect(body).toContain("2026-12-18 10:00 UTC: not analysed yet");
    expect(body).toContain("1 of these has not been analysed yet");
    expect(body).toContain("I answered from the library record");
    expect(body).not.toContain("photoshoot-1.jpg");
    expect(body).not.toContain("uploads/m-today.jpg");
  });

  it("answers honestly when the live library cannot be read, without becoming a coding turn", async () => {
    const database = world();
    state.mcpFails = true;
    const id = await saveOwnerMessage(database, "site-a", "What photos are in my library?", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    expect(state.workspaceCalls).toEqual([]);
    expect(state.queue).toEqual([]);
    const body = (await answers(database)).at(-1)?.body ?? "";
    expect(body).toContain("could not read your site's media library");
    expect(body).toContain("Nothing on your site has changed.");
  });
});
