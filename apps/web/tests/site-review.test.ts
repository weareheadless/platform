import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One review per site.
 *
 * A source change and a content change live in different tables, so reading them separately let
 * the window draw one while the press published another — and, because the old read was by
 * customer, a change belonging to a different site of the same customer could be the one offered.
 * These tests hold the choice: site-scoped, newest first, and the same answer at the server when
 * a press arrives from a page that has gone stale.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  redirected: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    state.redirected.push(target);
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));

type Revision = {
  identity: string;
  state: "prepared";
  baseCommit: string;
  manifest: { path: string; change: string }[];
  manifestTotal: number;
  error: null;
  preparedAt: null;
};

const revision = (identity: string): Revision => ({
  identity,
  state: "prepared",
  baseCommit: "db6e951",
  manifest: [],
  manifestTotal: 0,
  error: null,
  preparedAt: null,
});

const swap = { find: "Alpha", replace: "Alpha changed", all: true };
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite.prepare("INSERT INTO customers (id, name) VALUES ('tenant-b', 'Other tenant')").run();
  for (const [id, customer, url] of [
    ["site-a", "tenant-a", "https://a.example.com"],
    ["site-a2", "tenant-a", "https://a2.example.com"],
    ["site-b", "tenant-b", "https://b.example.com"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES (?, ?, ?, 'ready', 'wix')")
      .run(id, customer, url);
  }
  state.database = database;
  state.sqlite = sqlite;
  state.redirected.length = 0;
  return { database, sqlite };
}

/** A pending change whose sketch substitutes one word. */
async function pending(database: import("@/lib/d1").D1Database, siteId: string, at: string) {
  const { createPending } = await import("@/lib/site-pending");
  const change = await createPending(
    database,
    { id: siteId, customer_id: "tenant-a", provider: "wix" } as never,
    `A change on ${siteId}`,
    [{ tool: "content_update", args: { collection: "SiteText", id: "row-1", data: { en: "Alpha changed" } }, swaps: [swap], expect: { en: "Alpha" } }],
    "owner",
  );
  state.sqlite.prepare("UPDATE pending_changes SET created_at = ? WHERE id = ?").run(at, change.id);
  return change;
}

async function proposal(database: import("@/lib/d1").D1Database, siteId: string, at: string, options: { identity?: string; branch?: string } = {}) {
  const { createProposal } = await import("@/lib/code-proposals");
  const created = await createProposal(database, {
    site_id: siteId,
    customer_id: "tenant-a",
    message: `A source change on ${siteId}`,
    branch: options.branch ?? "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px;\n+ gap: 12px;" }],
    preview: { html: [] },
    revision: revision(options.identity ?? "rev-1111222233334444"),
    author: "owner",
  });
  state.sqlite.prepare("UPDATE code_proposals SET created_at = ? WHERE id = ?").run(at, created.id);
  return created;
}

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the review a site is holding", () => {
  it("is scoped by site, so two sites under one customer never share a change", async () => {
    const { database } = world();
    const { latestReview } = await import("@/lib/site-review");
    const { latestPending } = await import("@/lib/site-pending");
    const first = await pending(database, "site-a", minutesAgo(20));
    const second = await pending(database, "site-a2", minutesAgo(10));

    expect((await latestPending(database, "site-a"))?.id).toBe(first.id);
    expect((await latestPending(database, "site-a2"))?.id).toBe(second.id);

    // A change on the other site is not merely hidden by a timestamp: it is not this site's.
    expect(await latestReview(database, "site-a")).toMatchObject({ kind: "pending", id: first.id });
    expect(await latestReview(database, "site-a2")).toMatchObject({ kind: "pending", id: second.id });
    expect(await latestReview(database, "site-b")).toBeNull();
  });

  it("picks the newest of a source proposal and a content change, and one only", async () => {
    const { database } = world();
    const { latestReview, reviewPress } = await import("@/lib/site-review");
    const earlier = await proposal(database, "site-a", minutesAgo(20));
    const later = await pending(database, "site-a", minutesAgo(10));

    const review = await latestReview(database, "site-a");
    expect(review).toMatchObject({ kind: "pending", id: later.id, drawable: true });
    expect(review?.id).not.toBe(earlier.id);
    expect(reviewPress(review)).toEqual({ kind: "approve", id: later.id, reviewId: null });
  });

  it("moves to the newer source proposal, and the press is its revision", async () => {
    const { database } = world();
    const { latestReview, reviewPress } = await import("@/lib/site-review");
    await pending(database, "site-a", minutesAgo(20));
    const later = await proposal(database, "site-a", minutesAgo(10), { identity: "rev-aaaabbbbccccdddd" });

    const review = await latestReview(database, "site-a");
    expect(review).toMatchObject({ kind: "code", id: later.id });
    // A workspace proposal has no branch yet, so the one press is the stage.
    expect(reviewPress(review)).toEqual({ kind: "stage", id: later.id, short: "aaaabbbb", reviewId: null });
  });

  it("offers no press for a proposal that has no revision to publish", async () => {
    const { database } = world();
    const { createProposal } = await import("@/lib/code-proposals");
    const { latestReview, reviewPress } = await import("@/lib/site-review");
    await createProposal(database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "A change with nothing to show yet",
      branch: "",
      url: "",
      pull_request: false,
      files: [],
      preview: { html: [] },
      revision: null,
      author: "owner",
    });
    const review = await latestReview(database, "site-a");
    expect(review).toMatchObject({ kind: "code", drawable: false });
    expect(reviewPress(review)).toBeNull();
  });

  it("offers the publish press once that revision is staged on its own branch", async () => {
    const { database } = world();
    const { createProposal, markStaged } = await import("@/lib/code-proposals");
    const { latestReview, reviewPress } = await import("@/lib/site-review");
    const created = await createProposal(database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "A staged source change",
      branch: "",
      url: "",
      pull_request: false,
      files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px;\n+ gap: 12px;" }],
      preview: { html: [] },
      revision: { identity: "rev-aaaabbbbccccdddd", state: "prepared", baseCommit: "db6e951", manifest: [], manifestTotal: 0, error: null, preparedAt: null },
      author: "owner",
    });
    await markStaged(database, created.id, {
      branch: "change/rev-aaaabbbbccccdddd",
      revision: "rev-aaaabbbbccccdddd",
      sha: "sha-1",
      tree: "tree-1",
    });
    expect(reviewPress(await latestReview(database, "site-a"))).toEqual({
      kind: "publish",
      id: created.id,
      short: "aaaabbbb",
      reviewId: null,
    });
  });
});

describe("the publish press is checked on the server", () => {
  it("refuses a pending change belonging to another site, and says so", async () => {
    const { database } = world();
    const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
    const other = await pending(database, "site-a2", minutesAgo(20));

    await expect(approvePendingAction("tenant-a", "site-a", other.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is not on this site, so nothing was applied.");
    expect(state.sqlite.prepare("SELECT status FROM pending_changes WHERE id = ?").get(other.id)).toMatchObject({ status: "pending" });
  });

  it("refuses a change that is no longer pending, and says what it is", async () => {
    const { database } = world();
    const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await pending(database, "site-a", minutesAgo(20));
    state.sqlite.prepare("UPDATE pending_changes SET status = 'withdrawn' WHERE id = ?").run(change.id);

    await expect(approvePendingAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is withdrawn, so there is nothing to approve.");
  });

  it("refuses a superseded change from a stale page, so it cannot be published", async () => {
    const { database } = world();
    const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
    const stale = await pending(database, "site-a", minutesAgo(20));
    const current = await pending(database, "site-a", minutesAgo(10));

    await expect(approvePendingAction("tenant-a", "site-a", stale.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is superseded, so there is nothing to approve.");
    expect(state.sqlite.prepare("SELECT status FROM pending_changes WHERE id = ?").get(stale.id)).toMatchObject({ status: "superseded" });
    expect(state.sqlite.prepare("SELECT status FROM pending_changes WHERE id = ?").get(current.id)).toMatchObject({ status: "pending" });
  });

  it("keeps code and content as separate approvals, each checked against its own newest record", async () => {
    const { database } = world();
    const { isCurrentReview } = await import("@/lib/site-review");
    const held = await pending(database, "site-a", minutesAgo(20));
    const source = await proposal(database, "site-a", minutesAgo(10));

    // A newer code proposal does not block the waiting content draft, and vice versa.
    expect(await isCurrentReview(database, "site-a", { kind: "pending", id: held.id })).toBe(true);
    expect(await isCurrentReview(database, "site-a", { kind: "code", id: source.id })).toBe(true);

    // Within each kind, a newer record still makes the older one stale.
    const newerPending = await pending(database, "site-a", minutesAgo(5));
    expect(await isCurrentReview(database, "site-a", { kind: "pending", id: held.id })).toBe(false);
    expect(await isCurrentReview(database, "site-a", { kind: "pending", id: newerPending.id })).toBe(true);
    const newerProposal = await proposal(database, "site-a", minutesAgo(1), { identity: "rev-9999aaaabbbbcccc" });
    expect(await isCurrentReview(database, "site-a", { kind: "code", id: source.id })).toBe(false);
    expect(await isCurrentReview(database, "site-a", { kind: "code", id: newerProposal.id })).toBe(true);
  });

  it("refuses a proposal belonging to another site, and says so", async () => {
    const { database } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const other = await proposal(database, "site-a2", minutesAgo(20));

    await expect(publishRevisionAction("tenant-a", "site-a", other.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is not on this site, so nothing was published.");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toMatchObject({ n: 0 });
  });

  it("refuses a proposal that is no longer proposed, and says what it is", async () => {
    const { database } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    state.sqlite.prepare("UPDATE code_proposals SET status = 'withdrawn' WHERE id = ?").run(change.id);

    await expect(publishRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is withdrawn, so there is nothing to publish.");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toMatchObject({ n: 0 });
  });

  it("refuses a proposal the site has moved past, so a stale page cannot publish it", async () => {
    const { database } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    await proposal(database, "site-a", minutesAgo(10), { identity: "rev-9999aaaabbbbcccc" });

    await expect(publishRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("no longer the one waiting on this site");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toMatchObject({ n: 0 });
  });
});

describe("the stage press is checked on the server", () => {
  it("refuses a proposal belonging to another site, and says so", async () => {
    const { database } = world();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const other = await proposal(database, "site-a2", minutesAgo(20));

    await expect(stageRevisionAction("tenant-a", "site-a", other.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("That change is not on this site, so nothing was committed.");
    expect(state.sqlite.prepare("SELECT staged_revision FROM code_proposals WHERE id = ?").get(other.id)).toMatchObject({ staged_revision: null });
  });

  it("refuses a proposal that is no longer proposed, and says what it is", async () => {
    const { database } = world();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    state.sqlite.prepare("UPDATE code_proposals SET status = 'withdrawn' WHERE id = ?").run(change.id);

    await expect(stageRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("that change is withdrawn, so there is nothing to commit.");
    expect(state.sqlite.prepare("SELECT staged_revision FROM code_proposals WHERE id = ?").get(change.id)).toMatchObject({ staged_revision: null });
  });

  it("refuses a proposal the site has moved past, so a stale page cannot branch it", async () => {
    const { database } = world();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    await proposal(database, "site-a", minutesAgo(10), { identity: "rev-9999aaaabbbbcccc" });

    await expect(stageRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("no longer the one waiting on this site, so nothing was committed.");
    expect(state.sqlite.prepare("SELECT staged_revision FROM code_proposals WHERE id = ?").get(change.id)).toMatchObject({ staged_revision: null });
  });

  it("accepts the ready review id named by the page for a hosted repository change", async () => {
    const { database, sqlite } = world();
    sqlite.prepare("UPDATE sites SET provider = 'emdash', code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const { freezeReview } = await import("@/lib/site-reviews");
    const { markStaged } = await import("@/lib/code-proposals");
    const change = await proposal(database, "site-a", minutesAgo(20), { identity: "rev-1111222233334444" });
    const review = await freezeReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: change.message,
      proposalId: change.id,
      identity: "rev-1111222233334444",
      baseCommit: "db6e951",
      author: "owner",
      calls: [],
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    await markStaged(database, change.id, {
      branch: "change/rev-1111222233334444",
      revision: "rev-1111222233334444",
      sha: "sha-1",
      tree: "tree-1",
    });

    await expect(stageRevisionAction("tenant-a", "site-a", change.id, review.id)).resolves.toBeUndefined();
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Ready to publish:");
    expect(messages.map((message) => message.body).join("\n")).not.toContain("must be named exactly");
  });
});

describe("a publish press binds the stored review", () => {
  it("refuses a publish press whose review was already claimed, before starting a release", async () => {
    const { database, sqlite } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const { freezeReview, claimReview, readReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await freezeReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
      message: change.message,
      proposalId: change.id,
      identity: "rev-1111222233334444",
      author: "owner",
    });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);

    await expect(publishRevisionAction("tenant-a", "site-a", change.id, review.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get() as { n: number }).n).toBe(0);
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("already been published or replaced");
  });

  it("claims the review before starting the operation, and fails it honestly when the release preflight refuses", async () => {
    const { database, sqlite } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const { freezeReview, readReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await freezeReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
      message: change.message,
      proposalId: change.id,
      identity: "rev-1111222233334444",
      author: "owner",
    });

    /* The publish press now creates the durable operation and runs the code preflight there.
       That preflight refuses this unstaged proposal before any merge or release row, and the
       operation records the honest failure on the claimed review rather than returning it to
       ready for a blind replay. The action itself finishes normally (a queued publish has no
       synchronous result to redirect on). */
    await expect(publishRevisionAction("tenant-a", "site-a", change.id, review.id)).resolves.toBeUndefined();
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get() as { n: number }).n).toBe(0);
    const settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("failed");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toContain("has not been staged");
    const operation = await database.prepare("SELECT status, error FROM publish_operations WHERE site_id = 'site-a'").first<{ status: string; error: string }>();
    expect(operation).toMatchObject({ status: "failed" });
    expect(operation?.error).toContain("has not been staged");
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Publish failed:");
  });

  it("the proposal page's release press refuses a claimed review and starts no release", async () => {
    const { database, sqlite } = world();
    const { releaseProposalAction } = await import("@/app/c/[customerId]/preview/actions");
    const { freezeReview, claimReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await freezeReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
      message: change.message,
      proposalId: change.id,
      identity: "rev-1111222233334444",
      author: "owner",
    });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);

    await expect(releaseProposalAction("tenant-a", "site-a", change.id, review.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get() as { n: number }).n).toBe(0);
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("already been published or replaced");
  });
});
