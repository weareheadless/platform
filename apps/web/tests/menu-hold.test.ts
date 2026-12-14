import { beforeEach, describe, expect, it, vi } from "vitest";

import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * An ordinary chat turn that changes a menu is a held change, not a live write.
 *
 * The turn used to reach the site's connector directly for `menu_set_items`/`menu_update`:
 * both were in `WEBMASTER_TOOLS` but neither was held, so a chat turn changed the owner's
 * navigation before she had seen it while the equivalent page edit waited for approval.
 *
 * These tests drive `webmasterTurn`, the entry point the chat uses, with a recording connector,
 * so the write path itself is what fails — not a hand-called connector or a hand-built turn.
 */

const state = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  unreadableMenu: false,
}));

const currentMenu = {
  id: "menu-1",
  name: "primary",
  label: "Main",
  items: [
    { id: "item-1", label: "Home", type: "custom", customUrl: "/", sortOrder: 0, parentId: null },
    { id: "item-2", label: "About", type: "custom", customUrl: "/about", sortOrder: 1, parentId: null },
  ],
};

const nextMenuItems = [
  { label: "Home", type: "custom", customUrl: "/" },
  { label: "About", type: "custom", customUrl: "/about" },
  { label: "Shop", type: "custom", customUrl: "/products" },
];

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
  takeSnapshot: async () => ({ snapshotId: null }),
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

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => async (body: { messages?: { role?: string }[] }) => {
    // One menu call, then the model's own words. No other tool is needed for the change.
    if ((body.messages ?? []).some((message) => message.role === "tool")) {
      return {
        message: { content: "I added a Shop link to the top menu.", tool_calls: [] },
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    return {
      message: {
        content: null,
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "menu_set_items", arguments: JSON.stringify({ name: "primary", items: nextMenuItems }) },
          },
        ],
      },
      usage: null,
      provider: "fixture",
      model: "fixture",
    };
  },
}));

vi.mock("@/lib/site-connector", () => ({
  connectorFor: async () => ({
    provider: "emdash",
    capabilities: {},
    tools: [],
    readOnly: new Set<string>(),
    call: async (name: string, args: Record<string, unknown>) => {
      state.calls.push({ name, args });
      if (name === "menu_list") return JSON.stringify([{ name: "primary", label: "Main" }]);
      if (name === "menu_get") {
        if (state.unreadableMenu) throw new Error("the menu did not answer");
        return JSON.stringify(currentMenu);
      }
      if (name === "menu_set_items" || name === "menu_update") return JSON.stringify({ ok: true });
      return JSON.stringify({ items: [], count: 0 });
    },
    pages: async () => [],
    page: async () => ({ url: "", status: 200, title: "", description: null, text: "", jsonLd: 0 }),
    note: "",
  }),
}));

const siteRow = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "emdash", design: null };

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, design) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash', NULL)")
    .run();
  return { database, sqlite };
}

const site = siteRow as never;

beforeEach(() => {
  state.calls.length = 0;
  state.unreadableMenu = false;
});

describe("a menu write from an ordinary chat turn", () => {
  it("is held, and the owner's approval is what performs it", async () => {
    const { database } = world();
    const { webmasterTurn } = await import("@/lib/webmaster");
    const { applyPending, describeCalls, readPending } = await import("@/lib/site-pending");
    const { latestPending } = await import("@/lib/site-pending");
    const { readChange } = await import("@/lib/change-view");

    await webmasterTurn(database, site, "Add a Shop link to the top menu.", "owner");

    // The site's own connector never received the write; only the read that prepared it.
    expect(state.calls.filter((call) => call.name === "menu_set_items" || call.name === "menu_update")).toEqual([]);
    expect(state.calls.some((call) => call.name === "menu_get")).toBe(true);

    const pending = await latestPending(database, "site-a");
    expect(pending).not.toBeNull();
    expect(pending?.status).toBe("pending");
    expect(pending?.calls).toMatchObject([
      {
        tool: "menu_set_items",
        args: { name: "primary" },
        expect: {
          items: [
            { label: "Home", type: "custom", customUrl: "/", parentIndex: null },
            { label: "About", type: "custom", customUrl: "/about", parentIndex: null },
          ],
        },
      },
    ]);

    // The result names the menu and the item it would add, before anything is live.
    expect(describeCalls(pending!.calls)).toContain("primary");
    expect(describeCalls(pending!.calls)).toContain("Shop");
    const shown = await readChange(database, pending!.id);
    expect(shown?.edits).toContainEqual(expect.objectContaining({ after: "Shop" }));

    // The owner approves it: the menu call is replayed, in order, against a menu that still
    // matches what she was shown.
    const applied: { tool: string; args: Record<string, unknown> }[] = [];
    const menus = {
      read: async () => currentMenu,
      apply: async (_database: unknown, _site: unknown, tool: string, args: Record<string, unknown>) => {
        applied.push({ tool, args });
      },
    };
    await applyPending(database, site, pending!.id, "owner", undefined, menus as never);

    expect(state.calls.filter((call) => call.name === "menu_set_items")).toEqual([]);
    expect(applied).toMatchObject([{ tool: "menu_set_items", args: { name: "primary" } }]);
    expect((await readPending(database, pending!.id))?.status).toBe("applied");
  });

  it("refuses before the site is written when the menu cannot be read", async () => {
    const { database } = world();
    const { webmasterTurn } = await import("@/lib/webmaster");
    const { latestPending } = await import("@/lib/site-pending");
    state.unreadableMenu = true;

    await webmasterTurn(database, site, "Add a Shop link to the top menu.", "owner");

    expect(state.calls.filter((call) => call.name === "menu_set_items" || call.name === "menu_update")).toEqual([]);
    expect(await latestPending(database, "site-a")).toBeNull();
  });

  it("refuses to apply a held menu change once the menu moved", async () => {
    const { database } = world();
    const { applyPending, createPending, menuStateForWrite, readPending } = await import("@/lib/site-pending");

    const change = await createPending(
      database,
      site,
      "a new Shop link",
      [
        {
          tool: "menu_set_items",
          args: { name: "primary", items: nextMenuItems },
          swaps: [],
          expect: menuStateForWrite("menu_set_items", currentMenu),
        },
      ],
      "owner",
    );

    const menus = {
      read: async () => ({
        ...currentMenu,
        items: [{ ...currentMenu.items[0], label: "Start" }, currentMenu.items[1]],
      }),
      apply: async () => {
        throw new Error("the write must not be sent");
      },
    };
    await expect(applyPending(database, site, change.id, "owner", undefined, menus as never)).rejects.toThrow(
      /changed since this was prepared/,
    );
    expect((await readPending(database, change.id))?.status).toBe("stale");
    expect(state.calls.filter((call) => call.name === "menu_set_items")).toEqual([]);
  });
});
