import { describe, expect, it } from "vitest";

import { applyPending, createPending, readPending, withdrawPending } from "@/lib/site-pending";
import type { DraftGateway, DraftView } from "@/lib/site-pending";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Approving or withdrawing a held draft publish that is already recorded.
 *
 * Turns no longer hold drafts (they stay CMS drafts the owner publishes in Content), but rows held
 * before that change can still be approved or withdrawn until the approval path is retired. These
 * pin that a recorded publish sends exactly the version it was prepared from, refuses when either
 * revision moved, and discards only the draft it names.
 */

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash')")
    .run();
  return { database, sqlite };
}

const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", provider: "emdash", status: "ready" } as never;

function gateway(views: Record<string, DraftView>) {
  const published: string[] = [];
  const discarded: string[] = [];
  const fake: DraftGateway = {
    view: async (_database, _site, collection, id) => {
      const view = views[`${collection}/${id}`];
      if (!view) throw new Error("not found");
      return view;
    },
    publish: async (_database, _site, collection, id) => {
      published.push(`${collection}/${id}`);
    },
    discard: async (_database, _site, collection, id) => {
      discarded.push(`${collection}/${id}`);
    },
  };
  return { fake, published, discarded };
}

/** A recorded publish of one draft, in the shape turns used to hold. */
function held(database: Parameters<typeof createPending>[0], id = "home", title = "Home", revisions: Record<string, string | null> = { live_revision: "rev-1", draft_revision: "rev-2" }) {
  return createPending(database, site, "A change.", [{ tool: "publish_draft", args: { collection: "pages", id, title }, swaps: [], expect: revisions }], "webmaster");
}

const page: DraftView = {
  live: { title: "Riviera Maya Real Estate", content: [{ heading: "Find your place in the sun", body: "Homes in Tulum and Playa." }] },
  draft: { title: "Riviera Maya Real Estate", content: [{ heading: "Find your place in the sun", body: "Homes in Tulum, Playa and Bacalar." }] },
  liveRevision: "rev-1",
  draftRevision: "rev-2",
  rev: "rev-token-home",
  title: "Home",
};

describe("a held change on a site we host", () => {
  it("publishes a recorded new draft with no staged revision on approval", async () => {
    const { database } = world();
    const created: DraftView = {
      live: null,
      draft: { title: "Agent hold proof", content: [{ heading: "Agent hold proof" }] },
      liveRevision: null,
      draftRevision: null,
      rev: "rev-token-new",
      title: "Agent hold proof",
    };
    const { fake, published } = gateway({ "pages/new-page": created });
    const row = await held(database, "new-page", "Agent hold proof", { live_revision: null, draft_revision: null });
    await applyPending(database, site, row.id, "owner", fake);
    expect(published).toEqual(["pages/new-page"]);
    expect((await readPending(database, row.id))?.status).toBe("applied");
  });

  it("publishes exactly the version the owner was shown, when she approves it", async () => {
    const { database } = world();
    const { fake, published } = gateway({ "pages/home": page });
    const row = await held(database);

    const { writes } = await applyPending(database, site, row.id, "owner", fake);
    expect(published).toEqual(["pages/home"]);
    expect(writes).toEqual([]);
    expect((await readPending(database, row.id))?.status).toBe("applied");
  });

  it("refuses when the page moved under the change, and sends nothing", async () => {
    const { database } = world();
    const { fake, published } = gateway({ "pages/home": page });
    const row = await held(database);

    // Someone published something else in between: the draft she approved is no longer the draft.
    const moved = gateway({
      "pages/home": { ...page, draftRevision: "rev-3", liveRevision: "rev-1" },
    });
    await expect(applyPending(database, site, row.id, "owner", moved.fake)).rejects.toThrow(/changed since this was prepared/);
    expect(moved.published).toEqual([]);
    expect(published).toEqual([]);
    expect((await readPending(database, row.id))?.status).toBe("stale");
  });

  it("throws the draft away when she discards it", async () => {
    const { database } = world();
    const { fake, discarded } = gateway({ "pages/home": page });
    const row = await held(database);

    await withdrawPending(database, site, row.id, fake);
    expect(discarded).toEqual(["pages/home"]);
    expect((await readPending(database, row.id))?.status).toBe("withdrawn");
  });

  it("keeps a draft a later turn has built on, even when the older change is discarded", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const row = await held(database);

    const built = gateway({ "pages/home": { ...page, draftRevision: "rev-4" } });
    await withdrawPending(database, site, row.id, built.fake);
    expect(built.discarded).toEqual([]);
  });

  it("sends the viewed revision token to discard and reports a stale conflict without discarding a newer draft", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const row = await held(database);
    const revs: string[] = [];
    const racing: DraftGateway = {
      ...fake,
      discard: async (_database, _site, _collection, _id, _title, _author, expected) => {
        revs.push(expected.rev);
        throw new Error('POST /_emdash/api/content/pages/home/discard-draft → 409: {"error":{"code":"CONFLICT"}}');
      },
    };

    await expect(withdrawPending(database, site, row.id, racing)).rejects.toThrow(/newer draft was kept/);
    expect(revs).toEqual(["rev-token-home"]);
    expect((await readPending(database, row.id))?.status).toBe("pending");
  });

  it("refuses to discard a hosted draft when the view did not return a revision token", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const row = await held(database);
    const noToken = gateway({ "pages/home": { ...page, rev: null } });

    await expect(withdrawPending(database, site, row.id, noToken.fake)).rejects.toThrow(/revision token/i);
    expect(noToken.discarded).toEqual([]);
    expect((await readPending(database, row.id))?.status).toBe("pending");
  });
});
