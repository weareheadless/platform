import { describe, expect, it } from "vitest";

import type { DraftGateway, DraftView } from "@/lib/site-pending";
import { applyPending, holdDrafts, readPending } from "@/lib/site-pending";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Approving a held change on a site we host.
 *
 * A hold taken while the entry could not be read has no revisions to check, so it cannot say
 * whether the draft it was prepared from is still the draft that would be published. It is
 * recorded (never published behind the owner's back) but it is not approvable: unknown revisions
 * are refused. A brand-new entry is not that case — its live revision is known, and null — so the
 * two must not be confused when the check runs.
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

function gateway(views: Record<string, DraftView | Error>) {
  const published: string[] = [];
  const fake: DraftGateway = {
    view: async (_database, _site, collection, id) => {
      const view = views[`${collection}/${id}`];
      if (!view || view instanceof Error) throw view ?? new Error("that entry could not be read");
      return view;
    },
    publish: async (_database, _site, collection, id) => {
      published.push(`${collection}/${id}`);
    },
    discard: async () => undefined,
    delete: async () => undefined,
  };
  return { fake, published };
}

const newPage: DraftView = {
  live: null,
  draft: { title: "Spring offers", content: [{ heading: "Book by March" }] },
  liveRevision: null,
  draftRevision: "rev-1",
  rev: "rev-token-spring",
  title: "Spring offers",
};

describe("approving a held change on a site we host", () => {
  it("refuses a change held without knowing what is live", async () => {
    const { database } = world();
    const { fake, published } = gateway({});
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "home" }], "webmaster", "A change.", fake);
    // Still recorded, so the drafts are never published without the owner.
    expect(held?.calls[0]?.expect).toBeUndefined();

    await expect(applyPending(database, site, held!.id, "owner", fake)).rejects.toThrow(/could not be read/);
    expect(published).toEqual([]);
    // Left pending, so she can still discard it rather than being shown an applied change.
    expect((await readPending(database, held!.id))?.status).toBe("pending");
  });

  it("approves a new entry, whose live revision is known to be nothing", async () => {
    const { database } = world();
    const { fake, published } = gateway({ "pages/spring": newPage });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "spring" }], "webmaster", "A new page.", fake);
    expect(held?.calls[0]?.expect).toEqual({ live_revision: null, draft_revision: "rev-1" });

    await applyPending(database, site, held!.id, "owner", fake);
    expect(published).toEqual(["pages/spring"]);
    expect((await readPending(database, held!.id))?.status).toBe("applied");
  });

  it("refuses the same new entry once it is live and has moved", async () => {
    const { database } = world();
    const { fake } = gateway({ "pages/spring": newPage });
    const held = await holdDrafts(database, site, [{ collection: "pages", id: "spring" }], "webmaster", "A new page.", fake);

    // Published by somebody else since it was prepared: null is no longer what is live.
    const moved = gateway({ "pages/spring": { ...newPage, live: newPage.draft, liveRevision: "rev-9", draftRevision: "rev-2" } });
    await expect(applyPending(database, site, held!.id, "owner", moved.fake)).rejects.toThrow(/changed since this was prepared/);
    expect(moved.published).toEqual([]);
    expect((await readPending(database, held!.id))?.status).toBe("stale");
  });
});
