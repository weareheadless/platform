import { describe, expect, it, vi } from "vitest";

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

describe("the hub sweep's lead window", () => {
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
});
