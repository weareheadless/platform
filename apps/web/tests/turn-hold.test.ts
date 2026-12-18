import { beforeEach, describe, expect, it, vi } from "vitest";

import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import type { EntryView } from "@/lib/site-publish";
import { finishTurn } from "@/lib/webmaster";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * An ordinary turn on a site we host: the drafts are held for the owner, and a hold that fails is
 * still not a publish.
 *
 * The turn used to catch a failed hold as `null` and read that as "nothing was held, so publish
 * everything": a database write that failed put the owner's words on her live site before she had
 * seen them. The decision belongs to the mode the turn is in, never to the result of the hold. So
 * these tests watch the write path itself (publishEntry, the publish goLive calls), not the words
 * the turn answers with.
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

/** A database whose hold cannot be recorded: the turn must keep the drafts, not publish them. */
function refusingToHold(database: D1Database): D1Database {
  return {
    prepare(sql: string): D1PreparedStatement {
      if (!sql.includes("INSERT INTO pending_changes")) return database.prepare(sql);
      const refusing: D1PreparedStatement = {
        bind: () => refusing,
        run: async () => {
          throw new Error("D1_ERROR: the change could not be saved");
        },
        first: async () => null,
        all: async () => ({ results: [], success: true, meta: {} }),
      };
      return refusing;
    },
    batch: (statements) => database.batch(statements),
  };
}

/**
 * Refuses only the first pending-change insert: the draft hold fails, while a later fallback
 * recording only the menu calls would still succeed. The turn must not take that fallback.
 */
function refusingFirstHold(database: D1Database): D1Database {
  let refused = false;
  return {
    prepare(sql: string): D1PreparedStatement {
      if (!sql.includes("INSERT INTO pending_changes") || refused) return database.prepare(sql);
      refused = true;
      const refusing: D1PreparedStatement = {
        bind: () => refusing,
        run: async () => {
          throw new Error("D1_ERROR: the change could not be saved");
        },
        first: async () => null,
        all: async () => ({ results: [], success: true, meta: {} }),
      };
      return refusing;
    },
    batch: (statements) => database.batch(statements),
  };
}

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
  it("changes nothing live when the hold fails, and says to ask again", async () => {
    const { database, sqlite, turn } = world();

    await finishTurn(refusingToHold(database), site, {} as never, turn, "I shortened the headline.", "owner", Promise.resolve(null), "asked");

    // The write path itself: not one entry was published.
    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    // The owner is told the change is kept but not shown, and that asking again is the retry.
    expect(answer(sqlite)?.body).toMatch(/Ask me again/);
    expect(answer(sqlite)?.body).toMatch(/not on your site yet/);
  });

  it("records neither change when the draft hold fails while a menu write was also held", async () => {
    const { database, sqlite, turn } = world();
    (turn as unknown as { holds: unknown[] }).holds.push({
      tool: "menu_set_items",
      args: { name: "primary", items: [{ label: "Home", type: "custom", customUrl: "/" }] },
      swaps: [],
      edits: [{ label: "Menu item 3", before: "new", after: "Shop" }],
      expect: {
        items: [
          { label: "Home", type: "custom", customUrl: "/", parentIndex: null },
          { label: "About", type: "custom", customUrl: "/about", parentIndex: null },
        ],
      },
    });

    await finishTurn(refusingFirstHold(database), site, {} as never, turn, "I shortened the headline and added a Shop link.", "owner", Promise.resolve(null), "asked");

    // Neither a draft publish nor a menu-only pending change happened.
    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    // The owner is told nothing was prepared and that asking again is the retry.
    expect(answer(sqlite)?.body).toMatch(/Nothing was prepared/);
    expect(answer(sqlite)?.body).toMatch(/menu change wasn't prepared either/);
    expect(answer(sqlite)?.body).toMatch(/Ask me again/);
  });

  it("fails loudly when a touched entry is already live before approval", async () => {
    // An entry already live has no draft waiting: the status bypass that leaked a page. It must
    // not be skipped as "nothing to approve" — the hold fails loudly and records no change.
    state.views.set("pages/home", { ...page, draftRevision: "rev-1", draft: page.live });
    const { database, sqlite, turn } = world();

    await finishTurn(database, site, {} as never, turn, "I left the page as it was.", "owner", Promise.resolve(null), "asked");

    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    // The reply is kept and the owner is told plainly that the change was already live.
    expect(answer(sqlite)?.body).toMatch(/I left the page as it was\./);
    expect(answer(sqlite)?.body).toMatch(/already on your site before you approved it/);
    expect(answer(sqlite)?.cards_json).toBeNull();
  });

  it("is a no-op when the turn touched nothing", async () => {
    const { database, sqlite, turn } = world([]);

    await finishTurn(database, site, {} as never, turn, "Nothing needed changing.", "owner", Promise.resolve(null), "asked");

    expect(state.published).toEqual([]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toMatchObject({ n: 0 });
    expect(answer(sqlite)?.body).toBe("Nothing needed changing.");
  });

  it("holds a change it could prepare, and shows it as the card the owner approves", async () => {
    const { database, sqlite, turn } = world();

    await finishTurn(database, site, {} as never, turn, "I shortened the headline.", "owner", Promise.resolve(null), "asked");

    expect(state.published).toEqual([]);
    const pending = sqlite.prepare("SELECT id, status, calls_json FROM pending_changes").get() as { id: string; status: string; calls_json: string };
    expect(pending.status).toBe("pending");
    expect(JSON.parse(pending.calls_json)).toMatchObject([{ tool: "publish_draft", expect: { live_revision: "rev-1", draft_revision: "rev-2" } }]);
    const cards = JSON.parse(answer(sqlite)?.cards_json ?? "[]") as { kind?: string; id?: string }[];
    expect(cards).toMatchObject([{ kind: "pending", id: pending.id }]);
  });

  it("holds the first build too: no opt-out, and one pending change to approve", async () => {
    const { database, sqlite, turn } = world();

    await finishTurn(database, site, {} as never, turn, "Your site is up.", "owner", Promise.resolve(null), "asked");

    // Nothing went live and no direct publish happened: the first build is held like any turn.
    expect(state.published).toEqual([]);
    const pending = sqlite.prepare("SELECT id, status, calls_json FROM pending_changes").get() as { id: string; status: string; calls_json: string };
    expect(pending.status).toBe("pending");
    expect(JSON.parse(pending.calls_json)).toMatchObject([
      { tool: "publish_draft", args: { collection: "pages", id: "home" }, expect: { live_revision: "rev-1", draft_revision: "rev-2" } },
    ]);
    const cards = JSON.parse(answer(sqlite)?.cards_json ?? "[]") as { kind?: string; id?: string }[];
    expect(cards).toMatchObject([{ kind: "pending", id: pending.id }]);
  });
});
