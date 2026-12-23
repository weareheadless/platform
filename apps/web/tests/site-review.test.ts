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
    const first = await proposal(database, "site-a", minutesAgo(20));
    const second = await proposal(database, "site-a2", minutesAgo(10));

    // A change on the other site is not merely hidden by a timestamp: it is not this site's.
    expect(await latestReview(database, "site-a")).toMatchObject({ kind: "code", id: first.id });
    expect(await latestReview(database, "site-a2")).toMatchObject({ kind: "code", id: second.id });
    expect(await latestReview(database, "site-b")).toBeNull();
  });

  it("moves to the newer source proposal, and the press is its revision", async () => {
    const { database } = world();
    const { latestReview, reviewPress } = await import("@/lib/site-review");
    await proposal(database, "site-a", minutesAgo(20));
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
  it("checks a code press against the site's newest proposal", async () => {
    const { database } = world();
    const { isCurrentReview } = await import("@/lib/site-review");
    const source = await proposal(database, "site-a", minutesAgo(10));
    expect(await isCurrentReview(database, "site-a", { kind: "code", id: source.id })).toBe(true);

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
    const { recordReview } = await import("@/lib/site-reviews");
    const { markStaged } = await import("@/lib/code-proposals");
    const change = await proposal(database, "site-a", minutesAgo(20), { identity: "rev-1111222233334444" });
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
      message: change.message,
      proposalId: change.id,
      identity: "rev-1111222233334444",
      baseCommit: "db6e951",
      author: "owner",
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
    const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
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
    const { recordReview, readReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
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
    const { recordReview, claimReview } = await import("@/lib/site-reviews");
    sqlite.prepare("UPDATE sites SET code_repo = 'owner/site' WHERE id = 'site-a'").run();
    const change = await proposal(database, "site-a", minutesAgo(20));
    const review = await recordReview(database, { id: "site-a", customer_id: "tenant-a", provider: "wix", code_repo: "owner/site" } as never, {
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

describe("the press actions keep their exact redirects and sentences", () => {
  it("publish refuses a foreign change with a plain editor redirect and its sentence", async () => {
    const { database, sqlite } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const other = await proposal(database, "site-a2", minutesAgo(20));

    await expect(publishRevisionAction("tenant-a", "site-a", other.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected).toEqual(["/c/tenant-a/site/site-a/edit"]);
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages).toEqual([{ body: "That change is not on this site, so nothing was published." }]);
  });

  it("publish refuses a decided change through the editor's refused query", async () => {
    const { database, sqlite } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    sqlite.prepare("UPDATE code_proposals SET status = 'withdrawn' WHERE id = ?").run(change.id);

    await expect(publishRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const sentence = "That change is withdrawn, so there is nothing to publish.";
    expect(state.redirected).toEqual([`/c/tenant-a/site/site-a/edit?refused=${encodeURIComponent(sentence)}`]);
    const messages = sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages).toEqual([{ body: `Publish refused: ${sentence}` }]);
  });

  it("publish refuses a stale change and a mismatched review with the same query shape", async () => {
    const { database } = world();
    const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));
    await proposal(database, "site-a", minutesAgo(10), { identity: "rev-9999aaaabbbbcccc" });
    const stale = "That change is no longer the one waiting on this site, so nothing was published. Look at the change that is waiting now.";

    await expect(publishRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected.at(-1)).toBe(`/c/tenant-a/site/site-a/edit?refused=${encodeURIComponent(stale)}`);

    state.redirected.length = 0;
    const current = await proposal(database, "site-a", minutesAgo(5), { identity: "rev-5555aaaabbbbcccc" });
    const mismatched = "That review is not this change's preview, so nothing was published. Reload the workspace and look at the change that is waiting now.";
    await expect(publishRevisionAction("tenant-a", "site-a", current.id, "not-a-review")).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected).toEqual([`/c/tenant-a/site/site-a/edit?refused=${encodeURIComponent(mismatched)}`]);
  });

  it("stage refuses a foreign, decided or stale change back to the plain editor URL", async () => {
    const { database, sqlite } = world();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const other = await proposal(database, "site-a2", minutesAgo(20));
    await expect(stageRevisionAction("tenant-a", "site-a", other.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected).toEqual(["/c/tenant-a/site/site-a/edit"]);
    expect((sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").get() as { body: string }).body).toBe(
      "That change is not on this site, so nothing was committed.",
    );

    state.redirected.length = 0;
    const change = await proposal(database, "site-a", minutesAgo(15));
    sqlite.prepare("UPDATE code_proposals SET status = 'withdrawn' WHERE id = ?").run(change.id);
    await expect(stageRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected).toEqual(["/c/tenant-a/site/site-a/edit"]);
    expect((sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").get() as { body: string }).body).toBe(
      "Staging refused: that change is withdrawn, so there is nothing to commit.",
    );

    state.redirected.length = 0;
    const current = await proposal(database, "site-a", minutesAgo(10), { identity: "rev-9999aaaabbbbcccc" });
    await proposal(database, "site-a", minutesAgo(5), { identity: "rev-5555aaaabbbbcccc" });
    await expect(stageRevisionAction("tenant-a", "site-a", current.id)).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.redirected).toEqual(["/c/tenant-a/site/site-a/edit"]);
    expect((sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").get() as { body: string }).body).toBe(
      "Staging refused: that change is no longer the one waiting on this site, so nothing was committed. Look at the change that is waiting now.",
    );
  });

  it("stage sends a staging failure to the preview page with the review id and reason", async () => {
    const { database, sqlite } = world();
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
    const change = await proposal(database, "site-a", minutesAgo(20));

    await expect(stageRevisionAction("tenant-a", "site-a", change.id)).rejects.toThrow(/NEXT_REDIRECT/);
    const error = "This site has no repository mapped, so there is nothing to stage.";
    const query = new URLSearchParams({ refused: error }).toString();
    expect(state.redirected).toEqual([`/c/tenant-a/preview/${change.id}?${query}`]);
    expect((sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").get() as { body: string }).body).toBe(
      `Staging refused: ${error}`,
    );
  });
});
