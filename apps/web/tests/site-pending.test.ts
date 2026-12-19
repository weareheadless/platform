import { describe, expect, it, vi } from "vitest";

import type { HeldCall } from "@/lib/site-connector";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A change prepared on a connected site, waiting for the owner.
 *
 * The connector used to write straight into the live CMS, so the owner's word change was live
 * before she saw it. These tests hold the record: the calls, the strings they would change, the
 * order they are replayed in, and the refusal when the site moved under the change.
 */

const calls = vi.hoisted(() => ({ made: [] as { name: string; args: Record<string, unknown> }[] }));

vi.mock("@/lib/site-connector", () => ({
  connectorFor: async () => ({
    provider: "wix",
    call: async (name: string, args: Record<string, unknown>) => {
      calls.made.push({ name, args });
      return "ok";
    },
  }),
}));

vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => ({ credential: { kind: "api-key", token: "t" }, status: "active" }),
  wixGet: async () => ({ id: "row-1", data: { en: "As changed later" } }),
}));

function world(provider = "wix") {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', ?)")
    .run(provider);
  return { database, sqlite };
}

const posted: HeldCall = {
  tool: "content_update",
  args: { collection: "SiteText", id: "row-1", data: { en: "Real estate" } },
  swaps: [{ find: "Real estate · Riviera Maya", replace: "Real estate" }],
  expect: { en: "Real estate · Riviera Maya" },
};

describe("a prepared change", () => {
  it("names what would change, and draws only what it can substitute", async () => {
    const { describeCalls, pendingSketch } = await import("@/lib/site-pending");
    expect(describeCalls([posted])).toBe("SiteText en: “Real estate · Riviera Maya” → “Real estate”");
    expect(pendingSketch({ calls: [posted] } as never)).toEqual({ html: posted.swaps });
    expect(describeCalls([{ tool: "content_create", args: { collection: "Testimonials", data: {} }, swaps: [] }])).toBe(
      "New item in Testimonials",
    );
  });

  it("supersedes an older preparation, so two cannot both be approved", async () => {
    const { createPending, latestPending, readPending } = await import("@/lib/site-pending");
    const { database } = world();
    const site = { id: "site-a", customer_id: "tenant-a", provider: "wix" } as never;
    const first = await createPending(database, site, "first", [posted], "owner");
    const second = await createPending(database, site, "second", [posted], "owner");
    expect((await readPending(database, first.id))?.status).toBe("superseded");
    expect((await latestPending(database, "site-a"))?.id).toBe(second.id);
  });

  it("replays the calls in order when the owner approves, and keeps every write", async () => {
    const { applyPending, createPending, readPending } = await import("@/lib/site-pending");
    const { database, sqlite } = world();
    const site = { id: "site-a", customer_id: "tenant-a", provider: "wix" } as never;
    calls.made.length = 0;
    const change = await createPending(
      database,
      site,
      "two changes",
      [
        // A creation has no before: the empty block is that known state, not an unknown one.
        { tool: "content_create", args: { collection: "Testimonials", data: { name: "Ann" } }, swaps: [], expect: {} },
        { tool: "content_publish", args: { collection: "Testimonials", id: "t-1" }, swaps: [], expect: { en: "As changed later" } },
      ],
      "owner",
    );
    const applied = await applyPending(database, site, change.id, "owner");
    expect(calls.made.map((entry) => entry.name)).toEqual(["content_create", "content_publish"]);
    expect(applied.writes).toHaveLength(0); // the mocked connector writes no ledger rows itself
    expect((await readPending(database, change.id))?.status).toBe("applied");
    expect(sqlite.prepare("SELECT status, applied_at FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({
      status: "applied",
      applied_at: expect.any(String),
    });
  });

  it("refuses to apply over words that changed since it was prepared", async () => {
    const { applyPending, createPending } = await import("@/lib/site-pending");
    const { database } = world();
    const site = { id: "site-a", customer_id: "tenant-a", provider: "wix" } as never;
    calls.made.length = 0;
    const change = await createPending(database, site, "stale", [posted], "owner");
    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/changed since/i);
    // Nothing was sent: the site is exactly as it was.
    expect(calls.made).toHaveLength(0);
    expect((await import("@/lib/site-pending")).readPending(database, change.id)).resolves.toMatchObject({ status: "stale" });
  });

  it("cannot be applied twice", async () => {
    const { applyPending, createPending } = await import("@/lib/site-pending");
    const { database } = world();
    const site = { id: "site-a", customer_id: "tenant-a", provider: "wix" } as never;
    calls.made.length = 0;
    // Prepared from the value the site holds now, so the first approval goes through.
    const change = await createPending(
      database,
      site,
      "once",
      [{ ...posted, expect: { en: "As changed later" } }],
      "owner",
    );
    await applyPending(database, site, change.id, "owner");
    await expect(applyPending(database, site, change.id, "owner")).rejects.toThrow(/nothing to approve/i);
  });
});
