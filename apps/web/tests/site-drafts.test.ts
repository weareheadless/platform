import { describe, expect, it } from "vitest";

import { applyPending, holdDrafts, readPending, withdrawPending, describeCalls, pendingSketch } from "@/lib/site-pending";
import type { DraftGateway, DraftView } from "@/lib/site-pending";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A site we host: the assistant's edits are drafts, and the publish is the owner's approval.
 *
 * A turn used to publish every entry it touched the moment it finished, so the owner's change was
 * live before she had looked at it. These tests hold the record instead: the entry, the words it
 * changes, the two revisions it was prepared from, and the refusal when either has moved.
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
  const deleted: string[] = [];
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
    delete: async (_database, _site, collection, id) => {
      deleted.push(`${collection}/${id}`);
    },
  };
  return { fake, published, discarded, deleted };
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
  it("records the publish, the words it changes, and the revisions it was prepared from", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });

    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "Homes in Bacalar too.", fake);

    expect(held?.calls).toHaveLength(1);
    const call = held!.calls[0]!;
    expect(call.tool).toBe("publish_draft");
    expect(call.args).toEqual({ collection: "pages", id: "home", title: "Home" });
    expect(call.expect).toEqual({ live_revision: "rev-1", draft_revision: "rev-2" });
    expect(call.swaps).toEqual([{ find: "Homes in Tulum and Playa.", replace: "Homes in Tulum, Playa and Bacalar.", all: true }]);
    expect(call.edits).toEqual([
      { label: "body", before: "Homes in Tulum and Playa.", after: "Homes in Tulum, Playa and Bacalar." },
    ]);
    // The page can draw it: the sketch is the substitution on the page the site serves today.
    expect(pendingSketch(held!)).toEqual({ html: call.swaps });
    expect(held?.message).toBe("Homes in Bacalar too.");
  });

  it("fails loudly on an already-live touched entry instead of silently skipping it", async () => {
    const { database } = world();
    const { fake } = gateway({
      "pages/home": { ...page, liveRevision: "rev-1", draftRevision: "rev-1", draft: page.live },
    });
    await expect(
      holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", null, fake),
    ).rejects.toThrow(/already live before the owner approved it/);
  });

  it("fails loudly on a created-then-published entry with no draft waiting", async () => {
    const { database } = world();
    const { fake } = gateway({
      "pages/home": { ...page, live: page.draft, liveRevision: "rev-live", draftRevision: null },
    });
    await expect(
      holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", null, fake),
    ).rejects.toThrow(/already live before the owner approved it/);
  });

  it("holds a newly created draft with no staged revision, and publishes it on approval", async () => {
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
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "new-page" }], "webmaster", "A new page.", fake);
    expect(held?.calls).toHaveLength(1);
    expect(held?.calls[0]?.expect).toEqual({ live_revision: null, draft_revision: null });
    expect(published).toEqual([]);

    await applyPending(database, site, held!.id, "owner", fake);
    expect(published).toEqual(["pages/new-page"]);
    expect((await readPending(database, held!.id))?.status).toBe("applied");
  });

  it("still holds a page it could not read, rather than publishing it without the owner", async () => {
    const { database } = world();
    const { fake, published } = gateway({});
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", null, fake);
    expect(held?.calls).toHaveLength(1);
    expect(held?.calls[0]?.expect).toBeUndefined();
    expect(published).toEqual([]);
    expect(describeCalls(held!.calls)).toBe("The new version of home");
  });

  it("publishes exactly the version the owner was shown, when she approves it", async () => {
    const { database } = world();
    const { fake, published } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);

    const { writes } = await applyPending(database, site, held!.id, "owner", fake);
    expect(published).toEqual(["pages/home"]);
    expect(writes).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("applied");
  });

  it("refuses when the page moved under the change, and sends nothing", async () => {
    const { database } = world();
    const { fake, published } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);

    // Someone published something else in between: the draft she approved is no longer the draft.
    const moved = gateway({
      "pages/home": { ...page, draftRevision: "rev-3", liveRevision: "rev-1" },
    });
    await expect(applyPending(database, site, held!.id, "owner", moved.fake)).rejects.toThrow(/changed since this was prepared/);
    expect(moved.published).toEqual([]);
    expect(published).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("stale");
  });

  it("throws the pending revision away when she discards a published item's change", async () => {
    const { database } = world();
    const { fake, discarded, deleted } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);

    await withdrawPending(database, site, held!.id, fake);
    expect(discarded).toEqual(["pages/home"]);
    expect(deleted).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("withdrawn");
  });

  it("deletes a created draft that was never published when she discards it", async () => {
    const { database } = world();
    const created: DraftView = {
      live: null,
      draft: { title: "Agent hold proof", content: [{ heading: "Agent hold proof" }] },
      liveRevision: null,
      draftRevision: null,
      rev: "rev-token-new",
      title: "Agent hold proof",
    };
    const { fake, discarded, deleted } = gateway({ "pages/new-page": created });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "new-page" }], "webmaster", "A new page.", fake);

    await withdrawPending(database, site, held!.id, fake);
    expect(deleted).toEqual(["pages/new-page"]);
    expect(discarded).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("withdrawn");
  });

  it("keeps a created draft that has since been published when the older change is discarded", async () => {
    const { database } = world();
    const created: DraftView = {
      live: null,
      draft: { title: "Agent hold proof" },
      liveRevision: null,
      draftRevision: null,
      rev: "rev-token-new",
      title: "Agent hold proof",
    };
    const { fake } = gateway({ "pages/new-page": created });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "new-page" }], "webmaster", "A new page.", fake);

    const nowLive = gateway({
      "pages/new-page": { ...created, live: created.draft, liveRevision: "rev-live", draftRevision: null },
    });
    await withdrawPending(database, site, held!.id, nowLive.fake);
    expect(nowLive.deleted).toEqual([]);
    expect(nowLive.discarded).toEqual([]);
  });

  it("keeps a created draft that has since gained a staged revision when the older change is discarded", async () => {
    const { database } = world();
    const created: DraftView = {
      live: null,
      draft: { title: "Agent hold proof" },
      liveRevision: null,
      draftRevision: null,
      rev: "rev-token-new",
      title: "Agent hold proof",
    };
    const { fake } = gateway({ "pages/new-page": created });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "new-page" }], "webmaster", "A new page.", fake);

    const staged = gateway({ "pages/new-page": { ...created, draftRevision: "rev-staged" } });
    await withdrawPending(database, site, held!.id, staged.fake);
    expect(staged.deleted).toEqual([]);
    expect(staged.discarded).toEqual([]);
  });

  it("keeps a draft a later turn has built on, even when the older change is discarded", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);

    const built = gateway({ "pages/home": { ...page, draftRevision: "rev-4" } });
    await withdrawPending(database, site, held!.id, built.fake);
    expect(built.discarded).toEqual([]);
  });

  it("sends the viewed revision token to discard and reports a stale conflict without discarding a newer draft", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);
    const revs: string[] = [];
    const racing: DraftGateway = {
      ...fake,
      discard: async (_database, _site, _collection, _id, _title, _author, expected) => {
        revs.push(expected.rev);
        throw new Error('POST /_emdash/api/content/pages/home/discard-draft → 409: {"error":{"code":"CONFLICT"}}');
      },
    };

    await expect(withdrawPending(database, site, held!.id, racing)).rejects.toThrow(/newer draft was kept/);
    expect(revs).toEqual(["rev-token-home"]);
    expect((await readPending(database, held!.id))?.status).toBe("pending");
  });

  it("refuses to discard a hosted draft when the view did not return a revision token", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/home": page });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);
    const noToken = gateway({ "pages/home": { ...page, rev: null } });

    await expect(withdrawPending(database, site, held!.id, noToken.fake)).rejects.toThrow(/revision token/i);
    expect(noToken.discarded).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("pending");
  });
});

describe("what a held draft would change", () => {
  it("skips words that are not worth substituting: short, a URL, a date", async () => {
    const { draftEdits } = await import("@/lib/site-pending");
    const { swaps } = draftEdits({
      live: { hero: { label: "New", link: "https://example.com/a", when: "2026-12-01", body: "We sell homes by the sea." } },
      draft: { hero: { label: "Open", link: "https://example.com/b", when: "2026-12-02", body: "We sell villas by the sea." } },
      liveRevision: "r1",
      draftRevision: "r2",
      rev: "rev-token",
      title: "Home",
    });
    expect(swaps).toEqual([{ find: "We sell homes by the sea.", replace: "We sell villas by the sea.", all: true }]);
  });

  it("does not substitute words that go to two different values", async () => {
    const { draftEdits } = await import("@/lib/site-pending");
    const { swaps } = draftEdits({
      live: { one: "Contact us today", two: "Contact us today" },
      draft: { one: "Call us today", two: "Write to us today" },
      liveRevision: "r1",
      draftRevision: "r2",
      rev: "rev-token",
      title: "Home",
    });
    expect(swaps).toEqual([]);
  });
});
