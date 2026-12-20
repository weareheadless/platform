import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readProfile } from "@/lib/profile";
import { RECORD_TOOL } from "@/lib/agent";
import { runChatTurn, saveOwnerMessage } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The platform record step before a workspace turn: business facts are saved by the same
 * record_update path the built-in loop uses, and a message that only describes the business is
 * answered here without shipping a website-copy turn to the workspace.
 */

type LlmBody = { messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };

const state = vi.hoisted(() => ({
  database: null as unknown,
  llm: null as null | ((body: LlmBody) => Promise<unknown>),
  requests: [] as LlmBody[],
  calls: [] as string[],
  workspaceMessages: [] as string[],
  reply: "I made the page change you asked for.",
  waitUntil: [] as Promise<unknown>[],
  syncCalls: [] as string[],
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {},
    ctx: {
      waitUntil: (work: Promise<unknown>) => {
        state.waitUntil.push(work);
      },
    },
  }),
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => async (body: LlmBody) => {
    state.requests.push(body);
    if (!state.llm) throw new Error("no model fake set");
    return state.llm(body);
  },
}));

vi.mock("@/lib/context-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/context-sync")>()),
  syncProfile: async (_database: unknown, customerId: string) => {
    state.syncCalls.push(customerId);
    return { state: "synced" };
  },
}));

function model(args: Record<string, unknown> | null, classification: "record_only" | "site_request" | "media_lookup") {
  return async (body: LlmBody) => {
    const hasResult = (body.messages ?? []).some((message) => message.role === "tool");
    if (args && !hasResult) {
      return {
        message: {
          content: null,
          tool_calls: [
            {
              id: "record-1",
              type: "function",
              function: { name: "record_update", arguments: JSON.stringify(args) },
            },
          ],
        },
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    return {
      message: { content: JSON.stringify({ classification }), tool_calls: [] },
      usage: null,
      provider: "fixture",
      model: "fixture",
    };
  };
}

function workspace() {
  return vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    state.calls.push(url);
    if (url.endsWith("/chat")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { message?: string };
      state.workspaceMessages.push(body.message ?? "");
      return new Response(JSON.stringify({ conversation_id: 7, job_id: 3 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/status")) {
      return new Response(JSON.stringify({ active_job: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/chat/conversations/7")) {
      return new Response(
        JSON.stringify({
          conversation: { id: 7 },
          messages: [{ role: "assistant", text: state.reply }],
          jobs: [{ id: 3, status: "done", timings: { started_at: 0 } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not found", { status: 404 });
  });
}

function world(options: { draft?: boolean; withProfile?: boolean } = {}) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  if (options.draft) sqlite.prepare("UPDATE business_profiles SET status = 'draft'").run();
  if (options.withProfile === false) sqlite.prepare("DELETE FROM business_profiles").run();
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  return { database, sqlite };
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
  state.llm = null;
  state.requests = [];
  state.calls = [];
  state.workspaceMessages = [];
  state.reply = "I made the page change you asked for.";
  state.waitUntil = [];
  state.syncCalls = [];
  workspace();
});

afterEach(() => vi.unstubAllGlobals());

describe("the record step before a workspace turn", () => {
  it("saves services, audience and facts from a record-only message and ships no workspace turn", async () => {
    const { database } = world();
    state.llm = model(
      {
        services: ["coffee and pastries"],
        audience: "local offices",
        facts: ["Open Tuesday to Sunday", "open from 7am"],
      },
      "record_only",
    );
    const id = await saveOwnerMessage(
      database,
      "site-a",
      "This is what I do: we sell coffee and pastries for local offices and open from 7am.",
      "owner",
    );

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();
    await Promise.all(state.waitUntil);

    // The record step was given only the record tool and the owner's message, beside the record.
    const first = state.requests[0]!;
    expect(first.tools).toEqual([RECORD_TOOL]);
    expect(String(first.messages?.find((message) => message.role === "user")?.content)).toContain("coffee and pastries");
    expect(String(first.messages?.find((message) => message.role === "system")?.content)).toContain("Fixture Bakery");

    const profile = await readProfile(database, "tenant-a");
    expect(profile?.services).toEqual(["coffee and pastries"]);
    expect(profile?.audience).toBe("local offices");
    expect(profile?.facts).toEqual(["Open Tuesday to Sunday", "open from 7am"]);
    expect(profile?.status).toBe("ready");

    // No workspace turn was sent or stored: the platform answered the owner directly.
    expect(state.workspaceMessages).toEqual([]);
    const said = await answers(database);
    expect(said.filter((message) => message.role === "assistant")).toHaveLength(1);
    const body = said.at(-1)?.body ?? "";
    expect(body).toContain("coffee and pastries");
    expect(body).toContain("local offices");
    expect(body).toContain("open from 7am");
    expect(body).toContain("Nothing on your site has changed.");
    expect(state.syncCalls).toEqual(["tenant-a"]);
  });

  it("saves the facts from a mixed message and then ships the workspace turn with a note of what was saved", async () => {
    const { database } = world();
    state.llm = model({ facts: ["we are open on Sundays"] }, "site_request");
    const id = await saveOwnerMessage(
      database,
      "site-a",
      "We are open on Sundays now. Also change the headline on the home page to \"Fresh every morning\".",
      "owner",
    );

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();
    await Promise.all(state.waitUntil);

    const profile = await readProfile(database, "tenant-a");
    expect(profile?.facts).toContain("we are open on Sundays");

    expect(state.workspaceMessages).toHaveLength(1);
    const sent = state.workspaceMessages[0]!;
    expect(sent.startsWith("Note:")).toBe(true);
    expect(sent).toContain("we are open on Sundays");
    expect(sent).toContain("Also change the headline on the home page");
    expect(sent).not.toContain("Nothing on your site has changed.");

    const said = await answers(database);
    expect(said.at(-1)).toEqual({ role: "assistant", body: state.reply });
  });

  it("ships a site request with no business facts unchanged", async () => {
    const { database } = world();
    state.llm = model(null, "site_request");
    const id = await saveOwnerMessage(database, "site-a", "Make the hero warmer on the homepage.", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    const profile = await readProfile(database, "tenant-a");
    expect(profile?.services).toEqual([]);
    expect(profile?.audience).toBeNull();
    expect(profile?.facts).toEqual(["Open Tuesday to Sunday"]);

    expect(state.workspaceMessages).toEqual(["Make the hero warmer on the homepage."]);
    const said = await answers(database);
    expect(said.at(-1)).toEqual({ role: "assistant", body: state.reply });
  });

  it("creates a draft profile when none exists and tells the owner to confirm the details in Settings", async () => {
    const { database } = world({ withProfile: false });
    state.llm = model({ name: "Cafe Fixture", services: ["coffee"] }, "record_only");
    const id = await saveOwnerMessage(database, "site-a", "We are Cafe Fixture and we sell coffee.", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    const profile = await readProfile(database, "tenant-a");
    expect(profile?.name).toBe("Cafe Fixture");
    expect(profile?.services).toEqual(["coffee"]);
    // Still a draft: the record step never confirms it on the owner's behalf.
    expect(profile?.status).toBe("draft");
    expect(state.workspaceMessages).toEqual([]);
    const body = (await answers(database)).at(-1)?.body ?? "";
    expect(body).toContain("Cafe Fixture");
    expect(body).toContain("coffee");
    expect(body).toMatch(/confirm the details in Settings/i);
    expect(body).toContain("Nothing on your site has changed.");
  });

  it("answers a standalone media question honestly without shipping a workspace turn", async () => {
    const { database } = world();
    // Even a model eager to update the record must not run on a clear library read.
    state.llm = model({ name: "Unrequested change" }, "site_request");
    const id = await saveOwnerMessage(
      database,
      "site-a",
      "Can you check for photos I uploaded today?",
      "owner",
    );

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    // No checkout, no workspace turn, and no vision wait: the answer comes from the library read,
    // which here cannot get a site token, so it says so rather than guessing.
    expect(state.requests).toEqual([]);
    expect(state.workspaceMessages).toEqual([]);
    expect(state.calls).toEqual([]);
    const body = (await answers(database)).at(-1)?.body ?? "";
    expect(body).toContain("could not read your site's media library");
    expect(body).toContain("Nothing on your site has changed.");
  });

  it("keeps a mixed image request on the workspace path", async () => {
    const { database } = world();
    state.llm = model(null, "site_request");
    const id = await saveOwnerMessage(
      database,
      "site-a",
      "Can you check the photos and add the best one to the homepage?",
      "owner",
    );

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    // "Add" is a change, so the message reaches the workspace like any other site request.
    expect(state.workspaceMessages).toEqual(["Can you check the photos and add the best one to the homepage?"]);
    expect((await answers(database)).at(-1)).toEqual({ role: "assistant", body: state.reply });
  });

  it("routes a media lookup the model classified in another language", async () => {
    const { database } = world();
    state.llm = model(null, "media_lookup");
    const id = await saveOwnerMessage(database, "site-a", "¿Puedes revisar las fotos que subí hoy?", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    expect(state.workspaceMessages).toEqual([]);
    const body = (await answers(database)).at(-1)?.body ?? "";
    expect(body).toContain("media library");
  });

  it("keeps an existing draft a draft and leaves the remaining record gaps in the answer", async () => {
    const { database } = world({ draft: true });
    state.llm = model({ services: ["coffee"] }, "record_only");
    const id = await saveOwnerMessage(database, "site-a", "We offer coffee.", "owner");

    await expect(runChatTurn(database, await site(database), id, "owner", { waitMs: 50, pollMs: 1 })).resolves.toBeNull();

    const profile = await readProfile(database, "tenant-a");
    expect(profile?.status).toBe("draft");
    expect(profile?.services).toEqual(["coffee"]);
    const body = (await answers(database)).at(-1)?.body ?? "";
    expect(body).toContain("who it is for");
    expect(body).toMatch(/confirm the details in Settings/i);
  });
});
