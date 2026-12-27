import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The lead window: a message the site received in the last day must be delivered even when it
 * is not on the first page of the site's own submission list.
 *
 * The engine's list
 * route (EmDash `contentListQuery` / `ContentRepository.findMany`) orders by `createdAt` desc
 * with `id` as the tie-break, defaults to 50, accepts 1..100, and answers the next page through
 * `nextCursor`. Recovery must follow that cursor after skipping known deliveries.
 *
 * This fixture is the shipped sweep, the repository's migrations and the engine's real list
 * shape: only the network is mocked, faithfully to that route (ordering, limit clamp, cursor,
 * `items`/`total`/`nextCursor`), and `readPreviews` is deliberately not injected.
 */

type Item = { id: string; createdAt: string; data: Record<string, unknown> };

const state = vi.hoisted(() => ({
  items: new Map<string, Item[]>(),
  /** Requests made by the real sweep. */
  lists: [] as string[],
  /** Sites whose cursor page fails; the first page still answers. */
  failCursor: new Set<string>(),
}));

vi.mock("@/lib/env", () => ({
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }),
  setting: async () => undefined,
}));

/** The engine's list route, as it answers: page one only unless a cursor is asked for. */
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (siteId: string, _key: unknown, path: string) => {
    const url = new URL(path, "https://site.example");
    const stored = state.items.get(siteId) ?? [];
    const clean = url.pathname;
    if (clean.endsWith("/submissions")) {
      state.lists.push(path);
      if (url.searchParams.get("cursor") && state.failCursor.has(siteId)) throw new Error("cursor page unavailable");
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 100);
      // ORDER BY created_at DESC, id DESC — the repository's default order.
      const sorted = [...stored].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1
          : a.id < b.id ? 1 : a.id > b.id ? -1 : 0,
      );
      const cursor = url.searchParams.get("cursor");
      const after = cursor
        ? sorted.filter((row) => {
            const at = JSON.parse(Buffer.from(cursor, "base64").toString("utf8")) as { createdAt: string; id: string };
            return row.createdAt < at.createdAt || (row.createdAt === at.createdAt && row.id < at.id);
          })
        : sorted;
      const items = after.slice(0, limit);
      const last = items.at(-1);
      return {
        items,
        total: stored.length,
        ...(after.length > limit && last
          ? { nextCursor: Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString("base64") }
          : {}),
      };
    }
    const id = decodeURIComponent(clean.slice(clean.lastIndexOf("/") + 1));
    return { item: stored.find((row) => row.id === id) };
  },
}));

import type { MailMessage } from "@/lib/hub/abilities";
import { DEFAULT_DEPS } from "@/lib/hub/events";
import { sweepHubDeliveries } from "@/lib/hub/sweep";
import { testDatabase } from "./fixtures/fake-d1";

const OWNER = "owner@example.com";
const NOW = Date.parse("2026-12-26T12:00:00Z");
const MINUTE = 60_000;
/** The second-precision UTC shape the tables store. */
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** One message the site stored, timestamped on its own clock as the booking page does. */
function store(siteId: string, id: string, at: number): void {
  const list = state.items.get(siteId) ?? [];
  list.push({
    id,
    createdAt: iso(at),
    data: {
      received_at: iso(at),
      form: "contact",
      page: "/contact",
      name: "Ada",
      email: "ada@example.com",
      message: "Please call me back.",
      fields: "{}",
    },
  });
  state.items.set(siteId, list);
}

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

function seedSite(sqlite: Sqlite, siteId: string, customerId = "tenant-a", name = "Fixture Bakery"): void {
  sqlite.prepare("INSERT OR IGNORE INTO customers (id, name) VALUES (?, ?)").run(customerId, name);
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(siteId, customerId, name, `https://${siteId}.example`);
}

/** The owner notifications this site has, in delivery order. */
function ownerRuns(sqlite: Sqlite, siteId: string): Array<{ ref: string; status: string }> {
  return sqlite
    .prepare("SELECT ref, status FROM hub_runs WHERE site_id = ? AND ability = 'mail.deliver' ORDER BY updated_at ASC, id ASC")
    .all(siteId) as Array<{ ref: string; status: string }>;
}

function recoveryDeps(mail: MailMessage[], delivered?: string[]) {
  let ref = "";
  return {
    ...DEFAULT_DEPS,
    readSubmission: async (siteId: string, id: string) => {
      ref = id;
      return DEFAULT_DEPS.readSubmission(siteId, id);
    },
    ownerEmails: async () => [OWNER],
    safeRecipients: async (_siteId: string, recipients: string[]) => recipients,
    deliver: async (message: MailMessage) => {
      mail.push(message);
      if (delivered && message.to.includes(OWNER)) delivered.push(ref);
      return { messageId: `m-${mail.length}` };
    },
  };
}

describe("the hub sweep's lead window", () => {
  beforeEach(() => {
    state.items.clear();
    state.lists.length = 0;
    state.failCursor.clear();
  });

  it("delivers a message the site received today even when it is past the list route's first page", async () => {
    const { database, sqlite } = testDatabase();
    sqlite.prepare("INSERT INTO customers (id, name) VALUES (?, ?)").run("tenant-a", "Fixture Bakery");
    sqlite
      .prepare(
        "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run("site-a", "tenant-a", "Fixture Bakery", "https://site-a.example");

    const IDs = Array.from({ length: 131 }, (_, index) => `sub-${String(index + 1).padStart(3, "0")}`);
    for (const [index, id] of IDs.entries()) store("site-a", id, NOW - (index + 3) * MINUTE);
    const oldest = IDs.at(-1)!;

    const mail: MailMessage[] = [];
    const recover = () => sweepHubDeliveries(database, NOW, {
      ...DEFAULT_DEPS,
      ownerEmails: async () => [OWNER],
      safeRecipients: async (_siteId, recipients) => recipients,
      deliver: async (message) => {
        mail.push(message);
        return { messageId: `m-${mail.length}` };
      },
    });

    const batches = [];
    for (let i = 0; i < Math.ceil(IDs.length / 5); i++) batches.push((await recover()).missing);
    expect(Math.max(...batches)).toBe(5);
    expect(state.lists.some(path => path.includes("cursor="))).toBe(true);
    expect((await recover()).missing).toBe(0);

    // The one past the first page is still a lead the owner must be told about.
    const ownerRuns = sqlite
      .prepare("SELECT ref, status FROM hub_runs WHERE site_id = ? AND ability = 'mail.deliver'")
      .all("site-a") as Array<{ ref: string; status: string }>;
    expect(ownerRuns.map((run) => run.ref)).toContain(oldest);

    expect(batches.reduce((sum, count) => sum + count, 0)).toBe(IDs.length);
    expect(mail.filter(message => message.to.includes(OWNER))).toHaveLength(IDs.length);
    expect(ownerRuns.map((run) => run.ref).sort()).toEqual([...IDs].sort());
    expect(ownerRuns.every((run) => run.status === "sent")).toBe(true);
  });

  it("delivers the oldest five of a backlog that grows past the per-visit allowance", async () => {
    const { database, sqlite } = testDatabase();
    seedSite(sqlite, "site-a");
    const first = Array.from({ length: 8 }, (_, index) => `sub-${String(index + 1).padStart(3, "0")}`);
    // sub-001 is the oldest ('received_at' sort), sub-008 the newest. All are already 2+ minutes old.
    for (const [index, id] of first.entries()) store("site-a", id, NOW - (60 - index * 2) * MINUTE);
    const mail: MailMessage[] = [];
    const delivered: string[] = [];
    const recover = () => sweepHubDeliveries(database, NOW, recoveryDeps(mail, delivered));

    // First visit: more than five eligible arrivals wait. The oldest five must go, not the newest.
    expect(await recover()).toMatchObject({ missing: 5 });
    expect(delivered).toEqual(first.slice(0, 5));

    // A second visit adds six more arrivals while the backlog remains.
    const second = Array.from({ length: 6 }, (_, index) => `sub-${String(index + 9).padStart(3, "0")}`);
    for (const [index, id] of second.entries()) store("site-a", id, NOW - (10 - index) * MINUTE);

    expect(await recover()).toMatchObject({ missing: 5 });
    // The backlog still goes first: sub-006..008, then the two oldest of the new arrivals.
    expect(delivered).toEqual([...first, ...second.slice(0, 2)]);

    expect(await recover()).toMatchObject({ missing: 4 });
    expect(await recover()).toMatchObject({ missing: 0 });
    expect(delivered).toEqual([...first, ...second]);
    expect(ownerRuns(sqlite, "site-a").map((run) => run.ref).sort()).toEqual([...first, ...second].sort());
    expect(ownerRuns(sqlite, "site-a").every((run) => run.status === "sent")).toBe(true);
  });

  it("still reaches an almost-expired oldest message that sits past the list route's first page", async () => {
    const { database, sqlite } = testDatabase();
    seedSite(sqlite, "site-a");
    const IDs = Array.from({ length: 131 }, (_, index) => `sub-${String(index + 1).padStart(3, "0")}`);
    // Page one (100 rows): 3..102 minutes old. Page two (31 rows): 3 hours to 23h55m old.
    for (const [index, id] of IDs.entries()) {
      const minutesAgo = index < 100 ? index + 3 : 180 + (index - 100) * (1255 / 30);
      store("site-a", id, NOW - minutesAgo * MINUTE);
    }
    const mail: MailMessage[] = [];
    const delivered: string[] = [];
    const recover = () => sweepHubDeliveries(database, NOW, recoveryDeps(mail, delivered));

    expect(await recover()).toMatchObject({ missing: 5 });
    expect(state.lists.some((path) => path.includes("cursor="))).toBe(true);
    // The five oldest across both pages, so the one closest to the 24h edge is not lost.
    expect(delivered).toEqual(IDs.slice(-5).reverse());

    for (let i = 0; i < 26; i++) expect((await recover()).missing).toBeLessThanOrEqual(5);
    expect((await recover()).missing).toBe(0);
    // Oldest first on every visit: the full backlog drains in received_at order.
    expect(delivered).toEqual([...IDs].reverse());
    expect(ownerRuns(sqlite, "site-a").map((run) => run.ref).sort()).toEqual([...IDs].sort());
  });

  it("delivers what the first page already found when a later page fails", async () => {
    const { database, sqlite } = testDatabase();
    seedSite(sqlite, "site-a");
    const IDs = Array.from({ length: 131 }, (_, index) => `sub-${String(index + 1).padStart(3, "0")}`);
    for (const [index, id] of IDs.entries()) {
      const minutesAgo = index < 100 ? index + 3 : 180 + (index - 100) * (1255 / 30);
      store("site-a", id, NOW - minutesAgo * MINUTE);
    }
    state.failCursor.add("site-a");

    const mail: MailMessage[] = [];
    const delivered: string[] = [];
    const result = await sweepHubDeliveries(database, NOW, recoveryDeps(mail, delivered));

    // The scan stopped on page two, but page one's recoveries are still delivered, oldest first.
    expect(result).toMatchObject({ missing: 5 });
    expect(delivered).toEqual(IDs.slice(95, 100).reverse());
    expect(ownerRuns(sqlite, "site-a").every((run) => run.status === "sent")).toBe(true);
  });

  it("serves a second site's leads in the same sweep while the first site still has a backlog", async () => {
    const { database, sqlite } = testDatabase();
    seedSite(sqlite, "site-a");
    seedSite(sqlite, "site-b", "tenant-b", "Fixture Studio");
    sqlite
      .prepare("INSERT INTO hub_sweep (site_id, checked_at) VALUES (?, ?), (?, ?)")
      .run("site-a", iso(NOW - 10 * MINUTE), "site-b", iso(NOW - 5 * MINUTE));

    const a = Array.from({ length: 7 }, (_, index) => `a-${String(index + 1).padStart(3, "0")}`);
    const b = Array.from({ length: 3 }, (_, index) => `b-${String(index + 1).padStart(3, "0")}`);
    for (const [index, id] of a.entries()) store("site-a", id, NOW - (40 - index * 2) * MINUTE);
    for (const [index, id] of b.entries()) store("site-b", id, NOW - (20 - index * 2) * MINUTE);

    const mail: MailMessage[] = [];
    const delivered: string[] = [];
    const deps = recoveryDeps(mail, delivered);
    const result = await sweepHubDeliveries(database, NOW, deps);

    expect(result.checked).toBe(2);
    expect(ownerRuns(sqlite, "site-a")).toHaveLength(5);
    // The second site is not starved by the first site's backlog.
    expect(delivered.filter((ref) => ref.startsWith("b-"))).toEqual(b);
    expect(await sweepHubDeliveries(database, NOW, deps)).toMatchObject({ missing: 2 });
    expect(ownerRuns(sqlite, "site-a").map((run) => run.ref).sort()).toEqual(a.sort());
  });

  it("never sends the same lead twice across repeated visits", async () => {
    const { database, sqlite } = testDatabase();
    seedSite(sqlite, "site-a");
    const IDs = Array.from({ length: 12 }, (_, index) => `sub-${String(index + 1).padStart(3, "0")}`);
    for (const [index, id] of IDs.entries()) store("site-a", id, NOW - (60 - index * 2) * MINUTE);

    const mail: MailMessage[] = [];
    for (let visit = 0; visit < 3; visit++) {
      const result = await sweepHubDeliveries(database, NOW, recoveryDeps(mail));
      expect(result.missing).toBeLessThanOrEqual(5);
      const sent = ownerRuns(sqlite, "site-a").map((run) => run.ref);
      expect(new Set(sent).size).toBe(sent.length);
    }
    const runs = ownerRuns(sqlite, "site-a");
    expect(runs).toHaveLength(IDs.length);
    expect(runs.every((run) => run.status === "sent")).toBe(true);
    expect(mail.filter(message => message.to.includes(OWNER))).toHaveLength(IDs.length);

    const before = mail.length;
    expect(await sweepHubDeliveries(database, NOW, recoveryDeps(mail))).toMatchObject({ missing: 0 });
    expect(mail).toHaveLength(before);
  });
});
