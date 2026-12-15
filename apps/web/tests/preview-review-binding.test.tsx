import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A preview opened without ?r= still binds the change's current ready review.
 *
 * Owners arrive from the chat and the toolbar without naming a review, so every stage, publish
 * and approve press must carry the ready review's id; the server refuses a press whose review is
 * unnamed. A failed or superseded review is history and must never be bound.
 */

const captured = vi.hoisted(() => ({
  stage: [] as unknown[][],
  release: [] as unknown[][],
  approve: [] as unknown[][],
}));

const state = vi.hoisted(() => ({ database: null as unknown as import("@/lib/d1").D1Database }));

vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/app/c/[customerId]/preview/actions", () => {
  const record = (bucket: unknown[][]) =>
    Object.assign(() => undefined, {
      bind: (_thisArg: unknown, ...args: unknown[]) => {
        bucket.push(args);
        return () => undefined;
      },
    });
  const noop = record([]);
  return {
    approvePendingAction: record(captured.approve),
    discardPendingAction: noop,
    releaseProposalAction: record(captured.release),
    retryPreviewAction: noop,
    retryPublishAction: noop,
    rollbackReleaseAction: noop,
    stageRevisionAction: record(captured.stage),
  };
});

const content = {
  contract: "content-v1" as const,
  digest: "",
  body: { settings: {}, menus: {}, entries: {} },
};

const identity = "rev-1111222233334444";

async function world() {
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready', 'emdash', 'owner/site')")
    .run();
  state.database = database;
  return { database, sqlite };
}

function revision() {
  return {
    identity,
    state: "prepared" as const,
    baseCommit: "db6e951",
    manifest: [],
    manifestTotal: 0,
    error: null,
    preparedAt: null,
  };
}

async function proposal(database: import("@/lib/d1").D1Database) {
  const { createProposal } = await import("@/lib/code-proposals");
  return createProposal(database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Put the place on the name's line",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "old", replace: "new" }],
    preview: null,
    revision: revision(),
    author: "owner",
  });
}

async function freezeForProposal(database: import("@/lib/d1").D1Database, proposalId: string) {
  const { freezeReview } = await import("@/lib/site-reviews");
  return freezeReview(database, { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never, {
    message: "Put the place on the name's line",
    proposalId,
    identity,
    baseCommit: "db6e951",
    author: "owner",
    calls: [],
    content,
  });
}

async function render(changeId: string) {
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId: changeId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element);
}

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  captured.stage.length = 0;
  captured.release.length = 0;
  captured.approve.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a preview page opened without ?r=", () => {
  it("binds the stage form to the change's ready review", async () => {
    const { database } = await world();
    const created = await proposal(database);
    const review = await freezeForProposal(database, created.id);

    const html = await render(created.id);

    expect(html).toContain("Stage this revision");
    expect(captured.stage).toEqual([["tenant-a", "site-a", created.id, review.id]]);
  });

  it("binds the publish form to the change's ready review", async () => {
    const { database } = await world();
    const created = await proposal(database);
    const { markStaged } = await import("@/lib/code-proposals");
    await markStaged(database, created.id, {
      branch: `change/${identity}`,
      revision: identity,
      sha: "sha-1",
      tree: "tree-1",
    });
    const review = await freezeForProposal(database, created.id);

    const html = await render(created.id);

    expect(html).toContain("Publish this revision");
    expect(captured.release).toEqual([["tenant-a", "site-a", created.id, review.id]]);
  });

  it("binds the approve form for a pending change to its ready review", async () => {
    const { database } = await world();
    const { createPending } = await import("@/lib/site-pending");
    const { freezeReview } = await import("@/lib/site-reviews");
    const change = await createPending(
      database,
      { id: "site-a", customer_id: "tenant-a", provider: "emdash" } as never,
      "Rename the heading",
      [
        {
          tool: "content_update",
          args: { collection: "SiteText", id: "row-1", data: { en: "New words" } },
          swaps: [{ find: "Old words", replace: "New words", all: true }],
          expect: { en: "Old words" },
        },
      ],
      "owner",
    );
    const review = await freezeReview(
      database,
      { id: "site-a", customer_id: "tenant-a", provider: "emdash", code_repo: "owner/site" } as never,
      {
        message: change.message,
        changeId: change.id,
        identity: "rev-held1234567890",
        baseCommit: "db6e951",
        author: "owner",
        calls: change.calls,
        content,
      },
    );

    const html = await render(change.id);

    expect(html).toContain("Approve and put it live");
    expect(captured.approve).toEqual([["tenant-a", "site-a", change.id, review.id]]);
  });

  it("does not bind a failed review", async () => {
    const { database, sqlite } = await world();
    const created = await proposal(database);
    const review = await freezeForProposal(database, created.id);
    sqlite.prepare("UPDATE site_reviews SET status = 'failed', error = 'preview failed' WHERE id = ?").run(review.id);

    const html = await render(created.id);

    expect(html).toContain("Stage this revision");
    expect(captured.stage).toEqual([["tenant-a", "site-a", created.id, null]]);
  });

  it("does not bind a superseded review", async () => {
    const { database, sqlite } = await world();
    const created = await proposal(database);
    const review = await freezeForProposal(database, created.id);
    sqlite.prepare("UPDATE site_reviews SET status = 'superseded' WHERE id = ?").run(review.id);

    const html = await render(created.id);

    expect(html).toContain("Stage this revision");
    expect(captured.stage).toEqual([["tenant-a", "site-a", created.id, null]]);
  });
});
