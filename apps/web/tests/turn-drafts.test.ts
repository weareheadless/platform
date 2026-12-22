import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntryView } from "@/lib/site-publish";
import { finishTurn } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * An ordinary turn on a site we host leaves its writes as CMS drafts the owner publishes in
 * Content (ARCHITECTURE rule 8).
 *
 * Turns used to hold their drafts as a pending change for an approval press. Now nothing is held
 * and nothing is published by the turn: these watch the write path itself (publishEntry), the
 * pending_changes table, and the card the owner is shown.
 */

const state = vi.hoisted(() => ({ published: [] as string[], views: new Map<string, EntryView | Error>() }));

// A Worker context that only collects background work: nothing here runs in a Worker.
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: {}, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  // A card reads an entry; no site is reachable from a test, so it answers the fixture's own shape.
  siteApi: async (_siteId: string, _jwk: unknown, path: string) => ({
    item: { id: decodeURIComponent(path.split("/").at(-1) ?? "entry"), status: "published", data: { title: "Home" } },
  }),
}));

vi.mock("@/lib/site-publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-publish")>()),
  readEntryView: async (_site: unknown, collection: string, id: string): Promise<EntryView> => {
    const view = state.views.get(`${collection}/${id}`);
    if (!view || view instanceof Error) throw view ?? new Error("that entry could not be read");
    return view;
  },
  // The live write itself: one call here is one entry the site now serves.
  publishEntry: async (_database: unknown, _site: unknown, collection: string, id: string) => {
    state.published.push(`${collection}/${id}`);
    return "publish-row";
  },
  discardDraft: async () => undefined,
}));

const siteRow = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "emdash" };

function world(touched: { collection: string; id: string }[] = [{ collection: "pages", id: "home" }]) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash')")
    .run();
  sqlite
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('asked', 'site-a', 'user', 'Make the headline shorter.', 'owner', '2026-12-13T10:00:00Z')")
    .run();
  // Only what finishTurn reads of a turn: the entries it touched and its own bookkeeping.
  const turn = {
    database,
    site: siteRow,
    token: "",
    complete: null,
    runPhoto: null,
    deadline: Date.now() + 60_000,
    usedPhotos: new Set<string>(),
    touched: new Map(touched.map((entry) => [`${entry.collection}:${entry.id}`, entry])),
    live: new Set<string>(),
    connector: { provider: "emdash" },
    proposals: new Set<string>(),
    writes: new Set<string>(),
    holds: [],
  } as never;
  return { database, sqlite, turn };
}

const page: EntryView = {
  live: { title: "Homes by the sea", content: [{ heading: "Find your place in the sun" }] },
  draft: { title: "Homes by the sea", content: [{ heading: "Find your place" }] },
  liveRevision: "rev-1",
  draftRevision: "rev-2",
  rev: "rev-token-home",
  title: "Home",
};

type Message = { body: string; cards_json: string | null; snapshot_id: string | null };

function answer(sqlite: ReturnType<typeof testDatabase>["sqlite"]): Message | undefined {
  return sqlite.prepare("SELECT body, cards_json, snapshot_id FROM chat_messages WHERE role = 'assistant' ORDER BY rowid DESC LIMIT 1").get() as
    | Message
    | undefined;
}

const site = siteRow as never;

beforeEach(() => {
  state.published.length = 0;
  state.views.clear();
  state.views.set("pages/home", page);
});

describe("an ordinary turn on a site we host", () => {
  it("leaves its edit as a draft: no publish, no pending change, a card that opens Content", async () => {
    const { database, sqlite, turn } = world();

    await finishTurn(database, site, {} as never, turn, "I shortened the headline.", "owner", Promise.resolve("snapshot-1"), "asked");

    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    const message = answer(sqlite);
    expect(message?.body).toBe("I shortened the headline.");
    // Nothing went live, so there is no Undo point for this turn.
    expect(message?.snapshot_id).toBeNull();
    const cards = JSON.parse(message?.cards_json ?? "[]") as { kind?: string; id?: string; href?: string }[];
    expect(cards).toMatchObject([{ kind: "draft", id: "home", href: "/c/tenant-a/site/site-a/cms" }]);
  });

  it("does the same on a first build: drafts only, nothing to approve", async () => {
    const { database, sqlite, turn } = world([
      { collection: "pages", id: "home" },
      { collection: "pages", id: "about" },
    ]);

    await finishTurn(database, site, {} as never, turn, "Your site is drafted.", "owner", Promise.resolve(null), "asked");

    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    const cards = JSON.parse(answer(sqlite)?.cards_json ?? "[]") as { kind?: string }[];
    expect(cards.map((card) => card.kind)).toEqual(["draft", "draft"]);
  });

  it("is a no-op when the turn touched nothing", async () => {
    const { database, sqlite, turn } = world([]);

    await finishTurn(database, site, {} as never, turn, "Nothing needed changing.", "owner", Promise.resolve(null), "asked");

    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    expect(answer(sqlite)?.body).toBe("Nothing needed changing.");
  });
});
