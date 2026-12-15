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

function seedProposal(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  over: { id: string; site?: string; customer?: string; message: string },
) {
  sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, author, created_at) VALUES (?, ?, ?, ?, 'main', '', 0, '[]', 'released', 'owner', '2026-12-09T20:00:00Z')",
    )
    .run(over.id, over.site ?? "site-a", over.customer ?? "tenant-a", over.message);
}

function seedReview(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  over: { id: string; site?: string; customer?: string; proposal: string | null },
) {
  sqlite
    .prepare(
      "INSERT INTO site_reviews (id, site_id, customer_id, status, proposal_id, created_at) VALUES (?, ?, ?, 'published', ?, '2026-12-09T20:00:00Z')",
    )
    .run(over.id, over.site ?? "site-a", over.customer ?? "tenant-a", over.proposal);
}

function seedRelease(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  over: {
    id: string;
    site?: string;
    proposal?: string | null;
    state?: string;
    kind?: string;
    created?: string;
    finished?: string | null;
    review?: string | null;
    restores?: string | null;
  },
) {
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, state, requested_by, created_at, finished_at, kind, restores, review_id) VALUES (?, ?, ?, 'owner/site', 'main', ?, 'owner', ?, ?, ?, ?, ?)",
    )
    .run(
      over.id,
      over.site ?? "site-a",
      over.proposal ?? null,
      over.state ?? "succeeded",
      over.created ?? "2026-12-09T20:00:00Z",
      over.finished ?? "2026-12-09T20:00:00Z",
      over.kind ?? "release",
      over.restores ?? null,
      over.review ?? null,
    );
}

describe("releases in the change history", () => {
  it("merges successful releases and rollbacks with writes, newest finished first, and stays on one site", async () => {
    const { database, sqlite } = world();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-b', 'tenant-a', 'https://other.invalid', 'ready', 'wix')")
      .run();
    seedProposal(sqlite, { id: "p1", message: "Put Riviera Maya under your name" });
    seedProposal(sqlite, { id: "p-other", site: "site-b", message: "Another site's change" });
    seedReview(sqlite, { id: "rev-1", proposal: "p1" });
    seedReview(sqlite, { id: "rev-other", site: "site-b", proposal: "p-other" });

    const writeId = write(sqlite, { at: "2026-12-09T21:37:16.100Z", after: { en: "Real estate" }, before: { en: "Real Estate" } });
    seedRelease(sqlite, {
      id: "rel-1",
      proposal: "p1",
      review: "rev-1",
      created: "2026-12-09T22:00:00.000Z",
      finished: "2026-12-09T22:04:00.000Z",
    });
    seedRelease(sqlite, {
      id: "rel-failed",
      proposal: "p1",
      state: "failed",
      created: "2026-12-09T22:10:00.000Z",
      finished: "2026-12-09T22:11:00.000Z",
    });
    seedRelease(sqlite, {
      id: "rel-running",
      proposal: "p1",
      state: "running",
      created: "2026-12-09T22:12:00.000Z",
      finished: null,
    });
    seedRelease(sqlite, {
      id: "rel-other",
      site: "site-b",
      proposal: "p-other",
      review: "rev-other",
      created: "2026-12-09T22:20:00.000Z",
      finished: "2026-12-09T22:21:00.000Z",
    });
    seedRelease(sqlite, {
      id: "rel-rollback",
      kind: "rollback",
      restores: "rel-1",
      created: "2026-12-09T23:00:00.000Z",
      finished: "2026-12-09T23:05:00.000Z",
    });

    const entries = await readHistory(database, "site-a", 10);
    expect(entries.map((entry) => entry.at)).toEqual([
      "2026-12-09T23:05:00.000Z",
      "2026-12-09T22:04:00.000Z",
      "2026-12-09T21:37:16.100Z",
    ]);
    expect(entries.map((entry) => entry.kind)).toEqual(["release", "release", "change"]);

    const rollback = entries[0];
    if (!rollback || rollback.kind !== "release") throw new Error("expected rollback release entry");
    expect(rollback.releaseKind).toBe("rollback");
    expect(rollback.status).toBe("rollback");
    expect(rollback.title).toMatch(/rolled back/i);
    expect(rollback.ids).toEqual([]);
    expect(rollback.href).toBeNull();

    const released = entries[1];
    if (!released || released.kind !== "release") throw new Error("expected release entry");
    expect(released.title).toBe("Put Riviera Maya under your name");
    expect(released.status).toBe("published");
    expect(released.releaseKind).toBe("release");
    expect(released.ids).toEqual([]);
    expect(released.proposalId).toBe("p1");
    expect(released.reviewId).toBe("rev-1");
    expect(released.href).toBe("/c/tenant-a/preview/p1?r=rev-1");
    expect(entries[2]!.ids).toEqual([writeId]);
    expect(JSON.stringify(entries)).not.toContain("Another site's change");
    expect(JSON.stringify(entries)).not.toContain("rel-failed");
    expect(JSON.stringify(entries)).not.toContain("rel-running");
  });

  it("does not link a release to a review belonging to another site", async () => {
    const { database, sqlite } = world();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-b', 'tenant-a', 'https://other.invalid', 'ready', 'wix')")
      .run();
    seedProposal(sqlite, { id: "p1", message: "New headline" });
    seedReview(sqlite, { id: "rev-other", site: "site-b", proposal: "p1" });
    seedRelease(sqlite, {
      id: "rel-1",
      proposal: "p1",
      review: "rev-other",
      created: "2026-12-09T22:00:00.000Z",
      finished: "2026-12-09T22:04:00.000Z",
    });
    const [entry] = await readHistory(database, "site-a", 5);
    if (entry?.kind !== "release") throw new Error("expected release entry");
    expect(entry.reviewId).toBeNull();
    expect(entry.href).toBe("/c/tenant-a/preview/p1");
  });

  it("never offers connector undo for a release, and refuses a stale undo when a release finished after the last write", async () => {
    const { database, sqlite } = world();
    write(sqlite, { at: "2026-12-09T21:37:16.100Z" });
    seedProposal(sqlite, { id: "p1", message: "New headline" });
    seedRelease(sqlite, {
      id: "rel-1",
      proposal: "p1",
      created: "2026-12-09T22:00:00.000Z",
      finished: "2026-12-09T22:04:00.000Z",
    });

    expect(await lastChange(database, "site-a")).toBeNull();
    const [entry] = await readHistory(database, "site-a", 1);
    expect(entry?.kind).toBe("release");

    const later = write(sqlite, { at: "2026-12-09T22:30:00.000Z" });
    expect((await lastChange(database, "site-a"))?.ids).toEqual([later]);
  });

  it("a release on another site does not block this site's last change", async () => {
    const { database, sqlite } = world();
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-b', 'tenant-a', 'https://other.invalid', 'ready', 'wix')")
      .run();
    const newest = write(sqlite, { at: "2026-12-09T21:37:16.100Z" });
    seedRelease(sqlite, {
      id: "rel-other",
      site: "site-b",
      created: "2026-12-09T22:00:00.000Z",
      finished: "2026-12-09T22:04:00.000Z",
    });
    expect((await lastChange(database, "site-a"))?.ids).toEqual([newest]);
  });
});
