import { beforeEach, describe, expect, it, vi } from "vitest";

import { sanitizeEmdashAgentCall } from "@/lib/site-connector";
import type { EntryView } from "@/lib/site-publish";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The assistant writes drafts only, and every turn holds them.
 *
 * The superincompetence `/chat` leak: the model called `content_create` with `status:
 * "published"`, which EmDash applied immediately, so the page was live at 11:30:07Z before the
 * owner saw it; the turn's hold then found the new entry already live and silently skipped it,
 * recording only the unrelated home-page edit as pending. The connector now refuses a non-draft
 * status and a publication time, and publish/unpublish; `content_create` always carries
 * `status: "draft"` (EmDash stages no draft revision without it); the hold fails loudly on an
 * already-live touched entry; and the kept draft is published only when the owner approves it.
 */

const TOOL_NAMES = [
  "content_list",
  "content_get",
  "content_create",
  "content_update",
  "content_duplicate",
  "content_discard_draft",
  "content_publish",
  "content_unpublish",
  "menu_list",
  "menu_get",
  "menu_set_items",
  "menu_update",
  "settings_get",
  "schema_list_block_types",
  "schema_get_block_type",
  "schema_list_collections",
  "schema_get_collection",
  "revision_list",
  "media_list",
  "search",
  "taxonomy_list",
  "taxonomy_list_terms",
];

const state = vi.hoisted(() => ({
  mcpCalls: [] as { name: string; args: Record<string, unknown> }[],
  forbidden: [] as string[],
  published: [] as string[],
  views: new Map<string, EntryView>(),
}));

const mcpText = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: {}, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
}));

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "fixture-token",
}));

vi.mock("@/lib/snapshots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/snapshots")>()),
  takeSnapshot: async () => ({ snapshotId: "snap-1" }),
}));

vi.mock("@/lib/dashboard-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboard-context")>()),
  readDashboardFacts: async () => ({}),
  dashboardSnapshot: () => "",
}));

vi.mock("@/lib/turn-briefing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/turn-briefing")>()),
  readBriefing: async () => "",
}));

vi.mock("@/lib/site-publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-publish")>()),
  readEntryView: async (_site: unknown, collection: string, id: string): Promise<EntryView> => {
    const view = state.views.get(`${collection}/${id}`);
    if (!view) throw new Error(`no view for ${collection}/${id}`);
    return view;
  },
  publishEntry: async (_database: unknown, _site: unknown, collection: string, id: string) => {
    state.published.push(`${collection}/${id}`);
    return "publish-row";
  },
  discardDraft: async () => undefined,
}));

vi.mock("@/lib/site-mcp", () => ({
  mcp: async (_url: string, _token: string, method: string, params: Record<string, unknown>) => {
    if (method === "tools/list") {
      return { tools: TOOL_NAMES.map((name) => ({ name, description: "", inputSchema: { type: "object" } })) };
    }
    if (method !== "tools/call") throw new Error(`unexpected MCP method ${method}`);
    const name = String(params.name);
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    state.mcpCalls.push({ name, args });
    if (name === "content_create") {
      // EmDash's own meaning of status: "published" would make it live immediately.
      if (args.status === "published") state.forbidden.push("content_create:published");
      return mcpText({ item: { id: "page-chat", status: args.status === "published" ? "published" : "draft", data: args.data }, _rev: "rev-create" });
    }
    if (name === "content_publish" || name === "content_unpublish" || name === "menu_set_items" || name === "menu_update") {
      state.forbidden.push(name);
      return { isError: true, content: [{ type: "text", text: `${name} should not be reached` }] };
    }
    if (name === "content_list") return mcpText({ items: [] });
    if (name === "menu_list") return mcpText([]);
    if (name === "menu_get") return mcpText({ name: args.name, label: "Main", items: [] });
    if (name === "schema_list_block_types") return mcpText({ items: [] });
    return mcpText({});
  },
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  // The model first tries to publish via status, then corrects to a draft after the refusal.
  llmSession: async () => async (body: { messages?: { role?: string }[] }) => {
    const toolResults = (body.messages ?? []).filter((message) => message.role === "tool").length;
    const call = (id: string, args: Record<string, unknown>) => ({
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name: "content_create", arguments: JSON.stringify(args) } }],
    });
    if (toolResults === 0) {
      return {
        message: call("call-1", {
          collection: "products",
          data: { title: "Reasoning, allegedly", summary: "The chat product." },
          status: "published",
        }),
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    if (toolResults === 1) {
      return {
        message: call("call-2", {
          collection: "products",
          data: { title: "Reasoning, allegedly", summary: "The chat product." },
          status: "draft",
        }),
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    return {
      message: { role: "assistant", content: "The new page is at /chat, ready for you to look at and approve.", tool_calls: [] },
      usage: null,
      provider: "fixture",
      model: "fixture",
    };
  },
}));

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, brief, design) VALUES ('site-a', 'tenant-a', 'Superincompetence', 'https://fixture.invalid', 'ready', 'emdash', NULL, NULL)",
    )
    .run();
  state.mcpCalls.length = 0;
  state.forbidden.length = 0;
  state.published.length = 0;
  state.views.clear();
  return { database, sqlite };
}

const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "emdash", code_repo: null } as never;

beforeEach(() => {
  world();
});

describe("the assistant's EmDash tool guard", () => {
  it("refuses a non-draft status, publishedAt and publish/unpublish, and keeps status draft on create", () => {
    expect(() => sanitizeEmdashAgentCall("content_create", { collection: "products", data: {}, status: "published" })).toThrow(/status must be "draft"/);
    expect(() => sanitizeEmdashAgentCall("content_update", { collection: "products", id: "p", data: {}, status: "published" })).toThrow(/status must be "draft"/);
    expect(() => sanitizeEmdashAgentCall("content_create", { collection: "products", data: {}, publishedAt: "2026-12-18T00:00:00Z" })).toThrow(/publishedAt is not available/);
    expect(() => sanitizeEmdashAgentCall("content_publish", { collection: "products", id: "p" })).toThrow(/not available to the assistant/);
    expect(() => sanitizeEmdashAgentCall("content_unpublish", { collection: "products", id: "p" })).toThrow(/not available to the assistant/);
    // SITE-STANDARD: page copy, theme and code are code edits, never CMS entries.
    for (const collection of ["pages", "theme", "code"]) {
      expect(() => sanitizeEmdashAgentCall("content_create", { collection, data: {} })).toThrow(/not a CMS collection/);
      expect(() => sanitizeEmdashAgentCall("content_update", { collection, id: "x", data: {} })).toThrow(/not a CMS collection/);
    }
    expect(() => sanitizeEmdashAgentCall("content_list", { collection: "products", limit: 100 })).not.toThrow();

    expect(sanitizeEmdashAgentCall("content_create", { collection: "products", data: { title: "Home" }, status: "draft", publishedAt: null })).toEqual({
      collection: "products",
      data: { title: "Home" },
      status: "draft",
    });
    // Omitting status on a create must still stage a draft revision (EmDash creates a
    // revision-less entry otherwise, which cannot be held or published).
    expect(sanitizeEmdashAgentCall("content_create", { collection: "products", data: { title: "Home" } })).toEqual({
      collection: "products",
      data: { title: "Home" },
      status: "draft",
    });
    expect(sanitizeEmdashAgentCall("content_update", { collection: "products", id: "p", data: { title: "Home" }, status: "draft" })).toEqual({
      collection: "products",
      id: "p",
      data: { title: "Home" },
    });
    // A read or a menu call is untouched.
    const read = { collection: "products", limit: 100 };
    expect(sanitizeEmdashAgentCall("content_list", read)).toBe(read);
  });
});

describe("the superincompetence /chat scenario", () => {
  it("refuses the published status, holds the draft as one pending change, and publishes only on approval", async () => {
    const { database, sqlite } = world();
    state.views.set("products/page-chat", {
      live: null,
      draft: { title: "Reasoning, allegedly", summary: "The chat product." },
      liveRevision: null,
      // EmDash's content_create leaves a never-published draft without a staged revision.
      draftRevision: null,
      rev: "rev-token-chat",
      title: "Reasoning, allegedly",
    });
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('asked', 'site-a', 'user', 'Add a new page at /chat.', 'owner', ?)")
      .run(new Date().toISOString());

    const { webmasterTurn } = await import("@/lib/webmaster");
    await webmasterTurn(database, site, "Add a new page at /chat.", "owner", "asked");

    // The status-published call never reached the site; the corrected draft call did, with status draft.
    expect(state.forbidden).toEqual([]);
    const creates = state.mcpCalls.filter((call) => call.name === "content_create");
    expect(creates).toHaveLength(1);
    expect(creates[0]!.args).toMatchObject({ collection: "products", status: "draft" });
    expect("publishedAt" in creates[0]!.args).toBe(false);
    // Nothing was live before the owner approved it.
    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_publishes").get()).toMatchObject({ n: 0 });

    const pending = sqlite.prepare("SELECT id, status, calls_json FROM pending_changes").get() as {
      id: string;
      status: string;
      calls_json: string;
    };
    expect(pending.status).toBe("pending");
    expect(JSON.parse(pending.calls_json)).toMatchObject([
      {
        tool: "publish_draft",
        args: { collection: "products", id: "page-chat" },
        expect: { live_revision: null, draft_revision: null },
      },
    ]);

    const answer = sqlite
      .prepare("SELECT body, cards_json FROM chat_messages WHERE role = 'assistant' ORDER BY rowid DESC LIMIT 1")
      .get() as { body: string; cards_json: string | null };
    expect(answer.body).toContain("The new page is at /chat");
    expect(JSON.parse(answer.cards_json ?? "[]")).toMatchObject([{ kind: "pending", id: pending.id }]);

    // The owner's approval is what publishes the exact draft she was shown.
    const { applyPending, readPending } = await import("@/lib/site-pending");
    await applyPending(database, site, pending.id, "owner");
    expect(state.published).toEqual(["products/page-chat"]);
    expect((await readPending(database, pending.id))?.status).toBe("applied");
  });
});
