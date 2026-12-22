import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryView } from "@/lib/site-publish";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Menus are the site's code (SITE-STANDARD rules 1 and 2): a chat turn's menu write is refused,
 * never sent to the site and never held for an approval press. A menu change already held before
 * that can still be refused at approval once the menu moved.
 *
 * These tests drive `webmasterTurn`, the entry point the chat uses, with a recording connector,
 * so the write path itself is what fails — not a hand-called connector or a hand-built turn.
 */

const state = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  unreadableMenu: false,
  mixed: false,
  published: [] as string[],
  view: null as EntryView | null,
}));

const pageView: EntryView = {
  live: { title: "Homes by the sea", content: [{ heading: "Find your place in the sun" }] },
  draft: { title: "Homes by the sea", content: [{ heading: "Find your place" }] },
  liveRevision: "rev-1",
  draftRevision: "rev-2",
  rev: "rev-token-home",
  title: "Home",
};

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

vi.mock("@/lib/site-publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-publish")>()),
  readEntryView: async (): Promise<EntryView> => {
    if (!state.view) throw new Error("that entry could not be read");
    return state.view;
  },
  // The live write itself: one call here is one entry the site now serves.
  publishEntry: async (_database: unknown, _site: unknown, collection: string, id: string) => {
    state.published.push(`${collection}/${id}`);
    return "publish-row";
  },
  discardDraft: async () => undefined,
}));

vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  llmSession: async () => async (body: { messages?: { role?: string }[] }) => {
    // One menu call (or a mixed draft + menu call), then the model's own words.
    if ((body.messages ?? []).some((message) => message.role === "tool")) {
      return {
        message: {
          content: state.mixed
            ? "I updated the page and added a Shop link to the top menu."
            : "I added a Shop link to the top menu.",
          tool_calls: [],
        },
        usage: null,
        provider: "fixture",
        model: "fixture",
      };
    }
    if (state.mixed) {
      return {
        message: {
          content: null,
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: {
                name: "content_update",
                arguments: JSON.stringify({ collection: "pages", id: "home", data: { title: "Homes by the sea" } }),
              },
            },
            {
              id: "call-2",
              type: "function",
              function: { name: "menu_set_items", arguments: JSON.stringify({ name: "primary", items: nextMenuItems }) },
            },
          ],
        },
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
      if (name === "content_update") {
        return JSON.stringify({
          item: { id: String(args.id ?? "home"), status: "draft", data: args.data ?? {} },
          _rev: "rev-2",
        });
      }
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
  state.mixed = false;
  state.published.length = 0;
  state.view = pageView;
});

describe("a menu write from an ordinary chat turn", () => {
  it("is refused: nothing reaches the site and nothing is held", async () => {
    const { database } = world();
    const { webmasterTurn } = await import("@/lib/webmaster");
    const { latestPending } = await import("@/lib/site-pending");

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

describe("one turn with both a draft edit and a menu write", () => {
  it("keeps the draft edit as a draft, refuses the menu write, and holds nothing", async () => {
    const { database } = world();
    const { webmasterTurn } = await import("@/lib/webmaster");
    const { latestPending } = await import("@/lib/site-pending");
    state.mixed = true;

    await webmasterTurn(database, site, "Shorten the headline and add a Shop link.", "owner");

    expect(state.calls.some((call) => call.name === "content_update")).toBe(true);
    expect(state.calls.filter((call) => call.name === "menu_set_items" || call.name === "menu_update")).toEqual([]);
    expect(state.published).toEqual([]);
    expect(await latestPending(database, "site-a")).toBeNull();
  });
});
