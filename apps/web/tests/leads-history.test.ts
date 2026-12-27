import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Older lead pages: a bounded look further back through the site's own submissions.
 *
 * The site's list route is mocked to the engine's real shape (newest first, `nextCursor`, a
 * cursor that only continues from the last row of a page), while the hub lookups run real SQL
 * against the repository's migrations. The recent page and the page itself are rendered through
 * their shipped code so the link, the status text and the retry path are what the app emits.
 */

type Item = { id: string; createdAt: string; data: Record<string, unknown> };

const state = vi.hoisted(() => ({
  items: new Map<string, Item[]>(),
  /** The paths of submission-list requests, as the real app builds them. */
  lists: [] as string[],
  /** Every site id the app asked the provider about. */
  calls: [] as string[],
  /** A first recent page, when the page tests want a specific next cursor. */
  recent: null as { items: Item[]; nextCursor?: string } | null,
  /** An older page keyed by the exact opaque cursor the page would carry. */
  cursors: new Map<string, { items: Item[]; nextCursor?: string }>(),
}));

vi.mock("@/lib/env", () => ({
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }),
  setting: async () => undefined,
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (siteId: string, _key: unknown, path: string) => {
    state.calls.push(siteId);
    if (siteId === "offline") throw new Error("offline");
    const url = new URL(path, "https://site.example");
    const stored = state.items.get(siteId) ?? [];
    if (url.pathname.endsWith("/submissions")) {
      state.lists.push(path);
      const cursor = url.searchParams.get("cursor");
      const fixture = cursor === null ? state.recent : state.cursors.get(cursor) ?? null;
      if (fixture) {
        return {
          items: fixture.items,
          total: fixture.items.length,
          ...(fixture.nextCursor ? { nextCursor: fixture.nextCursor } : {}),
        };
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 100);
      // ORDER BY created_at DESC, id DESC, as the repository answers.
      const sorted = [...stored].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1
          : a.id < b.id ? 1 : a.id > b.id ? -1 : 0,
      );
      const after = cursor === null ? sorted : sorted.filter((row) => {
        const at = JSON.parse(Buffer.from(cursor, "base64").toString("utf8")) as { createdAt: string; id: string };
        return row.createdAt < at.createdAt || (row.createdAt === at.createdAt && row.id < at.id);
      });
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
    const id = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
    return { item: stored.find((row) => row.id === id) };
  },
}));

const view = vi.hoisted(() => ({ database: null as unknown, site: null as unknown }));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, db: (async () => view.database) as typeof actual.db };
});

vi.mock("@/lib/sites", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sites")>();
  return { ...actual, readSiteForCustomer: (async () => view.site) as typeof actual.readSiteForCustomer };
});

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ role: "owner", sub: "fixture-owner" }) }));

import SiteLeadsPage from "../src/app/c/[customerId]/site/[siteId]/leads/page";
import { isBoundedCursor, readInbox, readOlderInbox } from "@/lib/submissions";
import type { SiteRow } from "@/lib/sites";
import { testDatabase } from "./fixtures/fake-d1";

const MINUTE = 60_000;
const BASE = Date.parse("2026-12-07T12:00:00Z");
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** A site as the page reads it; only the fields the leads code touches are filled. */
function siteRow(id: string, provider: SiteRow["provider"] = "emdash"): SiteRow {
  return {
    id,
    customer_id: "cust-a",
    name: id,
    url: `https://${id}.example`,
    status: "ready",
    step: null,
    error: null,
    release: null,
    brief: null,
    brief_used_at: null,
    design: null,
    direction: null,
    domain: null,
    domain_id: null,
    domain_status: null,
    provider,
    hosting: "platform",
    external_ref: null,
    code_repo: null,
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function submission(id: string, createdAt: string, data: Record<string, unknown> = {}): Item {
  return { id, createdAt, data: { form: "contact", page: "/contact", name: "Ada", email: "ada@example.com", message: `Message ${id}`, ...data } };
}

function store(siteId: string, id: string, at: string): void {
  const list = state.items.get(siteId) ?? [];
  list.push(submission(id, at));
  state.items.set(siteId, list);
}

function seedRun(
  sqlite: import("better-sqlite3").Database,
  siteId: string,
  ref: string,
  status: "queued" | "sent" | "failed",
  ability = "mail.deliver",
  at = "2026-12-06T10:00:00Z",
  error: string | null = null,
): void {
  sqlite
    .prepare(
      "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, error, attempts, created_at, updated_at) VALUES (?, ?, 'form.submitted', ?, ?, ?, ?, 1, ?, ?)",
    )
    .run(`${siteId}:${ref}:${ability}`, siteId, ref, ability, status, error, at, at);
}

/** The engine's opaque cursor for a row: the app must never read it, only pass it back. */
function cursorAfter(item: Item): string {
  return Buffer.from(JSON.stringify({ createdAt: item.createdAt, id: item.id })).toString("base64");
}

let made: ReturnType<typeof testDatabase>;

beforeEach(() => {
  made = testDatabase();
  view.database = made.database;
  view.site = siteRow("site-a");
  state.items = new Map();
  state.lists = [];
  state.calls = [];
  state.recent = null;
  state.cursors = new Map();
});

describe("readOlderInbox", () => {
  it("asks the site's list for exactly 30 rows at its own cursor and follows the next cursor", async () => {
    for (let index = 0; index < 65; index += 1) {
      store("site-a", `sub-${String(index).padStart(3, "0")}`, iso(BASE - index * MINUTE));
    }
    const firstCursor = cursorAfter(state.items.get("site-a")![29]!);

    const page = await readOlderInbox(made.database, siteRow("site-a"), firstCursor);

    expect(page.available).toBe(true);
    expect(page.messages.map((message) => message.ref)).toEqual(
      Array.from({ length: 30 }, (_, index) => `sub-${String(index + 30).padStart(3, "0")}`),
    );
    expect(page.nextCursor).toBe(cursorAfter(state.items.get("site-a")![59]!));
    expect(isBoundedCursor(page.nextCursor)).toBe(true);

    const query = new URL(state.lists[0]!, "https://site.example").searchParams;
    expect(query.get("limit")).toBe("30");
    expect(query.get("cursor")).toBe(firstCursor);

    const next = await readOlderInbox(made.database, siteRow("site-a"), page.nextCursor);
    expect(next.messages.map((message) => message.ref)).toEqual(["sub-060", "sub-061", "sub-062", "sub-063", "sub-064"]);
    expect(next.nextCursor).toBeNull();
    expect(new URL(state.lists[1]!, "https://site.example").searchParams.get("limit")).toBe("30");
  });

  it("takes each returned ref's owner status by id, across all ages and without the visitor's ack", async () => {
    for (let index = 0; index < 35; index += 1) {
      store("site-a", `sub-${String(index).padStart(3, "0")}`, iso(BASE - index * MINUTE));
    }
    store("site-b", "sub-030", iso(BASE));
    const cursor = cursorAfter(state.items.get("site-a")![29]!);

    seedRun(made.sqlite, "site-a", "sub-030", "sent");
    seedRun(made.sqlite, "site-a", "sub-031", "failed", "mail.deliver", "2026-12-01T00:00:00Z", "connector refused the address");
    seedRun(made.sqlite, "site-a", "sub-032", "failed", "mail.deliver:ack", "2026-12-01T00:00:00Z", "visitor address bounced");
    seedRun(made.sqlite, "site-b", "sub-033", "failed");
    // A hub row with no stored message behind it: an older page must not show it.
    seedRun(made.sqlite, "site-a", "sub-only-hub", "failed");

    const page = await readOlderInbox(made.database, siteRow("site-a"), cursor);

    expect(page.messages.map((message) => message.ref)).toEqual(["sub-030", "sub-031", "sub-032", "sub-033", "sub-034"]);
    expect(page.messages.map((message) => message.status)).toEqual(["sent", "failed", "received", "received", "received"]);
    // The failure is the owner's; its raw connector error is never handed to the page.
    expect(page.messages.every((message) => message.error === null)).toBe(true);
    expect(page.messages.map((message) => message.ref)).not.toContain("sub-only-hub");
    expect(page.messages.every((message) => message.preview)).toBe(true);
    // Only this site's list was read.
    expect(state.calls).toEqual(["site-a"]);
    expect(JSON.stringify(page.messages)).not.toContain("site-b");
  });

  it("reports an unreadable page instead of an empty inbox when the site cannot answer", async () => {
    const cursor = cursorAfter({ id: "sub-030", createdAt: iso(BASE), data: {} });

    expect(await readOlderInbox(made.database, siteRow("site-a"), "not a cursor")).toEqual({
      messages: [],
      available: false,
      nextCursor: null,
    });
    expect(state.calls).toEqual([]);

    expect(await readOlderInbox(made.database, siteRow("offline"), cursor)).toEqual({
      messages: [],
      available: false,
      nextCursor: null,
    });
    expect(state.calls).toEqual(["offline"]);
  });

  it("never forwards a cursor the list route could not have issued", async () => {
    for (const cursor of ["", "with space", "x".repeat(513), `${"x".repeat(511)} `]) {
      expect(await readOlderInbox(made.database, siteRow("site-a"), cursor)).toEqual({
        messages: [],
        available: false,
        nextCursor: null,
      });
    }
    expect(state.calls).toEqual([]);
    expect(isBoundedCursor("a+b/c=d&e")).toBe(true);
  });
});

describe("the first window's statuses", () => {
  it("finds a returned message's hub row even when it is older than the newest 30", async () => {
    const newestHub = Date.parse("2026-12-07T10:00:00Z");
    for (let index = 0; index < 30; index += 1) {
      seedRun(made.sqlite, "site-a", `sub-${index}`, "sent", "mail.deliver", iso(newestHub + index * MINUTE));
    }
    // A stored message newer than the window's oldest row, whose own hub row is weeks older.
    seedRun(made.sqlite, "site-a", "sub-ancient-hub", "sent", "mail.deliver", "2026-12-01T00:00:00Z");
    store("site-a", "sub-ancient-hub", iso(newestHub + 30 * MINUTE));

    const inbox = await readInbox(made.database, siteRow("site-a"));
    const message = inbox.messages.find((row) => row.ref === "sub-ancient-hub")!;

    expect(inbox.messages).toHaveLength(31);
    expect(message.status).toBe("sent");
    expect(message.error).toBeNull();
  });
});

describe("the leads page's older view", () => {
  const FIRST = "opaque+cursor/with=reserved&chars";
  const SECOND = "older+page/cursor=2";

  it("links to the site's next cursor with URLSearchParams, not by concatenation", async () => {
    state.recent = { items: [submission("sub-030", iso(BASE)), submission("sub-031", iso(BASE - MINUTE))], nextCursor: FIRST };

    const html = renderToStaticMarkup(await SiteLeadsPage({
      params: Promise.resolve({ customerId: "cust-a", siteId: "site-a" }),
      searchParams: Promise.resolve({}),
    }));

    expect(html).toContain("Older messages");
    expect(html).toContain(`?${new URLSearchParams({ cursor: FIRST }).toString()}`);
    expect(html).not.toContain(`?cursor=${FIRST}`);
    // One way in, at the end of the header; the recent view does not repeat the same link.
    expect((html.match(/>Older messages</g) ?? []).length).toBe(1);
    expect(html).not.toContain(">Newer messages<");
  });

  it("shows the older rows with their statuses and a way back to recent", async () => {
    state.cursors.set(FIRST, {
      items: [submission("sub-024", iso(BASE - 24 * MINUTE)), submission("sub-025", iso(BASE - 25 * MINUTE))],
      nextCursor: SECOND,
    });
    seedRun(made.sqlite, "site-a", "sub-024", "sent");
    seedRun(made.sqlite, "site-a", "sub-025", "failed", "mail.deliver", "2026-12-01T00:00:00Z", "connector refused the address");
    seedRun(made.sqlite, "site-a", "sub-only-hub", "failed");

    const html = renderToStaticMarkup(await SiteLeadsPage({
      params: Promise.resolve({ customerId: "cust-a", siteId: "site-a" }),
      searchParams: Promise.resolve({ cursor: FIRST }),
    }));

    expect(html).toContain("Email sent to you.");
    expect(html).toContain("We couldn’t send you the notification email.");
    expect(html).toContain(`?${new URLSearchParams({ cursor: SECOND }).toString()}`);
    expect(html).toContain("Show recent messages");
    expect(html).toContain('href="/c/cust-a/site/site-a/leads"');
    expect((html.match(/leads-item/g) ?? []).length).toBe(2);
  });

  it("keeps the page's own cursor for a retry when the site cannot answer", async () => {
    view.site = siteRow("offline");

    const html = renderToStaticMarkup(await SiteLeadsPage({
      params: Promise.resolve({ customerId: "cust-a", siteId: "site-a" }),
      searchParams: Promise.resolve({ cursor: FIRST }),
    }));

    expect(html).toContain("We can’t read older messages from your website right now.");
    expect(html).toContain("Try again");
    expect(html).toContain(`?${new URLSearchParams({ cursor: FIRST }).toString()}`);
    expect(html).toContain("show recent messages");
  });

  it("treats a cursor it could not have issued as an unreadable page, not a request", async () => {
    const html = renderToStaticMarkup(await SiteLeadsPage({
      params: Promise.resolve({ customerId: "cust-a", siteId: "site-a" }),
      searchParams: Promise.resolve({ cursor: "not a cursor" }),
    }));

    expect(state.calls).toEqual([]);
    expect(html).toContain("We can’t read older messages from your website right now.");
    expect(html).toContain("show recent messages");
    expect(html).not.toContain("Try again");
  });
});
