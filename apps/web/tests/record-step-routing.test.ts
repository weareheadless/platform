import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runChatTurn, saveOwnerMessage } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const state = vi.hoisted(() => ({
  database: null as unknown,
  recordStepCalls: 0,
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {},
    ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) },
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/record-step", () => ({
  runRecordStep: async () => {
    state.recordStepCalls += 1;
    return {
      classification: "site_request",
      changes: [],
      saved: [],
      profile: null,
      draftFilled: false,
      answer: null,
      workspaceNote: null,
    };
  },
}));

beforeEach(() => {
  state.database = null;
  state.recordStepCalls = 0;
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
    .run();
  state.database = database;
});

afterEach(() => vi.unstubAllGlobals());

describe("built-in-loop sites", () => {
  it("do not run the workspace record step", async () => {
    const database = state.database as Awaited<ReturnType<typeof import("@/lib/db").db>>;
    const site = (await database.prepare("SELECT * FROM sites WHERE id = 'site-a'").first<Record<string, unknown>>()) as never;
    const id = await saveOwnerMessage(database, "site-a", "This is what I do: we sell coffee.", "owner");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await runChatTurn(database, site, id, "owner");

    expect(state.recordStepCalls).toBe(0);
    const said = await database
      .prepare("SELECT role, body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid")
      .all<{ role: string; body: string }>();
    expect(said.results.some((message) => message.role === "assistant")).toBe(true);
  });

  it("do not run a media lookup either: the built-in turn answers from its own context", async () => {
    const database = state.database as Awaited<ReturnType<typeof import("@/lib/db").db>>;
    const site = (await database.prepare("SELECT * FROM sites WHERE id = 'site-a'").first<Record<string, unknown>>()) as never;
    const id = await saveOwnerMessage(database, "site-a", "Can you check for photos I uploaded today?", "owner");
    vi.stubGlobal("fetch", vi.fn());

    await runChatTurn(database, site, id, "owner");

    expect(state.recordStepCalls).toBe(0);
    const said = await database
      .prepare("SELECT role, body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid")
      .all<{ role: string; body: string }>();
    expect(said.results.some((message) => message.role === "assistant")).toBe(true);
  });
});
