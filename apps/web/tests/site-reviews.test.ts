import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Durable review records owned by the dashboard.
 *
 * A review's content is frozen once into the dashboard's own row, with the exact canonical JSON
 * text and sha256 digest stored beside it. A preview read only restores those stored inputs to the
 * workspace — it never recaptures live CMS data. Earlier ready reviews are explicitly superseded;
 * publishing/published rows are untouched and old rows stay readable by id.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  /** The fake live content builder: counts calls and answers with whatever title it currently holds. */
  builder: { calls: 0, title: "Content A" },
  /** What the fake workspace currently holds for a revision. */
  heldDigest: null as string | null,
  requests: [] as { method: string; path: string; body: string | null }[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/review-content", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/review-content")>();
  const digestOf = async (text: string): Promise<string> => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  return {
    ...actual,
    buildReviewContent: async () => {
      state.builder.calls += 1;
      const body = { settings: { title: state.builder.title }, menus: {}, entries: {} };
      const text = actual.canonicalJson(body);
      return { contract: "content-v1", digest: await digestOf(text), body };
    },
  };
});

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

let database: import("@/lib/d1").D1Database;
let sqlite: Database.Database;
let site: import("@/lib/sites").SiteRow;

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  state.builder.calls = 0;
  state.builder.title = "Content A";
  state.heldDigest = null;
  state.requests = [];

  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'owner/site')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  state.database = database;
  const { readSiteById } = await import("@/lib/sites");
  site = (await readSiteById(database, "site-a"))!;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    state.requests.push({ method, path: url.pathname, body: typeof init?.body === "string" ? init.body : null });
    if (url.hostname !== "workspace.test") return new Response("Not found", { status: 404 });
    const headers = { "content-type": "application/json" };
    if (url.pathname.endsWith("/review-content")) {
      if (method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { digest?: string };
        state.heldDigest = body.digest ?? null;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
      }
      if (state.heldDigest) {
        return new Response(JSON.stringify({ identity: "rev", digest: state.heldDigest, bytes: 128 }), { status: 200, headers });
      }
      return new Response(JSON.stringify({ error: "this revision has no review content yet" }), { status: 404, headers });
    }
    if (url.pathname.includes("/preview/")) {
      return new Response("<!doctype html><html><body>the revision document</body></html>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-preview-revision": "rev-a",
          "x-preview-state": "prepared",
        },
      });
    }
    return new Response("Not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("freezing a review", () => {
  it("stores one row whose content_text hashes to content_digest, and a repeat returns the same row", async () => {
    const { freezeReview, reviewContent } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Edit the header",
      proposalId: "proposal-1",
      identity: "rev-aaaa1111bbbb2222",
      author: "owner",
    });

    expect(state.builder.calls).toBe(1);
    const rows = sqlite.prepare("SELECT * FROM site_reviews").all() as {
      id: string;
      status: string;
      source_json: string;
      content_contract: string;
      content_digest: string;
      content_text: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(review.id);
    expect(rows[0]!.status).toBe("ready");
    expect(rows[0]!.content_contract).toBe("content-v1");
    expect(rows[0]!.source_json).toBe(JSON.stringify({ identity: "rev-aaaa1111bbbb2222" }));
    expect(rows[0]!.content_digest).toBe(review.content_digest);
    expect(sha(rows[0]!.content_text)).toBe(rows[0]!.content_digest);
    expect(JSON.parse(rows[0]!.content_text)).toEqual({ settings: { title: "Content A" }, menus: {}, entries: {} });
    expect((await reviewContent(review)).body).toEqual({ settings: { title: "Content A" }, menus: {}, entries: {} });

    const again = await freezeReview(database, site, {
      message: "Edit the header again",
      proposalId: "proposal-1",
      identity: "rev-aaaa1111bbbb2222",
      author: "owner",
    });
    expect(again.id).toBe(review.id);
    expect(state.builder.calls).toBe(1);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM site_reviews").get() as { count: number }).count).toBe(1);
  });

  it("records a held change by change_id, resolves it by that id, and returns it on a repeat", async () => {
    const { freezeReview, reviewForProposal } = await import("@/lib/site-reviews");
    const input = {
      message: "Extend the offer",
      changeId: "change-1",
      identity: "rev-1234aaaa5678bbbb",
      author: "owner",
    };
    const first = await freezeReview(database, site, input);
    expect(first.proposal_id).toBeNull();
    expect(first.change_id).toBe("change-1");
    expect(state.builder.calls).toBe(1);

    const found = await reviewForProposal(database, site.id, "change-1", "rev-1234aaaa5678bbbb");
    expect(found?.id).toBe(first.id);
    expect(found?.content_digest).toBe(first.content_digest);

    const again = await freezeReview(database, site, input);
    expect(again.id).toBe(first.id);
    expect(state.builder.calls).toBe(1);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM site_reviews").get() as { count: number }).count).toBe(1);
  });

  it("never returns or revives a superseded row: a later freeze with the old digest inserts a new current row", async () => {
    const { freezeReview, readReview } = await import("@/lib/site-reviews");
    const bodyA = { contract: "content-v1" as const, digest: "", body: { settings: { title: "A" }, menus: {}, entries: {} } };
    const bodyB = { contract: "content-v1" as const, digest: "", body: { settings: { title: "B" }, menus: {}, entries: {} } };
    const input = { message: "Held change", changeId: "change-revive", identity: "rev-same", author: "owner" };
    const first = await freezeReview(database, site, { ...input, content: bodyA });
    const second = await freezeReview(database, site, { ...input, content: bodyB });
    expect((await readReview(database, first.id))!.status).toBe("superseded");

    const revived = await freezeReview(database, site, { ...input, content: bodyA });
    expect(revived.id).not.toBe(first.id);
    expect(revived.id).not.toBe(second.id);
    expect(revived.status).toBe("ready");
    expect(revived.content_digest).toBe(first.content_digest);
    // The superseded row stays superseded with its immutable content.
    const old = (await readReview(database, first.id))!;
    expect(old.status).toBe("superseded");
    expect(old.content_digest).toBe(first.content_digest);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM site_reviews").get() as { count: number }).count).toBe(3);
  });

  it("does not rebuild content when a review for the proposal and identity already exists", async () => {
    const { freezeReview } = await import("@/lib/site-reviews");
    const first = await freezeReview(database, site, {
      message: "Edit",
      proposalId: "proposal-2",
      identity: "rev-cccc3333dddd4444",
      author: "owner",
    });
    // Changing live CMS data cannot alter a review that was already frozen.
    state.builder.title = "Content B";
    const second = await freezeReview(database, site, {
      message: "Edit",
      proposalId: "proposal-2",
      identity: "rev-cccc3333dddd4444",
      author: "owner",
    });
    expect(second.id).toBe(first.id);
    expect(second.content_digest).toBe(first.content_digest);
    expect(second.content_text).toBe(first.content_text);
    expect(state.builder.calls).toBe(1);
  });

  it("supersedes earlier ready reviews, leaves publishing/published rows alone, and keeps old rows readable", async () => {
    const { freezeReview, readReview, currentReview } = await import("@/lib/site-reviews");
    const first = await freezeReview(database, site, { message: "One", proposalId: "p1", identity: "rev-1", author: "owner" });
    const second = await freezeReview(database, site, { message: "Two", proposalId: "p2", identity: "rev-2", author: "owner" });

    expect((await readReview(database, first.id))!.status).toBe("superseded");
    const old = (await readReview(database, first.id))!;
    expect(old.superseded_by).toBe(second.id);
    expect(old.finished_at).not.toBeNull();
    // Old rows stay readable by id with their immutable frozen content.
    expect(old.content_digest).toBe(first.content_digest);
    expect(old.content_text).toBe(first.content_text);
    expect((await currentReview(database, "site-a"))!.id).toBe(second.id);

    // A published row and a publishing row are never altered by a newer review.
    sqlite.prepare("UPDATE site_reviews SET status = 'published' WHERE id = ?").run(second.id);
    const third = await freezeReview(database, site, { message: "Three", proposalId: "p3", identity: "rev-3", author: "owner" });
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, second.id))!.superseded_by).toBeNull();

    sqlite.prepare("UPDATE site_reviews SET status = 'publishing' WHERE id = ?").run(third.id);
    const fourth = await freezeReview(database, site, { message: "Four", proposalId: "p4", identity: "rev-4", author: "owner" });
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, third.id))!.status).toBe("publishing");
    expect((await readReview(database, third.id))!.superseded_by).toBeNull();
    expect((await readReview(database, fourth.id))!.status).toBe("ready");

    // A ready row is still superseded when the next review is inserted.
    const fifth = await freezeReview(database, site, { message: "Five", proposalId: "p5", identity: "rev-5", author: "owner" });
    const superseded = (await readReview(database, fourth.id))!;
    expect(superseded.status).toBe("superseded");
    expect(superseded.superseded_by).toBe(fifth.id);
    expect((await readReview(database, second.id))!.status).toBe("published");
    expect((await readReview(database, third.id))!.status).toBe("publishing");
    expect((await currentReview(database, "site-a"))!.id).toBe(fifth.id);
  });
});

describe("restoring stored content", () => {
  it("writes the stored body to the workspace when it lacks the digest, and does nothing when it already holds it", async () => {
    const { freezeReview, restoreReviewContent, reviewContent } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Edit",
      proposalId: "proposal-restore",
      identity: "rev-7777aaaa8888bbbb",
      author: "owner",
    });
    const digest = review.content_digest!;
    state.requests = [];

    await expect(restoreReviewContent(database, site, review)).resolves.toEqual({ digest });
    expect(state.requests.map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /v1/workspace/revision/rev-7777aaaa8888bbbb/review-content",
      "POST /v1/workspace/revision/rev-7777aaaa8888bbbb/review-content",
    ]);
    const posted = JSON.parse(state.requests[1]!.body!) as { digest: string; content_text: string; content?: unknown };
    // The exact stored bytes travel beside the digest; nothing is re-parsed and re-encoded.
    expect(posted).toEqual({ digest, content_text: review.content_text });
    expect(sha(posted.content_text)).toBe(digest);
    expect(JSON.parse(posted.content_text)).toEqual((await reviewContent(review)).body);
    expect(posted.content).toBeUndefined();

    // The workspace now holds that digest: a restore asks once and writes nothing.
    state.requests = [];
    await expect(restoreReviewContent(database, site, review)).resolves.toEqual({ digest });
    expect(state.requests).toEqual([
      { method: "GET", path: "/v1/workspace/revision/rev-7777aaaa8888bbbb/review-content", body: null },
    ]);
  });

  it("returns the stored digest for a connected site without calling any workspace", async () => {
    const { freezeReview, restoreReviewContent } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Edit",
      proposalId: "proposal-connected",
      identity: "rev-9999cccc0000dddd",
      author: "owner",
    });
    state.requests = [];
    await expect(restoreReviewContent(database, { ...site, provider: "wix" }, review)).resolves.toEqual({
      digest: review.content_digest,
    });
    expect(state.requests).toEqual([]);
  });

  it("refuses a stored record whose bytes no longer match its digest", async () => {
    const { freezeReview, readReview, reviewContent } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Edit",
      proposalId: "proposal-corrupt",
      identity: "rev-corrupt",
      author: "owner",
    });
    sqlite.prepare("UPDATE site_reviews SET content_text = ? WHERE id = ?").run('{"settings":{}}', review.id);
    const corrupted = (await readReview(database, review.id))!;
    await expect(reviewContent(corrupted)).rejects.toThrow(/does not match its digest/);
  });
});

describe("preview reads never recapture live content", () => {
  it("a frame GET restores and uses digest A after the live CMS would build content B", async () => {
    const { createProposal } = await import("@/lib/code-proposals");
    const { freezeReview } = await import("@/lib/site-reviews");
    const proposal = await createProposal(database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Edit the header",
      branch: "",
      url: "",
      pull_request: false,
      files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px" }],
      preview: null,
      author: "owner",
      revision: { identity: "rev-a", state: "prepared", base_commit: "abc123", manifest: [], manifest_total: 0 } as never,
    });
    const review = await freezeReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      identity: "rev-a",
      author: "owner",
    });
    const digestA = review.content_digest!;
    expect(state.builder.calls).toBe(1);

    // The live CMS data changes so a fresh build would produce content B.
    state.builder.title = "Content B";
    state.requests = [];

    const { frameToken } = await import("@/lib/preview-frame-token");
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
    const token = await frameToken("tenant-a", proposal.id, review.id);
    const request = new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/frame?k=${token}&r=${review.id}`);
    const answer = await GET(request, { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id }) });

    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-source")).toBe("revision");
    expect(answer.headers.get("x-preview-content")).toBe(digestA);
    expect(state.builder.calls).toBe(1);
    const posted = state.requests.find((call) => call.method === "POST");
    expect(posted?.path).toBe("/v1/workspace/revision/rev-a/review-content");
    const body = JSON.parse(posted!.body!) as { digest: string; content_text: string };
    expect(body.digest).toBe(digestA);
    expect(JSON.parse(body.content_text).settings.title).toBe("Content A");
    expect(sha(body.content_text)).toBe(digestA);

    // The workspace now holds digest A: the next draw makes no write and still builds nothing.
    state.requests = [];
    const again = await GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/frame?k=${token}&r=${review.id}`),
      { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id }) },
    );
    expect(again.headers.get("x-preview-content")).toBe(digestA);
    expect(state.requests.filter((call) => call.method === "POST")).toEqual([]);
    expect(state.builder.calls).toBe(1);
  });
});

describe("claiming and settling a review", () => {
  it("claims a ready review exactly once and refuses every other status", async () => {
    const { freezeReview, claimReview, readReview } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Claim me",
      proposalId: "proposal-claim",
      identity: "rev-claim",
      author: "owner",
    });

    await expect(claimReview(database, "site-a", review.id)).resolves.toBe(true);
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    // A second claim cannot win the same review.
    await expect(claimReview(database, "site-a", review.id)).resolves.toBe(false);
    // Another site cannot claim it either.
    await expect(claimReview(database, "site-other", review.id)).resolves.toBe(false);

    for (const status of ["preparing", "publishing", "published", "failed", "superseded"] as const) {
      const other = await freezeReview(database, site, {
        message: `Status ${status}`,
        proposalId: `proposal-${status}`,
        identity: `rev-${status}`,
        author: "owner",
      });
      sqlite.prepare("UPDATE site_reviews SET status = ? WHERE id = ?").run(status, other.id);
      await expect(claimReview(database, "site-a", other.id)).resolves.toBe(false);
      expect((sqlite.prepare("SELECT status FROM site_reviews WHERE id = ?").get(other.id) as { status: string }).status).toBe(status);
    }
  });

  it("settles terminal outcomes with finished_at and error, and clears them when returning to ready, without touching content", async () => {
    const { freezeReview, claimReview, settleReview, readReview } = await import("@/lib/site-reviews");
    const review = await freezeReview(database, site, {
      message: "Settle me",
      proposalId: "proposal-settle",
      identity: "rev-settle",
      author: "owner",
    });
    const beforeText = review.content_text;
    const beforeDigest = review.content_digest;

    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    await settleReview(database, review.id, "published");
    let settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("published");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBeNull();
    expect(settled.content_text).toBe(beforeText);
    expect(settled.content_digest).toBe(beforeDigest);

    await settleReview(database, review.id, "failed", "the build failed");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("failed");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBe("the build failed");

    await settleReview(database, review.id, "ready");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("ready");
    expect(settled.finished_at).toBeNull();
    expect(settled.error).toBeNull();

    await settleReview(database, review.id, "superseded");
    settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("superseded");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBeNull();
    expect(settled.content_text).toBe(beforeText);
    expect(settled.content_digest).toBe(beforeDigest);
  });
});
