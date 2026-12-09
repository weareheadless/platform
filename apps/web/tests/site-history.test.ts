import { describe, expect, it } from "vitest";

import { describeWrite, lastChange, readHistory } from "@/lib/site-history";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The change history: every write the connector made, grouped into the turn that made it, with
 * the fields it changed. This is what the rollback buttons read — including the changes made
 * before a message carried an undo point, which is why the owner could see no button.
 */

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix')")
    .run();
  return { database, sqlite };
}

let seq = 0;
function write(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  over: Partial<{ kind: string; target: string; before: unknown; after: unknown; at: string; author: string; published: number }>,
) {
  seq += 1;
  const id = `w-${seq}`;
  sqlite
    .prepare(
      "INSERT INTO site_writes (id, site_id, connector, kind, target, before_json, after_json, published, author, created_at) VALUES (?, 'site-a', 'wix', ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      over.kind ?? "cms-item",
      over.target ?? "SiteText:row-1",
      over.before === undefined ? null : JSON.stringify(over.before),
      JSON.stringify(over.after ?? {}),
      over.published ?? 0,
      over.author ?? "webmaster",
      over.at ?? new Date().toISOString(),
    );
  return id;
}

describe("the change history", () => {
  it("names only the fields the write changed, and hides the provider's own", () => {
    const edits = describeWrite({
      id: "w",
      kind: "cms-item",
      target: "SiteText:row-1",
      before_json: JSON.stringify({ _id: "row-1", _createdDate: "2020", en: "Susi MacDonald", es: "Susi MacDonald", key: "wordmark" }),
      after_json: JSON.stringify({ en: "Susi MacDonald · Riviera Maya" }),
      published: 0,
      created_at: new Date().toISOString(),
    });
    expect(edits).toEqual([{ label: "SiteText · en", before: "Susi MacDonald", after: "Susi MacDonald · Riviera Maya" }]);
  });

  it("groups the writes a turn made into one entry, newest first", async () => {
    const { database, sqlite } = world();
    const old = write(sqlite, {
      at: "2026-12-09T21:30:00.000Z",
      after: { en: "Older" },
      before: { en: "Oldest" },
    });
    const turn = [
      write(sqlite, { at: "2026-12-09T21:37:16.100Z", after: { en: "Real estate" }, before: { en: "Real Estate" } }),
      write(sqlite, { at: "2026-12-09T21:37:19.900Z", after: { wordmark: "Susi" }, before: { wordmark: "Susi MacDonald" } }),
    ];
    const entries = await readHistory(database, "site-a", 10);
    expect(entries).toHaveLength(2);
    // Ids to reverse, newest first; edits read in the order they happened.
    expect(entries[0]?.ids).toEqual([turn[1], turn[0]]);
    expect(entries[0]?.edits.map((edit) => edit.label)).toEqual(["SiteText · en", "SiteText · wordmark"]);
    expect(entries[1]?.ids).toEqual([old]);
  });

  it("names a change with the sentence the assistant said, not the field name", async () => {
    const { database, sqlite } = world();
    const id = write(sqlite, { at: "2026-12-09T21:37:16.100Z" });
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at, undo_writes) VALUES ('m1', 'site-a', 'assistant', ?, 'webmaster', ?, ?)")
      .run("Put the place on the name's line. I have not released anything.", "2026-12-09T21:37:25.000Z", JSON.stringify([id]));
    const [entry] = await readHistory(database, "site-a", 5);
    expect(entry?.title).toBe("Put the place on the name's line.");
  });

  it("still names a change made before a message carried its writes", async () => {
    const { database, sqlite } = world();
    write(sqlite, { at: "2026-12-09T21:37:16.100Z", target: "SiteText:row-1", after: { en: "Real estate" }, before: { en: "Real Estate" } });
    sqlite
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES ('m2', 'site-a', 'assistant', ?, 'webmaster', ?)")
      .run("The line under your name now reads Real estate.", "2026-12-09T21:37:25.000Z");
    const [entry] = await readHistory(database, "site-a", 5);
    expect(entry?.title).toBe("The line under your name now reads Real estate.");
  });

  it("offers the newest change as the one to roll back", async () => {
    const { database, sqlite } = world();
    const newest = write(sqlite, { at: "2026-12-09T21:37:16.100Z" });
    write(sqlite, { at: "2026-12-09T20:00:00.000Z" });
    expect((await lastChange(database, "site-a"))?.ids).toEqual([newest]);
  });

  it("says what a publish did, and what a new item was", async () => {
    expect(
      describeWrite({
        id: "w",
        kind: "cms-item",
        target: "Testimonials:t-1",
        before_json: null,
        after_json: JSON.stringify({ published: true }),
        published: 1,
        created_at: new Date().toISOString(),
      }),
    ).toEqual([{ label: "Testimonials", before: "not published", after: "published" }]);

    expect(
      describeWrite({
        id: "w",
        kind: "cms-create",
        target: "Testimonials:t-9",
        before_json: null,
        after_json: JSON.stringify({ name: "Ann" }),
        published: 0,
        created_at: new Date().toISOString(),
      }),
    ).toEqual([{ label: "New item in Testimonials", before: "", after: "Ann" }]);
  });
});
