import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HeldCall } from "@/lib/site-connector";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Approving a connected site's change is all-or-nothing.
 *
 * The approval loop skipped a call it could not check — no `expect` block, no Wix connection —
 * and then wrote the calls that did have one, so a batch could be applied on the strength of
 * the checks that happened to exist. Every refusal here must leave the site untouched: zero
 * connector calls and zero ledger rows.
 */

const state = vi.hoisted(() => ({
  connection: { credential: { kind: "api-key", token: "t" }, status: "active" } as unknown,
  unreadable: false,
  data: new Map<string, Record<string, unknown>>(),
  calls: [] as { name: string; args: Record<string, unknown> }[],
}));

vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => state.connection,
  wixGet: async (_credential: unknown, collection: string, id: string) => {
    if (state.unreadable) throw new Error("the site did not answer");
    return { id, data: state.data.get(`${collection}/${id}`) ?? {} };
  },
}));

vi.mock("@/lib/site-connector", () => ({
  connectorFor: async () => ({
    provider: "wix",
    call: async (name: string, args: Record<string, unknown>) => {
      state.calls.push({ name, args });
      return "ok";
    },
  }),
}));

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  return { database, sqlite };
}

const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "wix" } as never;

function held(expect: Record<string, unknown> | undefined, id = "row-1"): HeldCall {
  return {
    tool: "content_update",
    args: { collection: "SiteText", id, data: { en: "Real estate" } },
    swaps: [{ find: "Real estate · Riviera Maya", replace: "Real estate" }],
    ...(expect === undefined ? {} : { expect }),
  };
}

function writes(sqlite: ReturnType<typeof testDatabase>["sqlite"]): number {
  return (sqlite.prepare("SELECT COUNT(*) AS n FROM site_writes").get() as { n: number }).n;
}

beforeEach(() => {
  state.connection = { credential: { kind: "api-key", token: "t" }, status: "active" };
  state.unreadable = false;
  state.data.clear();
  state.calls.length = 0;
});

describe("approving a Wix change", () => {
  it("refuses the whole batch when the site has no connection", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.connection = null;
    state.data.set("SiteText/row-1", { en: "Real estate · Riviera Maya" });
    const change = await createPending(database, site, "the name's line", [held({ en: "Real estate · Riviera Maya" })], "owner");

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/connection|reconnect|cannot be checked/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("refuses the whole batch when any call has no expect block", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: "Real estate · Riviera Maya" });
    const change = await createPending(
      database,
      site,
      "two calls, one unchecked",
      [held({ en: "Real estate · Riviera Maya" }), held(undefined, "row-2")],
      "owner",
    );

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/could not be read|prepared while/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("refuses the whole batch when a current value cannot be read", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.unreadable = true;
    const change = await createPending(database, site, "the name's line", [held({ en: "Real estate · Riviera Maya" })], "owner");

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/could not be read|did not answer/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("applies a value that is legitimately null when null is what was expected", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: null });
    const change = await createPending(database, site, "clear the line", [held({ en: null })], "owner");

    await applyPending(database, site, change.id, "owner");

    expect(state.calls).toMatchObject([{ name: "content_update", args: { collection: "SiteText", id: "row-1" } }]);
    expect(after(sqlite)).toBe("applied");
    expect((await readPending(database, change.id))?.status).toBe("applied");
  });

  it("marks the change stale when the value genuinely moved", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: "Somebody else's words" });
    const change = await createPending(database, site, "the name's line", [held({ en: "Real estate · Riviera Maya" })], "owner");

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/changed since this was prepared/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("stale");
  });

  it("refuses the whole batch when an expectation is empty", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: "Real estate · Riviera Maya" });
    const change = await createPending(database, site, "the name's line", [held({})], "owner");

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/no values|cannot be checked/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("refuses an update call with a missing id", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    const change = await createPending(
      database,
      site,
      "the name's line",
      [
        {
          tool: "content_update",
          args: { collection: "SiteText", data: { en: "Real estate" } },
          swaps: [],
          expect: { en: "Real estate · Riviera Maya" },
        },
      ],
      "owner",
    );

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/which item|cannot be checked/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("refuses an update call with a blank id", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    const change = await createPending(database, site, "the name's line", [held({ en: "Real estate · Riviera Maya" }, "   ")], "owner");

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/which item|cannot be checked/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("refuses the whole batch when only the last call is bad", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: "Real estate · Riviera Maya" });
    state.data.set("SiteText/row-2", { en: "Book now" });
    const change = await createPending(
      database,
      site,
      "two good calls and a bad one",
      [
        held({ en: "Real estate · Riviera Maya" }, "row-1"),
        held({ en: "Book now" }, "row-2"),
        held({}, "row-3"),
      ],
      "owner",
    );

    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/no values|cannot be checked/i);

    expect(state.calls).toEqual([]);
    expect(writes(sqlite)).toBe(0);
    expect((await readPending(database, change.id))?.status).toBe("pending");
  });

  it("still applies a valid batch in order", async () => {
    const { database, sqlite } = world();
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    state.data.set("SiteText/row-1", { en: "Real estate · Riviera Maya" });
    state.data.set("SiteText/row-2", { en: "Book now" });
    const change = await createPending(
      database,
      site,
      "two good calls",
      [held({ en: "Real estate · Riviera Maya" }, "row-1"), held({ en: "Book now" }, "row-2")],
      "owner",
    );

    await applyPending(database, site, change.id, "owner");

    expect(state.calls).toMatchObject([
      { name: "content_update", args: { collection: "SiteText", id: "row-1" } },
      { name: "content_update", args: { collection: "SiteText", id: "row-2" } },
    ]);
    expect((await readPending(database, change.id))?.status).toBe("applied");
  });
});

function after(sqlite: ReturnType<typeof testDatabase>["sqlite"]): string | null {
  return (sqlite.prepare("SELECT status FROM pending_changes ORDER BY rowid DESC LIMIT 1").get() as { status: string } | undefined)?.status ?? null;
}
