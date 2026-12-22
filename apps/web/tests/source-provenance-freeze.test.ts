import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordWorkingCopy } from "@/lib/webmaster";
import { pendingReviewBlock, sourceProvenanceProblem, type SiteReview } from "@/lib/site-reviews";
import { prepareWorkspaceRevision, readCurrentPreparedRevision, readRevisionFiles, readRevisionSnapshot } from "@/lib/site-agent-api";
import { readRevision } from "@/lib/preview-revision";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Exact source provenance at freeze.
 *
 * Hosted code and mixed reviews name the immutable workspace revision they render and its base
 * commit; the reviewed Git tree is recorded only when the workspace states it or a staging row
 * verifies it for that exact revision. The base commit is never reused as a tree, no repository or
 * public write happens during freeze, and a review whose source cannot be established is failed
 * rather than ready.
 */

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  calls: [] as string[],
  logged: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

beforeEach(() => {
  state.calls = [];
  state.logged = [];
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://site.test', 'ready', 'wix', 'owner/site')")
    .run();
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    state.calls.push(url);
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  name: "Fixture",
  url: "https://site.test",
  status: "ready",
  provider: "wix",
  code_repo: "owner/site",
} as never;

function working(revision: Record<string, unknown>, diff = "- gap: 14px;\n+ gap: 12px;") {
  return {
    dirty: true,
    files: ["src/Header.astro"],
    diff,
    patch: null,
    revision,
  } as never;
}

function reviews(): { status: string; proposal_id: string | null; source_json: string | null; error: string | null }[] {
  return state.sqlite!.prepare("SELECT status, proposal_id, source_json, error FROM site_reviews ORDER BY created_at").all() as {
    status: string;
    proposal_id: string | null;
    source_json: string | null;
    error: string | null;
  }[];
}

describe("a hosted code review's source provenance", () => {
  it("records the workspace revision, base commit and exact workspace tree without any repository write", async () => {
    await recordWorkingCopy(
      state.database,
      site,
      "narrow the header",
      "Done.",
      working({ identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-snapshot-1" }),
      "owner",
    );

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ready", error: null });
    expect(JSON.parse(rows[0]!.source_json!)).toEqual({ identity: IDENTITY, base_commit: BASE, tree: "tree-snapshot-1" });
    expect(state.calls).toEqual([]);
  });

  it("never fills the tree from the base commit when the workspace states no tree", async () => {
    await recordWorkingCopy(
      state.database,
      site,
      "narrow the header",
      "Done.",
      working({ identity: IDENTITY, state: "prepared", base_commit: BASE }),
      "owner",
    );

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("ready");
    const source = JSON.parse(rows[0]!.source_json!) as Record<string, unknown>;
    expect(source).toEqual({ identity: IDENTITY, base_commit: BASE });
    expect(source.tree).toBeUndefined();
  });

  it("uses the tree of verified staging for this exact revision, and ignores a staging row for another", async () => {
    const { createProposal, markStaged } = await import("@/lib/code-proposals");
    const diff = "- gap: 14px;\n+ gap: 12px;";
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Narrow the header",
      branch: "",
      url: "",
      pull_request: false,
      files: [{ path: "src/Header.astro", find: "", replace: diff }],
      preview: null,
      author: "owner",
    });
    await markStaged(state.database, proposal.id, {
      branch: "webmaster/narrow-the-header-1a2b3c4d",
      revision: IDENTITY,
      sha: "staged-sha",
      tree: "tree-verified-stage",
    });
    // Staging asks the workspace to build; the freeze below must not make a repository write.
    state.calls = [];

    await recordWorkingCopy(
      state.database,
      site,
      "narrow the header",
      "Done.",
      working({ identity: IDENTITY, state: "prepared", base_commit: BASE }, diff),
      "owner",
    );

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("ready");
    expect(JSON.parse(rows[0]!.source_json!)).toEqual({ identity: IDENTITY, base_commit: BASE, tree: "tree-verified-stage" });
    expect(state.calls).toEqual([]);
  });

  it("fails the review rather than ready when the source revision or base commit is not established", async () => {
    const warned = vi.spyOn(console, "error").mockImplementation(() => {});
    await recordWorkingCopy(
      state.database,
      site,
      "narrow the header",
      "Done.",
      working({ identity: IDENTITY, state: "prepared" }),
      "owner",
    );

    const rows = reviews();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.proposal_id).toBeTruthy();
    expect(rows[0]!.error).toContain("exact source");
    expect(state.sqlite!.prepare("SELECT COUNT(*) AS n FROM site_reviews WHERE status = 'ready'").get()).toMatchObject({ n: 0 });
    expect(warned).toHaveBeenCalled();
  });

  it("refuses legacy mixed reviews and requires exact provenance for each separate kind", () => {
    const baseReview: SiteReview = {
      id: "review-1",
      site_id: "site-a",
      customer_id: "tenant-a",
      status: "ready",
      message: "Change",
      proposal_id: "proposal-1",
      change_id: "change-1",
      source: { identity: IDENTITY },
      content_contract: "content-v1",
      content_digest: "a".repeat(64),
      content_text: "{}",
      calls: [],
      bases: { calls: [] },
      author: "owner",
      error: null,
      created_at: "2026-12-14T00:00:00Z",
      frozen_at: "2026-12-14T00:00:00Z",
      finished_at: null,
      superseded_by: null,
    };
    const change = { calls: [] } as never;
    // A legacy review combining code and content is refused fail-closed, never approved.
    expect(sourceProvenanceProblem(baseReview)).toContain("combines a code release and a content change");
    expect(pendingReviewBlock(baseReview, change, true)).toContain("no longer supported");

    // A code review needs its base commit; it no longer needs a content tree.
    const codeWithoutBase: SiteReview = { ...baseReview, change_id: null };
    expect(sourceProvenanceProblem(codeWithoutBase)).toContain("exact source commit");
    expect(pendingReviewBlock(codeWithoutBase, change, true)).toContain("cannot be approved");

    const codeExact: SiteReview = { ...codeWithoutBase, source: { identity: IDENTITY, base_commit: BASE } };
    expect(sourceProvenanceProblem(codeExact)).toBeNull();

    // A content review keeps its frozen content and only needs the source identity.
    const contentOnly: SiteReview = { ...baseReview, proposal_id: null, change_id: "change-only", source: { identity: IDENTITY } };
    expect(sourceProvenanceProblem(contentOnly)).toBeNull();
    expect(pendingReviewBlock(contentOnly, change, true)).toBeNull();

    const contentWithoutIdentity: SiteReview = { ...contentOnly, source: {} };
    expect(sourceProvenanceProblem(contentWithoutIdentity)).toContain("exact source revision");
  });
});

describe("revision transport carries exact workspace provenance only when stated", () => {
  it("reads an explicit tree from a revision record and leaves it absent otherwise", () => {
    const withTree = readRevision({ identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-ws" });
    expect(withTree?.tree).toBe("tree-ws");
    const withoutTree = readRevision({ identity: IDENTITY, state: "prepared", base_commit: BASE });
    expect(withoutTree?.tree).toBeUndefined();
  });

  it("parses the workspace prepare and revision-files responses without inventing fields", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/prepare")) {
        return new Response(
          JSON.stringify({ identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-prepared" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(`/revision/${IDENTITY}/files`)) {
        return new Response(
          JSON.stringify({ identity: IDENTITY, base_commit: BASE, source_tree: "tree-files", files: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/preview")) {
        return new Response(
          JSON.stringify({
            attempt: { identity: IDENTITY, state: "prepared", base_commit: BASE, tree: "tree-preview" },
            serving: { identity: "rev-other", state: "prepared", base_commit: "other" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("no", { status: 404 });
    });
    const agent = { siteId: "site-a", baseUrl: "https://workspace.test/v1/workspace", token: "token", conversationId: 1 };
    await expect(prepareWorkspaceRevision(agent)).resolves.toEqual({
      identity: IDENTITY,
      state: "prepared",
      baseCommit: BASE,
      tree: "tree-prepared",
    });
    await expect(readRevisionFiles(agent, IDENTITY)).resolves.toEqual({
      identity: IDENTITY,
      baseCommit: BASE,
      tree: "tree-files",
      files: [],
    });
    await expect(readRevisionSnapshot(agent, IDENTITY)).resolves.toEqual({
      identity: IDENTITY,
      state: "prepared",
      baseCommit: BASE,
      tree: "tree-preview",
    });
    await expect(readRevisionSnapshot(agent, "rev-missing")).resolves.toBeNull();
    await expect(readCurrentPreparedRevision(agent)).resolves.toEqual({
      identity: IDENTITY,
      state: "prepared",
      baseCommit: BASE,
      tree: "tree-preview",
    });
  });
});
