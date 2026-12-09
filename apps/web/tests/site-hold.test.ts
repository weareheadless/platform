import { describe, expect, it, vi } from "vitest";

/**
 * A content write on a connected site is prepared, not made.
 *
 * This is the whole approval layer for the changes the owner actually asks for. The connector used
 * to write straight into the live CMS; now the call is recorded with the strings it would change,
 * and only the owner's approval sends it — through the same connector, so the undo ledger is
 * written exactly as before.
 */

const api = vi.hoisted(() => ({ updates: [] as { collection: string; id: string; data: Record<string, unknown> }[] }));

vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => ({ credential: { clientId: "client", clientSecret: "secret", siteRef: "ref" }, status: "active" }),
  // The site holds the words the owner saw when the change was prepared.
  wixGet: async (_credential: unknown, _collection: string, id: string) => ({ id, data: { _id: id, en: "Susi MacDonald" } }),
  wixUpdate: async (_credential: unknown, collection: string, id: string, data: Record<string, unknown>) => {
    api.updates.push({ collection, id, data });
    return { id, data };
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  return { database, sqlite };
}

const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "wix" } as never;

describe("a content write on a connected site", () => {
  it("is recorded with the words it replaces instead of being sent", async () => {
    const { database, sqlite } = world();
    api.updates.length = 0;
    const { connectorFor } = await import("@/lib/site-connector");
    const held: import("@/lib/site-connector").HeldCall[] = [];
    const connector = await connectorFor(database, site, { onHold: (call) => held.push(call) });

    const answer = JSON.parse(
      await connector.call("content_update", { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } }),
    ) as { prepared: boolean; note: string };

    expect(answer.prepared).toBe(true);
    expect(answer.note).toMatch(/nothing on the live site has changed/i);
    expect(api.updates).toHaveLength(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_writes").get()).toEqual({ n: 0 });
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      tool: "content_update",
      args: { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } },
      swaps: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya" }],
      expect: { en: "Susi MacDonald" },
    });
  });

  it("is sent, and written to the undo ledger, only when the owner approves it", async () => {
    const { database, sqlite } = world();
    api.updates.length = 0;
    const { connectorFor } = await import("@/lib/site-connector");
    const { applyPending, createPending } = await import("@/lib/site-pending");
    const held: import("@/lib/site-connector").HeldCall[] = [];
    const connector = await connectorFor(database, site, { onHold: (call) => held.push(call) });
    await connector.call("content_update", { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } });

    const change = await createPending(database, site, "the name's line", held, "owner");
    expect(api.updates).toHaveLength(0); // creating the record touches no site

    const { writes } = await applyPending(database, site, change.id, "owner");
    expect(api.updates).toEqual([{ collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } }]);
    expect(writes).toHaveLength(1);
    expect(sqlite.prepare("SELECT kind, target, before_json FROM site_writes").get()).toMatchObject({
      kind: "cms-item",
      target: "SiteText:row-1",
      before_json: JSON.stringify({ en: "Susi MacDonald" }),
    });
  });
});
