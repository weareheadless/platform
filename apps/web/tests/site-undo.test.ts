import { describe, expect, it, vi } from "vitest";

import { readUndoPoint, revertWrites, undoPlan, type WriteRow } from "@/lib/site-undo";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Undo on a connected site.
 *
 * A Wix site has no whole-site snapshot, so the connector records each write with the value it
 * replaced. Undo turns those records back into calls: only the fields the change touched, with the
 * value they had, newest change first. An item that could not be read before the change is not
 * reversible and is left out rather than sent back half-right.
 */

function row(over: Partial<WriteRow>): WriteRow {
  return {
    id: crypto.randomUUID(),
    kind: "cms-item",
    target: "SiteText:row-1",
    before_json: null,
    after_json: null,
    published: 0,
    created_at: new Date().toISOString(),
    ...over,
  };
}

function site() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  return { database, sqlite };
}

describe("the undo plan", () => {
  it("puts back only the fields the change sent, with the values they had", () => {
    const steps = undoPlan([
      row({
        before_json: JSON.stringify({ en: "Real estate", es: "Bienes raíces", _id: "row-1", createdDate: "2020" }),
        after_json: JSON.stringify({ en: "Real estate · Riviera Maya" }),
      }),
    ]);
    expect(steps).toEqual([{ op: "update", collection: "SiteText", id: "row-1", data: { en: "Real estate", es: "Bienes raíces" } }]);
  });

  it("reverses newest first, so two changes to one field end on the oldest value", () => {
    const first = row({ target: "SiteText:row-1", before_json: JSON.stringify({ en: "A" }), after_json: JSON.stringify({ en: "B" }) });
    const second = row({ target: "SiteText:row-1", before_json: JSON.stringify({ en: "B" }), after_json: JSON.stringify({ en: "C" }) });
    const steps = undoPlan([first, second]);
    expect(steps.map((step) => (step.op === "update" ? step.data.en : step.op))).toEqual(["B", "A"]);
  });

  it("turns a publish back into an unpublish, and the other way round", () => {
    const published = undoPlan([row({ before_json: null, after_json: JSON.stringify({ published: true }), published: 1 })]);
    const unpublished = undoPlan([row({ before_json: null, after_json: JSON.stringify({ published: false }), published: 0 })]);
    expect(published[0]?.op).toBe("unpublish");
    expect(unpublished[0]?.op).toBe("publish");
  });

  it("leaves out what cannot be put back instead of guessing", () => {
    // The item could not be read before the change, so there is no value to return to.
    const steps = undoPlan([row({ before_json: null, after_json: JSON.stringify({ title: "New" }) })]);
    expect(steps).toEqual([]);
  });

  it("takes a created item off the site instead of deleting it", () => {
    const steps = undoPlan([row({ kind: "cms-create", target: "Testimonials:t-9", after_json: JSON.stringify({ name: "Ann" }) })]);
    expect(steps).toEqual([{ op: "unpublish", collection: "Testimonials", id: "t-9" }]);
  });

  it("ignores writes that are not content", () => {
    expect(undoPlan([row({ kind: "seo-tags", before_json: JSON.stringify({ title: "a" }) })])).toEqual([]);
  });
});

describe("reversing a turn", () => {
  it("applies the plan and records the reversal in the same ledger", async () => {
    const { database, sqlite } = site();
    const write = row({ before_json: JSON.stringify({ en: "Real estate" }), after_json: JSON.stringify({ en: "Real estate · Riviera Maya" }) });
    sqlite
      .prepare("INSERT INTO site_writes (id, site_id, connector, kind, target, before_json, after_json, published, author, created_at) VALUES (?, 'site-a', 'wix', ?, ?, ?, ?, 0, 'webmaster', ?)")
      .run(write.id, write.kind, write.target, write.before_json, write.after_json, write.created_at);

    const applied = vi.fn(async () => undefined);
    const siteRow = { id: "site-a", provider: "wix" } as unknown as Parameters<typeof revertWrites>[1];
    const reversed = await revertWrites(database, siteRow, [write.id], "owner", applied);

    expect(reversed.count).toBe(1);
    expect(reversed.reversed).toHaveLength(1);
    expect(applied).toHaveBeenCalledWith({ op: "update", collection: "SiteText", id: "row-1", data: { en: "Real estate" } }, siteRow, database);
    const ledger = sqlite.prepare("SELECT target, before_json, after_json, author FROM site_writes ORDER BY created_at").all() as {
      target: string;
      before_json: string;
      after_json: string;
      author: string;
    }[];
    expect(ledger).toHaveLength(2);
    expect(ledger[1]?.before_json).toContain("Riviera Maya");
    expect(ledger[1]?.author).toBe("owner");
  });

  it("reads the undo point a message carries", async () => {
    const { database, sqlite } = site();
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at, undo_writes) VALUES ('m1', 'site-a', 'assistant', 'Done', 'webmaster', ?, ?)")
      .run(new Date().toISOString(), JSON.stringify(["w1", "w2"]));
    expect(await readUndoPoint(database, "site-a", "m1")).toEqual(["w1", "w2"]);
    expect(await readUndoPoint(database, "site-a", "nope")).toEqual([]);
  });
});
