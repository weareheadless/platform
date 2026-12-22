import { describe, expect, it, vi } from "vitest";

/**
 * A content write on a Wix site is a draft the owner publishes in Wix (S9, ARCHITECTURE rule 8).
 *
 * The connector used to hold the call for an approval press here; now it writes a Draft Items
 * draft through the content destination's own lane, and a collection without drafts refuses the
 * write instead of making it live. Publishing is the owner's, in Wix.
 */

const api = vi.hoisted(() => ({
  plugins: [{ type: "DRAFT_ITEMS" }] as { type: string }[],
  calls: [] as string[],
}));

vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => ({ credential: { clientId: "client", clientSecret: "secret", siteRef: "ref" }, siteRef: "ref", status: "active" }),
}));

vi.mock("@/lib/wix-data-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wix-data-client")>()),
  wixDataClient: () => ({
    getCollection: async (id: string) => ({
      id,
      displayName: id,
      displayField: "en",
      fields: [{ key: "en", displayName: "en", type: "TEXT", required: false, readOnly: false, immutable: false, systemField: false }],
      plugins: api.plugins,
    }),
    getItem: async (collection: string, id: string) => ({ id, dataCollectionId: collection, data: { _id: id, en: "Susi MacDonald" } }),
    insertItem: async (collection: string, data: Record<string, unknown>) => {
      api.calls.push(`insert ${collection}`);
      return { id: "new-1", dataCollectionId: collection, data };
    },
    updateItem: async (collection: string, id: string, data: Record<string, unknown>) => {
      api.calls.push(`update ${collection}/${id} ${JSON.stringify(data)}`);
      return { id, dataCollectionId: collection, data };
    },
    createDraft: async (collection: string, id: string) => {
      api.calls.push(`draft ${collection}/${id}`);
    },
    publishDraft: async () => {
      api.calls.push("publishDraft");
    },
    publishItem: async () => {
      api.calls.push("publishItem");
    },
  }),
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  api.calls.length = 0;
  api.plugins = [{ type: "DRAFT_ITEMS" }];
  return { database, sqlite };
}

const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", status: "ready", provider: "wix" } as never;

describe("a content write on a Wix site", () => {
  it("is a draft in a collection that keeps drafts, and nothing goes live", async () => {
    const { database, sqlite } = world();
    const { connectorFor } = await import("@/lib/site-connector");
    const connector = await connectorFor(database, site);

    const answer = JSON.parse(
      await connector.call("content_update", { collection: "SiteText", id: "row-1", data: { en: "Susi MacDonald · Riviera Maya" } }),
    ) as { draft: boolean; id: string; note: string };

    expect(answer.draft).toBe(true);
    expect(answer.id).toBe("row-1");
    expect(answer.note).toMatch(/nothing on the live site has changed/i);
    expect(api.calls).toEqual(["draft SiteText/row-1", `update SiteText__drafts/row-1 ${JSON.stringify({ en: "Susi MacDonald · Riviera Maya" })}`]);
    expect(api.calls).not.toContain("publishDraft");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_writes").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM pending_changes").get()).toEqual({ n: 0 });
  });

  it("creates a new item as a draft too", async () => {
    const { database } = world();
    const { connectorFor } = await import("@/lib/site-connector");
    const connector = await connectorFor(database, site);
    const answer = JSON.parse(await connector.call("content_create", { collection: "SiteText", data: { en: "Hola" } })) as { id: string };
    expect(answer.id).toBe("new-1");
    expect(api.calls).toEqual(["insert SiteText__drafts"]);
  });

  it("is refused, plainly, in a collection that keeps no drafts", async () => {
    const { database } = world();
    api.plugins = [];
    const { connectorFor } = await import("@/lib/site-connector");
    const connector = await connectorFor(database, site);
    await expect(connector.call("content_update", { collection: "SiteText", id: "row-1", data: { en: "Live at once" } })).rejects.toThrow(
      /keeps no drafts in Wix.*Nothing was written/,
    );
    expect(api.calls).toEqual([]);
  });

  it("cannot publish or unpublish: that is the owner's, in Wix", async () => {
    const { database } = world();
    const { connectorFor } = await import("@/lib/site-connector");
    const connector = await connectorFor(database, site);
    for (const tool of ["content_publish", "content_unpublish"]) {
      await expect(connector.call(tool, { collection: "SiteText", id: "row-1" })).rejects.toThrow(/cannot publish or unpublish/);
    }
    expect(connector.tools.map((tool) => tool.name)).not.toContain("content_publish");
    expect(api.calls).toEqual([]);
  });
});
