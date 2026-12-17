import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

import { POST } from "@/app/api/internal/site-revision/route";
import { MAX_REVISION_BYTES, sweepReviewBranches } from "@/lib/site-revision";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const PLATFORM = "platform-token-fixture";
const GITHUB = "github-code-token-fixture";
const BASE = "1".repeat(40);
const BASE_TREE = "2".repeat(40);
const IDENTITY = "rev-abc123";
const REPO = "owner/fixture-site";

type Reply = { status: number; json?: unknown };
type Call = { url: string; method: string; headers: Headers; body: unknown };

let replies: Reply[] = [];
let calls: Call[] = [];

function reply(status: number, json?: unknown): Reply {
  return { status, json };
}

function stubFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      let body: unknown = null;
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
      const next = replies.shift();
      if (!next) return new Response("unexpected request", { status: 500 });
      return new Response(next.json === undefined ? null : JSON.stringify(next.json), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

function seedSite(options: { workspaceId?: string | null; repo?: string | null; customerId?: string; siteId?: string } = {}): void {
  const customerId = options.customerId ?? "cust-1";
  const siteId = options.siteId ?? "site-1";
  const repo = options.repo === undefined ? REPO : options.repo;
  const made = testDatabase();
  state.database = made.database;
  seedCustomer(made.sqlite, customerId);
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo, created_at, updated_at) VALUES (?, ?, 'Fixture', 'https://fixture.test', 'ready', 'wix', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(siteId, customerId, repo);
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES (?, ?, 'https://workspace.test/v1/workspace', 'bearer-fixture', NULL, NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(siteId, options.workspaceId === undefined ? "susimacdonald" : options.workspaceId);
}

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerId: "cust-1",
    workspaceId: "susimacdonald",
    identity: IDENTITY,
    baseCommit: BASE,
    files: [{ path: "src/pages/index.astro", contentBase64: Buffer.from("<h1>Hi</h1>").toString("base64") }],
    ...overrides,
  };
}

function request(payload: unknown, token: string | null = PLATFORM): Request {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  headers["content-type"] = "application/json";
  return new Request("https://platform.test/api/internal/site-revision", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

beforeEach(() => {
  env.clear();
  env.set("PLATFORM_INTERNAL_TOKEN", PLATFORM);
  env.set("GITHUB_CODE_TOKEN", GITHUB);
  replies = [];
  calls = [];
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/site-revision", () => {
  it("refuses missing, wrong or unconfigured platform bearers", async () => {
    seedSite();
    expect((await POST(request(body(), null))).status).toBe(401);
    expect((await POST(request(body(), "wrong"))).status).toBe(403);
    expect(calls).toHaveLength(0);

    env.delete("PLATFORM_INTERNAL_TOKEN");
    const unconfigured = await POST(request(body()));
    expect(unconfigured.status).toBe(500);
    expect(await unconfigured.json()).toEqual({ error: "platform_token_not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("rejects malformed bodies, identities, base commits, paths, content and oversized revisions before GitHub", async () => {
    const bad: Array<[unknown, string]> = [
      [null, "bad_request"],
      [[], "bad_request"],
      [{ files: [] }, "customerId and workspaceId are required"],
      [body({ workspaceId: "" }), "customerId and workspaceId are required"],
      [body({ identity: "" }), "invalid_identity"],
      [body({ identity: "../escape" }), "invalid_identity"],
      [body({ identity: "rev/sub" }), "invalid_identity"],
      [body({ identity: "rev name" }), "invalid_identity"],
      [body({ identity: "rev.lock" }), "invalid_identity"],
      [body({ identity: "rev..name" }), "invalid_identity"],
      [body({ identity: "x".repeat(121) }), "invalid_identity"],
      [body({ baseCommit: "abc" }), "invalid_base_commit"],
      [body({ baseCommit: "z".repeat(40) }), "invalid_base_commit"],
      [body({ files: "nope" }), "invalid_files"],
      [body({ files: [null] }), "invalid_files"],
      [body({ files: [{ path: "../outside.txt", contentBase64: null }] }), "invalid_path"],
      [body({ files: [{ path: "/etc/passwd", contentBase64: null }] }), "invalid_path"],
      [body({ files: [{ path: "src/../../outside.txt", contentBase64: null }] }), "invalid_path"],
      [body({ files: [{ path: "src\\outside.txt", contentBase64: null }] }), "invalid_path"],
      [body({ files: [{ path: "src//x.ts", contentBase64: null }] }), "invalid_path"],
      [body({ files: [{ path: ".github/workflows/build.yml", contentBase64: null }] }), "protected_path"],
      [body({ files: [{ path: ".github", contentBase64: null }] }), "protected_path"],
      [body({ files: [{ path: ".env", contentBase64: null }] }), "protected_path"],
      [body({ files: [{ path: "apps/web/.env.local", contentBase64: null }] }), "protected_path"],
      [body({ files: [{ path: ".git/config", contentBase64: null }] }), "protected_path"],
      [
        body({
          files: [
            { path: "a.txt", contentBase64: null },
            { path: "a.txt", contentBase64: "YQ==" },
          ],
        }),
        "duplicate_path",
      ],
      [body({ files: [{ path: "a.txt" }] }), "invalid_content"],
      [body({ files: [{ path: "a.txt", contentBase64: 42 }] }), "invalid_content"],
      [body({ files: [{ path: "a.txt", contentBase64: "not base64!!!" }] }), "invalid_content"],
    ];
    for (const [payload, error] of bad) {
      const response = await POST(request(payload));
      expect(response.status, `${JSON.stringify(payload).slice(0, 80)} → ${error}`).toBe(400);
      expect(await response.json()).toEqual({ error });
    }
    const oversized = Buffer.alloc(MAX_REVISION_BYTES + 1).toString("base64");
    const tooLarge = await POST(request(body({ files: [{ path: "big.bin", contentBase64: oversized }] })));
    expect(tooLarge.status).toBe(400);
    expect(await tooLarge.json()).toEqual({ error: "files_too_large" });
    expect(calls).toHaveLength(0);
  });

  it("resolves the site repository from customerId and workspaceId, falling back to the site id", async () => {
    seedSite();
    const wrong = await POST(request(body({ workspaceId: "another-workspace" })));
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual({ error: "no_site_repository" });
    const unknown = await POST(request(body({ customerId: "cust-other" })));
    expect(unknown.status).toBe(404);
    expect(calls).toHaveLength(0);

    seedSite({ repo: null });
    expect((await POST(request(body()))).status).toBe(404);

    seedSite({ workspaceId: null });
    replies = [reply(404, { message: "Not Found" })];
    const fallback = await POST(request(body({ workspaceId: "site-1" })));
    expect(fallback.status).toBe(422);
    expect(await fallback.json()).toEqual({ error: "base_commit_not_found" });
    expect(calls[0]!.url).toBe(`https://api.github.com/repos/${REPO}/git/commits/${BASE}`);
  });

  it("creates review/<identity> from baseCommit plus changed files and deletes null files", async () => {
    seedSite();
    const removeContent = null;
    const first = Buffer.from("<h1>Hi</h1>").toString("base64");
    const second = Buffer.from("export const x = 1;").toString("base64");
    replies = [
      reply(200, { sha: BASE, tree: { sha: BASE_TREE } }),
      reply(201, { sha: "b".repeat(40) }),
      reply(201, { sha: "c".repeat(40) }),
      reply(201, { sha: "t".repeat(40) }),
      reply(404, { message: "Not Found" }),
      reply(201, { sha: "d".repeat(40) }),
      reply(201, { ref: `refs/heads/review/${IDENTITY}`, object: { sha: "d".repeat(40) } }),
    ];
    const response = await POST(
      request(
        body({
          files: [
            { path: "src/pages/index.astro", contentBase64: first },
            { path: "src/new.ts", contentBase64: second },
            { path: "old.txt", contentBase64: removeContent },
          ],
        }),
      ),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ref: `review/${IDENTITY}`, commit: "d".repeat(40) });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET https://api.github.com/repos/${REPO}/git/commits/${BASE}`,
      `POST https://api.github.com/repos/${REPO}/git/blobs`,
      `POST https://api.github.com/repos/${REPO}/git/blobs`,
      `POST https://api.github.com/repos/${REPO}/git/trees`,
      `GET https://api.github.com/repos/${REPO}/git/ref/heads/review%2F${IDENTITY}`,
      `POST https://api.github.com/repos/${REPO}/git/commits`,
      `POST https://api.github.com/repos/${REPO}/git/refs`,
    ]);
    expect(calls.every((call) => call.headers.get("authorization") === `Bearer ${GITHUB}`)).toBe(true);
    expect(calls[1]!.body).toEqual({ content: first, encoding: "base64" });
    expect(calls[2]!.body).toEqual({ content: second, encoding: "base64" });
    expect(calls[3]!.body).toEqual({
      base_tree: BASE_TREE,
      tree: [
        { path: "src/pages/index.astro", mode: "100644", type: "blob", sha: "b".repeat(40) },
        { path: "src/new.ts", mode: "100644", type: "blob", sha: "c".repeat(40) },
        { path: "old.txt", mode: "100644", type: "blob", sha: null },
      ],
    });
    const commit = calls[5]!.body as { message: string; tree: string; parents: string[] };
    expect(commit).toMatchObject({ tree: "t".repeat(40), parents: [BASE] });
    expect(commit.message).toContain(IDENTITY);
    expect(calls[6]!.body).toEqual({ ref: `refs/heads/review/${IDENTITY}`, sha: "d".repeat(40) });
  });

  it("is idempotent for the same identity and content", async () => {
    seedSite();
    replies = [
      reply(200, { sha: BASE, tree: { sha: BASE_TREE } }),
      reply(201, { sha: "b".repeat(40) }),
      reply(201, { sha: "t".repeat(40) }),
      reply(200, { object: { sha: "e".repeat(40) } }),
      reply(200, { sha: "e".repeat(40), tree: { sha: "t".repeat(40) }, parents: [{ sha: BASE }] }),
    ];
    const response = await POST(request(body()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ref: `review/${IDENTITY}`, commit: "e".repeat(40) });
    expect(calls).toHaveLength(5);
    expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/git/commits"))).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/git/refs") || call.method === "PATCH")).toBe(false);
  });

  it("force-updates a review branch when the same identity carries different content", async () => {
    seedSite();
    replies = [
      reply(200, { sha: BASE, tree: { sha: BASE_TREE } }),
      reply(201, { sha: "b".repeat(40) }),
      reply(201, { sha: "t".repeat(40) }),
      reply(200, { object: { sha: "e".repeat(40) } }),
      reply(200, { sha: "e".repeat(40), tree: { sha: "other".repeat(8) }, parents: [{ sha: BASE }] }),
      reply(201, { sha: "f".repeat(40) }),
      reply(200, { object: { sha: "f".repeat(40) } }),
    ];
    const response = await POST(request(body()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ref: `review/${IDENTITY}`, commit: "f".repeat(40) });
    expect(calls[6]!.url).toBe(`https://api.github.com/repos/${REPO}/git/refs/heads/review%2F${IDENTITY}`);
    expect(calls[6]!.method).toBe("PATCH");
    expect(calls[6]!.body).toEqual({ sha: "f".repeat(40), force: true });
  });

  it("resolves a create race on the same branch to the same revision or the forced commit", async () => {
    seedSite();
    replies = [
      reply(200, { sha: BASE, tree: { sha: BASE_TREE } }),
      reply(201, { sha: "b".repeat(40) }),
      reply(201, { sha: "t".repeat(40) }),
      reply(404, {}),
      reply(201, { sha: "d".repeat(40) }),
      reply(422, { message: "Reference already exists" }),
      reply(200, { object: { sha: "e".repeat(40) } }),
      reply(200, { sha: "e".repeat(40), tree: { sha: "t".repeat(40) }, parents: [{ sha: BASE }] }),
    ];
    const response = await POST(request(body()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ref: `review/${IDENTITY}`, commit: "e".repeat(40) });
    expect(calls.at(-1)!.method).toBe("GET");
  });

  it("reports missing credentials, a missing base commit and GitHub write failures", async () => {
    seedSite();
    env.delete("GITHUB_CODE_TOKEN");
    const noToken = await POST(request(body()));
    expect(noToken.status).toBe(500);
    expect(await noToken.json()).toEqual({ error: "github_not_configured" });
    expect(calls).toHaveLength(0);

    env.set("GITHUB_CODE_TOKEN", GITHUB);
    replies = [reply(404, { message: "Not Found" })];
    const noBase = await POST(request(body()));
    expect(noBase.status).toBe(422);
    expect(await noBase.json()).toEqual({ error: "base_commit_not_found" });

    replies = [reply(200, { sha: BASE, tree: { sha: BASE_TREE } }), reply(500, { message: "boom" })];
    const blobFailed = await POST(request(body()));
    expect(blobFailed.status).toBe(502);
    expect(await blobFailed.json()).toEqual({ error: "github_failed" });
  });
});

function seedSweepFixture(): void {
  const made = testDatabase();
  state.database = made.database;
  seedCustomer(made.sqlite, "cust-1");
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://fixture.test', 'ready', 'wix', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(REPO);
  const proposal = made.sqlite.prepare(
    "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, author, created_at, staged_revision) VALUES (?, 'site-1', 'cust-1', 'Change', 'branch', 'https://github.com/x', 0, '[]', ?, ?, NULL, '2026-12-01T00:00:00Z', ?)",
  );
  proposal.run("p-released", JSON.stringify({ revision: { identity: "rev-published" } }), "released", null);
  proposal.run("p-withdrawn", JSON.stringify({ revision: { identity: "rev-withdrawn" } }), "withdrawn", null);
  proposal.run("p-staged", null, "released", "rev-staged");
  proposal.run("p-open", JSON.stringify({ revision: { identity: "rev-live" } }), "proposed", null);
  const review = made.sqlite.prepare(
    "INSERT INTO site_reviews (id, site_id, customer_id, status, message, source_json, created_at) VALUES (?, 'site-1', 'cust-1', ?, '', ?, '2026-12-01T00:00:00Z')",
  );
  review.run("r-published", "published", JSON.stringify({ identity: "rev-review-published" }));
  review.run("r-superseded", "superseded", JSON.stringify({ identity: "rev-review-discarded" }));
  review.run("r-ready", "ready", JSON.stringify({ identity: "rev-review-live" }));
}

describe("sweepReviewBranches", () => {
  const NOW = Date.parse("2026-12-17T12:00:00Z");

  it("deletes review branches older than 14 days or for published/discarded identities", async () => {
    seedSweepFixture();
    const refs = [
      { ref: "refs/heads/review/rev-published", object: { sha: "a".repeat(40) } },
      { ref: "refs/heads/review/rev-withdrawn", object: { sha: "9".repeat(40) } },
      { ref: "refs/heads/review/rev-staged", object: { sha: "8".repeat(40) } },
      { ref: "refs/heads/review/rev-live", object: { sha: "b".repeat(40) } },
      { ref: "refs/heads/review/rev-review-published", object: { sha: "7".repeat(40) } },
      { ref: "refs/heads/review/rev-review-discarded", object: { sha: "6".repeat(40) } },
      { ref: "refs/heads/review/rev-review-live", object: { sha: "e".repeat(40) } },
      { ref: "refs/heads/review/rev-old", object: { sha: "c".repeat(40) } },
      { ref: "refs/heads/review/rev-recent", object: { sha: "d".repeat(40) } },
      { ref: "refs/heads/main", object: { sha: "f".repeat(40) } },
    ];
    const dates: Record<string, string> = {
      ["b".repeat(40)]: "2026-12-10T00:00:00Z",
      ["c".repeat(40)]: "2026-12-01T00:00:00Z",
      ["d".repeat(40)]: "2026-12-15T00:00:00Z",
      ["e".repeat(40)]: "2026-12-10T00:00:00Z",
    };
    const seen: Array<{ url: string; method: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        seen.push({ url, method });
        if (url.endsWith("/git/matching-refs/heads/review")) return Response.json(refs);
        const commitMatch = /\/git\/commits\/([0-9a-f]+)$/.exec(url);
        if (commitMatch && method === "GET") {
          const date = dates[commitMatch[1]!];
          return Response.json({ committer: { date: date ?? "2026-12-10T00:00:00Z" } });
        }
        if (method === "DELETE") return new Response(null, { status: 204 });
        return new Response("unexpected", { status: 500 });
      }),
    );

    const result = await sweepReviewBranches(state.database as Parameters<typeof sweepReviewBranches>[0], {
      now: NOW,
      token: GITHUB,
    });
    expect(result).toEqual({ repos: 1, branches: 9, deleted: 6, failed: 0 });
    const deleted = seen.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").pop());
    expect(deleted.sort()).toEqual(
      [
        "review%2Frev-published",
        "review%2Frev-withdrawn",
        "review%2Frev-staged",
        "review%2Frev-review-published",
        "review%2Frev-review-discarded",
        "review%2Frev-old",
      ].sort(),
    );
    expect(seen.some((call) => call.method === "DELETE" && /rev-live|rev-recent|rev-review-live/.test(call.url))).toBe(false);
    // Disposed branches are deleted without reading their commits.
    expect(seen.some((call) => call.url.endsWith(`/git/commits/${"a".repeat(40)}`))).toBe(false);
  });

  it("does nothing without a GitHub credential", async () => {
    seedSweepFixture();
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        seen.push(String(input));
        return new Response("unexpected", { status: 500 });
      }),
    );
    const result = await sweepReviewBranches(state.database as Parameters<typeof sweepReviewBranches>[0], { now: NOW, token: "" });
    expect(result).toEqual({ repos: 0, branches: 0, deleted: 0, failed: 0 });
    expect(seen).toHaveLength(0);
  });
});
