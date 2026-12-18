import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryView } from "@/lib/site-publish";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The first build holds its whole result as ONE pending change for the owner.
 *
 * It used to write the theme, menus, pages, products and questions straight onto the live site
 * and delete the template's sample entries as it went. Every agent turn now holds (there is no
 * opt-out): the first build's content writes are drafts, its menu writes are held calls, it
 * deletes nothing live, and approving the one recorded change publishes exactly those drafts and
 * applies those menus. Nothing is live before that approval.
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
  "settings_update",
  "schema_list_block_types",
  "schema_get_block_type",
];

const state = vi.hoisted(() => ({
  mcpCalls: [] as { name: string; args: Record<string, unknown> }[],
  siteApiCalls: [] as { method: string; path: string }[],
  forbiddenMcp: [] as string[],
  published: [] as string[],
  views: new Map<string, EntryView>(),
}));

const mcpText = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const currentMenu = {
  name: "primary",
  label: "Primary",
  items: [{ id: "item-home", label: "Home", type: "custom", customUrl: "/", sortOrder: 0, parentId: null }],
};

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: {}, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "fixture", y: "fixture", d: "fixture" }),
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (_siteId: string, _jwk: unknown, path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    state.siteApiCalls.push({ method, path });
    if (path === "/_emdash/api/settings" && method === "POST") return {};
    throw new Error(`unexpected siteApi ${method} ${path}`);
  },
}));

vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  siteMcpToken: async () => "fixture-token",
}));

vi.mock("@/lib/snapshots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/snapshots")>()),
  takeSnapshot: async () => ({ snapshotId: "snap-template" }),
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
    if (name === "content_list") {
      if (args.collection === "pages") {
        return mcpText({ items: [{ id: "page-home", slug: "home", title: "Home", data: { title: "Home" } }] });
      }
      return mcpText({ items: [] });
    }
    if (name === "content_get") {
      if (args.collection === "pages") {
        return mcpText({
          item: {
            id: "page-home",
            slug: "home",
            data: { title: "Home", content: [{ _key: "hero", _type: "hero", _version: 1, heading: "Bread worth getting up for" }] },
          },
          _rev: "rev-page",
        });
      }
      if (args.collection === "theme") return mcpText({ item: { id: "site", data: { title: "Site theme", brand_color: "" } }, _rev: "rev-theme" });
      if (args.collection === "code") return mcpText({ item: { id: "site", data: {} }, _rev: "rev-code" });
      return mcpText({ item: { id: args.id, data: {} }, _rev: "rev-other" });
    }
    if (name === "menu_list") return mcpText([{ name: "primary" }]);
    if (name === "menu_get") return mcpText(currentMenu);
    if (name === "settings_get") return mcpText({ title: "Site", tagline: "Sample tagline" });
    if (name === "schema_list_block_types") return mcpText({ items: [] });
    if (name === "content_update") {
      return mcpText({ item: { id: args.id ?? "site", status: "draft", data: args.data }, _rev: "rev-updated" });
    }
    if (name === "content_create") {
      if (args.status === "published") state.forbiddenMcp.push("content_create:published");
      return mcpText({ item: { id: "product-new", status: "draft", data: args.data }, _rev: "rev-created" });
    }
    if (["content_publish", "content_unpublish", "menu_set_items", "menu_update", "settings_update"].includes(name)) {
      state.forbiddenMcp.push(name);
      return { isError: true, content: [{ type: "text", text: `${name} should not be reached by the first build` }] };
    }
    return mcpText({});
  },
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => async (body: { messages?: { role?: string; content?: unknown }[] }) => {
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === "system")?.content ?? "");
    const user = messages
      .filter((message) => message.role === "user")
      .map((message) => String(message.content ?? ""))
      .join("\n");
    const hasTool = messages.some((message) => message.role === "tool");
    const final = (content: string) => ({
      message: { role: "assistant" as const, content, tool_calls: [] },
      usage: null,
      provider: "fixture",
      model: "fixture",
    });
    const tool = (id: string, name: string, args: Record<string, unknown>) => ({
      message: {
        role: "assistant" as const,
        content: null,
        tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
      },
      usage: null,
      provider: "fixture",
      model: "fixture",
    });
    if (system.includes("Your part is planning the pages")) {
      if (hasTool) return final("Planned the page.");
      return tool("plan-1", "assign_pages", {
        voice: "Warm, plain English.",
        pages: [{ id: "page-home", brief: "Rewrite the home page for the bakery." }],
      });
    }
    if (system.includes("Your part is the look and the menus")) {
      if (hasTool) return final("Set the look and the menus.");
      return {
        message: {
          role: "assistant" as const,
          content: null,
          tool_calls: [
            {
              id: "look-1",
              type: "function",
              function: {
                name: "content_update",
                arguments: JSON.stringify({ collection: "theme", id: "site", data: { title: "Site theme", brand_color: "#123456" } }),
              },
            },
            {
              id: "look-2",
              type: "function",
              function: { name: "menu_update", arguments: JSON.stringify({ name: "primary", label: "Shop" }) },
            },
            {
              id: "look-3",
              type: "function",
              function: {
                name: "menu_set_items",
                arguments: JSON.stringify({
                  name: "primary",
                  items: [
                    { label: "Home", type: "custom", customUrl: "/" },
                    { label: "Shop", type: "custom", customUrl: "/products" },
                  ],
                }),
              },
            },
          ],
        },
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    if (system.includes("Your part is its content collections")) {
      if (hasTool) return final("Created the product.");
      return tool("cat-1", "content_create", {
        collection: "products",
        data: { title: "Sourdough loaf", summary: "Baked on Linden Street.", price: "$8" },
      });
    }
    if (system.includes("Write the message the owner reads now")) {
      return final("Your new site is ready for you to look at and approve.");
    }
    if (user.includes("Your page: home")) {
      if (hasTool) return final("Rewrote the home page.");
      return tool("write-1", "content_update", {
        collection: "pages",
        id: "page-home",
        data: {
          title: "Home",
          content: [{ _key: "hero", _type: "hero", _version: 1, heading: "Bread worth getting up for" }],
        },
      });
    }
    return final("Done.");
  },
}));

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, brief, design) VALUES ('site-a', 'tenant-a', 'Linden Bakery', 'https://fixture.invalid', 'ready', 'emdash', 'A neighbourhood bakery on Linden Street.', NULL)",
    )
    .run();
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('other-site', 'tenant-a', 'https://other.invalid', 'ready', 'emdash')")
    .run();
  state.mcpCalls.length = 0;
  state.siteApiCalls.length = 0;
  state.forbiddenMcp.length = 0;
  state.published.length = 0;
  state.views.clear();
  return { database, sqlite };
}

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Linden Bakery",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "emdash",
  brief: "A neighbourhood bakery on Linden Street.",
  brief_used_at: null,
  design: null,
  code_repo: null,
} as never;

beforeEach(() => {
  world();
});

describe("the first build", () => {
  it("makes drafts and held menus only, one pending change, and publishes only when the owner approves", async () => {
    const { database, sqlite } = world();
    state.views.set("theme/site", {
      live: { title: "Site theme", brand_color: "" },
      draft: { title: "Site theme", brand_color: "#123456" },
      liveRevision: "live-theme",
      draftRevision: "draft-theme",
      rev: "rev-theme",
      title: "Site theme",
    });
    state.views.set("pages/page-home", {
      live: { title: "Home", content: [{ _key: "hero", heading: "Bread worth" }] },
      draft: { title: "Home", content: [{ _key: "hero", heading: "Bread worth getting up for" }] },
      liveRevision: "live-home",
      draftRevision: "draft-home",
      rev: "rev-page",
      title: "Home",
    });
    state.views.set("products/product-new", {
      live: null,
      draft: { title: "Sourdough loaf", summary: "Baked on Linden Street.", price: "$8" },
      liveRevision: null,
      // A newly created EmDash entry has no staged revision until it is published.
      draftRevision: null,
      rev: "rev-product",
      title: "Sourdough loaf",
    });

    const { firstBuildTurn } = await import("@/lib/webmaster");
    await firstBuildTurn(database, site, "A neighbourhood bakery on Linden Street.", "owner");

    // No direct publish, delete, menu write or settings write reached the site.
    expect(state.forbiddenMcp).toEqual([]);
    expect(state.published).toEqual([]);
    expect(state.siteApiCalls).toEqual([{ method: "POST", path: "/_emdash/api/settings" }]);
    expect(state.mcpCalls.some((call) => call.name === "settings_update")).toBe(false);
    expect(state.mcpCalls.some((call) => call.name === "menu_set_items" || call.name === "menu_update")).toBe(false);
    for (const call of state.mcpCalls.filter((entry) => entry.name === "content_create")) {
      expect(call.args.status).toBe("draft");
      expect("publishedAt" in call.args).toBe(false);
    }
    for (const call of state.mcpCalls.filter((entry) => entry.name === "content_update")) {
      expect("status" in call.args).toBe(false);
      expect("publishedAt" in call.args).toBe(false);
    }
    // The writers really wrote drafts through the connector.
    expect(state.mcpCalls.filter((call) => call.name === "content_update").map((call) => call.args.collection).sort()).toEqual(["pages", "theme"]);
    expect(state.mcpCalls.filter((call) => call.name === "content_create").map((call) => call.args.collection)).toEqual(["products"]);

    // Exactly one pending change holds every draft and both menu writes.
    const pending = sqlite.prepare("SELECT id, status, calls_json FROM pending_changes").all() as {
      id: string;
      status: string;
      calls_json: string;
    }[];
    expect(pending).toHaveLength(1);
    expect(pending[0]!.status).toBe("pending");
    const calls = JSON.parse(pending[0]!.calls_json) as { tool: string; args: Record<string, unknown>; expect?: Record<string, unknown> }[];
    const publishes = calls.filter((call) => call.tool === "publish_draft");
    expect(publishes.map((call) => `${String(call.args.collection)}/${String(call.args.id)}`).sort()).toEqual([
      "pages/page-home",
      "products/product-new",
      "theme/site",
    ]);
    expect(publishes.find((call) => call.args.collection === "theme" && call.args.id === "site")?.expect).toEqual({
      live_revision: "live-theme",
      draft_revision: "draft-theme",
    });
    expect(publishes.find((call) => call.args.id === "product-new")?.expect).toEqual({ live_revision: null, draft_revision: null });
    expect(calls.filter((call) => call.tool === "menu_update")).toMatchObject([{ args: { name: "primary", label: "Shop" }, expect: { label: "Primary" } }]);
    expect(calls.filter((call) => call.tool === "menu_set_items")).toHaveLength(1);
    expect(calls.filter((call) => call.tool === "menu_set_items")[0]!.expect).toEqual({
      items: [
        {
          label: "Home",
          type: "custom",
          customUrl: "/",
          referenceCollection: null,
          referenceId: null,
          titleAttr: null,
          target: null,
          cssClasses: null,
          parentIndex: null,
        },
      ],
    });

    // The owner's approval is what publishes the drafts and applies the menus.
    const { applyPending, readPending } = await import("@/lib/site-pending");
    const appliedMenus: { tool: string; args: Record<string, unknown> }[] = [];
    const menus = {
      read: async () => currentMenu,
      apply: async (_database: unknown, _site: unknown, tool: string, args: Record<string, unknown>) => {
        appliedMenus.push({ tool, args });
      },
    };
    await applyPending(database, site, pending[0]!.id, "owner", undefined, menus as never);

    expect(state.published.sort()).toEqual(["pages/page-home", "products/product-new", "theme/site"]);
    expect(appliedMenus.map((call) => call.tool).sort()).toEqual(["menu_set_items", "menu_update"]);
    expect((await readPending(database, pending[0]!.id))?.status).toBe("applied");
    // Approval replays through the draft gateway and menu gateway; the assistant's loop still
    // never sent a direct menu write or publish.
    expect(state.forbiddenMcp).toEqual([]);
  });
});
