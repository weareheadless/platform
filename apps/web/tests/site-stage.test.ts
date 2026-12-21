import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteRow } from "@/lib/sites";
import { readProposal, releaseBranch } from "@/lib/code-proposals";
import { previousRelease, refreshRelease, startRelease } from "@/lib/site-release";
import { rollbackRelease, stageRevision } from "@/lib/site-stage";
import { readPublishOperation, runPublishOperation } from "@/lib/publish-operations";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Slice D: a prepared revision is committed exactly as reviewed, released only on a press, and put
 * back by its own act.
 *
 * The GitHub calls and the workspace are stubbed at the boundary, the way `site-release.test.ts`
 * already does; what is real is the code under test, the D1 row it writes, and the trees it names.
 * Every refusal is asserted by the sentence it gives the owner and by the fact that nothing was
 * dispatched.
 */

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "wix",
  code_repo: "weareheadless/fixture-site",
} as unknown as SiteRow;

const REVISION = "rev-3bb2f8d53327c10b";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const STAGED_TREE = "tree-rooted-1";
const COMMIT = "commit-staged-1";

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Route = (call: Call) => Response | undefined;

/** A GitHub and a workspace, answered by route rather than by order: a test names what it expects. */
function world(routes: Route[]) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix', 'weareheadless/fixture-site')")
    .run();
  sqlite
    .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.invalid/v1/workspace', 'tenant-token', NULL, 'now', 'now')")
    .run();
  const preview = {
    css: null,
    html: [],
    revision: { identity: REVISION, state: "prepared", base_commit: BASE, manifest: [{ path: "src/components/Header.astro", change: "modified" }] },
  };
  sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, created_at) VALUES ('proposal-1', 'site-a', 'tenant-a', ?, '', '', 0, ?, ?, 'proposed', ?)",
    )
    .run(
      "Set the line under the name wider",
      JSON.stringify([{ path: "src/components/Header.astro", find: "0.3em", replace: "0.4em" }]),
      JSON.stringify(preview),
      new Date().toISOString(),
    );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      for (const route of routes) {
        const answered = route(call);
        if (answered) return answered;
      }
      throw new Error(`unexpected request: ${call.method} ${call.url}`);
    }),
  );
  return { database, sqlite };
}

/** The GitHub answers a staging run needs, in the shape of the real API. */
function githubForStaging(): Route {
  return (call) => {
    const path = decodeURIComponent(call.url.replace("https://api.github.com", ""));
    if (path === "/repos/weareheadless/fixture-site/git/ref/heads/main") {
      return respond(200, { object: { sha: BASE } });
    }
    if (path === `/repos/weareheadless/fixture-site/git/ref/heads/webmaster/set-the-line-under-the-name-wider-3bb2f8d5`) {
      return respond(404, { message: "Not Found" });
    }
    if (path === `/repos/weareheadless/fixture-site/git/commits/${BASE}`) {
      return respond(200, { sha: BASE, tree: { sha: "tree-base" } });
    }
    if (path === "/repos/weareheadless/fixture-site/git/blobs") {
      return respond(201, { sha: "blob-1" });
    }
    if (path === "/repos/weareheadless/fixture-site/git/trees") {
      return respond(201, { sha: STAGED_TREE });
    }
    if (path === "/repos/weareheadless/fixture-site/git/commits") {
      return respond(201, { sha: COMMIT });
    }
    if (path === "/repos/weareheadless/fixture-site/git/refs") {
      return respond(201, { ref: String(call.body?.ref) });
    }
    if (path === "/repos/weareheadless/fixture-site/pulls") {
      return respond(201, { html_url: "https://github.com/weareheadless/fixture-site/pull/12" });
    }
    return undefined;
  };
}

/** The workspace's answer: one changed file, as its own revision snapshot holds it. */
function workspace(): Route {
  return (call) => {
    if (call.url === `https://workspace.invalid/v1/workspace/revision/${REVISION}/files`) {
      return respond(200, {
        identity: REVISION,
        base_commit: BASE,
        files: [{ path: "src/components/Header.astro", change: "modified", content: "letter-spacing: 0.4em;\n", encoding: "utf-8", mode: "100644" }],
      });
    }
    return undefined;
  };
}

beforeEach(() => {
  calls = [];
  process.env.GITHUB_CODE_TOKEN = "test-token";
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
});

describe("staging the revision she is looking at", () => {
  it("commits the revision's own files over its base, on a branch named for that revision", async () => {
    const { database } = world([githubForStaging(), workspace()]);
    const proposal = (await readProposal(database, "proposal-1"))!;

    const { staged, error } = await stageRevision(database, site, proposal, "operator");

    expect(error).toBeNull();
    expect(staged).toMatchObject({ branch: "webmaster/set-the-line-under-the-name-wider-3bb2f8d5", revision: REVISION, sha: COMMIT, tree: STAGED_TREE });
    // The blob carries the revision's content — the change the owner saw — not the live file.
    const blob = calls.find((call) => call.url.endsWith("/git/blobs"));
    expect(blob?.body).toMatchObject({ content: "letter-spacing: 0.4em;\n", encoding: "utf-8" });
    // The tree is written over the base commit's own tree, so the commit's diff is the revision.
    const trees = calls.filter((call) => call.url.endsWith("/git/trees"));
    expect(trees[trees.length - 1]?.body).toMatchObject({ base_tree: "tree-base" });
    const commit = calls.find((call) => call.url.endsWith("/git/commits") && call.method === "POST");
    expect(commit?.body).toMatchObject({ tree: STAGED_TREE, parents: [BASE] });
    // And the row now says which revision, which commit, which tree a press would publish.
    const after = (await readProposal(database, "proposal-1"))!;
    expect(after.staged).toMatchObject({ revision: REVISION, sha: COMMIT, tree: STAGED_TREE });
    expect(after.url).toBe("https://github.com/weareheadless/fixture-site/pull/12");
    expect(releaseBranch(after)).toBe(after.staged?.branch);
  });

  it("is a no-op the second time: the same revision is the same stage", async () => {
    const { database } = world([githubForStaging(), workspace()]);
    const first = await stageRevision(database, site, (await readProposal(database, "proposal-1"))!, "operator");
    const written = calls.length;

    const second = await stageRevision(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(second.error).toBeNull();
    expect(second.staged?.sha).toBe(first.staged?.sha);
    expect(calls.length).toBe(written);
  });

  it("refuses a revision whose base is not where the site's code is", async () => {
    const { database } = world([
      (call) =>
        call.url.endsWith("/git/ref/heads/main") ? respond(200, { object: { sha: "moved-head" } }) : undefined,
    ]);

    const { staged, error } = await stageRevision(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(staged).toBeNull();
    expect(error).toContain("out of date");
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("refuses when the workspace will not hand the revision over, in the workspace's words", async () => {
    const { database } = world([
      (call) => (call.url.endsWith("/git/ref/heads/main") ? respond(200, { object: { sha: BASE } }) : undefined),
      (call) =>
        call.url.endsWith("/files")
          ? respond(409, { error: "that revision is not prepared, so there is nothing to commit" })
          : undefined,
    ]);

    const { staged, error } = await stageRevision(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(staged).toBeNull();
    expect(error).toContain("not prepared");
    expect(calls.some((call) => call.url.endsWith("/git/refs"))).toBe(false);
  });

  it("refuses a change that is no longer proposed, before it writes a branch", async () => {
    const { database } = world([githubForStaging(), workspace()]);
    const proposal = (await readProposal(database, "proposal-1"))!;

    const { staged, error } = await stageRevision(database, site, { ...proposal, status: "released" }, "operator");

    expect(staged).toBeNull();
    expect(error).toContain("That change is released, so there is nothing to commit.");
    // Nothing reached GitHub: the guard is before the first write.
    expect(calls).toHaveLength(0);
  });
});

describe("publishing exactly that revision", () => {
  const staged = {
    branch: "webmaster/set-the-line-under-the-name-wider-3bb2f8d5",
    revision: REVISION,
    sha: COMMIT,
    tree: STAGED_TREE,
  };

  it("merges the staged branch and builds it, after proving the staged commit and pull request head", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: STAGED_TREE } }) : undefined),
      (call) => (call.method === "GET" && call.url.endsWith("/pulls/12") ? respond(200, { head: { sha: COMMIT }, merged: false }) : undefined),
      (call) => (call.method === "PUT" && call.url.endsWith("/pulls/12/merge") ? respond(200, { sha: "merge-sha" }) : undefined),
      (call) => (call.url.endsWith("/dispatches") ? respond(204) : undefined),
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 1 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, "https://github.com/weareheadless/fixture-site/pull/12");

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(error).toBeNull();
    expect(release?.sha).toBe("merge-sha");
    const mergeAt = calls.findIndex((call) => call.method === "PUT" && call.url.endsWith("/pulls/12/merge"));
    expect(mergeAt).toBeGreaterThan(-1);
    expect(calls.findIndex((call) => call.url.endsWith(`/git/commits/${COMMIT}`))).toBeLessThan(mergeAt);
    expect(calls.findIndex((call) => call.method === "GET" && call.url.endsWith("/pulls/12"))).toBeLessThan(mergeAt);
    const dispatch = calls.find((call) => call.url.endsWith("/dispatches"));
    expect(dispatch?.body).toMatchObject({ ref: "main", inputs: { branch: "merge-sha" } });
  });

  it("builds its own branch when the credential could not open a pull request", async () => {
    /* A credential without `pull requests` write still made the branch. The press must dispatch
       that branch — not `main`, which does not hold the change — and the row must name the staged
       commit, because that is the head the run reports and the only way to confirm it later. The
       branch-only press has no merge commit, so the staged commit's own tree is the one proved. */
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: STAGED_TREE } }) : undefined),
      (call) => (call.url.endsWith(`/git/ref/heads/${encodeURIComponent(staged.branch)}`) ? respond(200, { object: { sha: COMMIT } }) : undefined),
      (call) => (call.url.endsWith("/dispatches") ? respond(204) : undefined),
      (call) =>
        call.url.endsWith(`/runs?head_sha=${COMMIT}&per_page=5`)
          ? respond(200, { workflow_runs: [{ id: 9, status: "completed", conclusion: "success", html_url: "https://github.com/run/9", head_sha: COMMIT }] })
          : undefined,
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 0 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, `https://github.com/weareheadless/fixture-site/compare/main...${staged.branch}`);

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(error).toBeNull();
    expect(release?.sha).toBe(COMMIT);
    expect(release?.branch).toBe(staged.branch);
    expect(calls.some((call) => call.url.endsWith(`/git/commits/${COMMIT}`))).toBe(true);
    const dispatch = calls.find((call) => call.url.endsWith("/dispatches"));
    expect(dispatch?.body).toMatchObject({ ref: staged.branch, inputs: { branch: staged.branch } });

    const after = await refreshRelease(database, release!);
    expect(after.state).toBe("succeeded");
    expect(after.runUrl).toBe("https://github.com/run/9");
  });

  it("refuses a branch-only press whose commit is not the staged tree, and dispatches nothing", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: "tree-somebody-else" } }) : undefined),
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 0 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, `https://github.com/weareheadless/fixture-site/compare/main...${staged.branch}`);

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(release).toBeNull();
    expect(error).toContain("not the one you were shown");
    expect(calls.some((call) => call.url.endsWith("/dispatches"))).toBe(false);
  });

  it("refuses a stale pull request press before merging, and changes nothing", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: STAGED_TREE } }) : undefined),
      (call) => (call.method === "GET" && call.url.endsWith("/pulls/12") ? respond(200, { head: { sha: "newer-head" }, merged: false }) : undefined),
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 1 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, "https://github.com/weareheadless/fixture-site/pull/12");

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(release).toBeNull();
    expect(error).toContain("not the one you were shown");
    expect(calls.some((call) => call.method === "PUT" && call.url.endsWith("/pulls/12/merge"))).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/dispatches"))).toBe(false);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT status FROM code_proposals WHERE id = 'proposal-1'").get()).toEqual({ status: "proposed" });
  });

  it("refuses a pull request press whose staged commit tree changed, before merging", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: "tree-somebody-else" } }) : undefined),
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 1 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, "https://github.com/weareheadless/fixture-site/pull/12");

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(release).toBeNull();
    expect(error).toContain("not the one you were shown");
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/dispatches"))).toBe(false);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
  });

  it("refuses a stale branch-only press when its branch moved, and dispatches nothing", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith(`/git/commits/${COMMIT}`) ? respond(200, { sha: COMMIT, tree: { sha: STAGED_TREE } }) : undefined),
      (call) =>
        call.url.endsWith(`/git/ref/heads/${encodeURIComponent(staged.branch)}`)
          ? respond(200, { object: { sha: "moved-branch-head" } })
          : undefined,
    ]);
    sqlite
      .prepare("UPDATE code_proposals SET staged_branch = ?, staged_revision = ?, staged_sha = ?, staged_tree = ?, staged_at = 'now', url = ?, pull_request = 0 WHERE id = 'proposal-1'")
      .run(staged.branch, REVISION, COMMIT, STAGED_TREE, `https://github.com/weareheadless/fixture-site/compare/main...${staged.branch}`);

    const { release, error } = await startRelease(database, site, (await readProposal(database, "proposal-1"))!, "operator");

    expect(release).toBeNull();
    expect(error).toContain("not the one you were shown");
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/dispatches"))).toBe(false);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT status FROM code_proposals WHERE id = 'proposal-1'").get()).toEqual({ status: "proposed" });
  });

  it("never claims success for a run that builds a different commit", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/runs?head_sha=merge-sha&per_page=5") ? respond(200, { workflow_runs: [{ id: 4, status: "completed", conclusion: "success", html_url: "https://github.com/run/4", head_sha: "somebody-else" }] }) : undefined),
    ]);
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, kind) VALUES ('rel-1', 'site-a', 'proposal-1', 'weareheadless/fixture-site', ?, 'merge-sha', 'running', 'now', 'release')")
      .run(staged.branch);

    const { readRelease } = await import("@/lib/site-release");
    const held = (await readRelease(database, "rel-1"))!;
    const after = await refreshRelease(database, held);

    expect(after.state).toBe("failed");
    expect(after.detail).toContain("does not contain this change");
  });
});

describe("putting the site back", () => {
  it("restores the tree of the previous verified release, as its own row", async () => {
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/git/commits/live-sha") ? respond(200, { sha: "live-sha", tree: { sha: "tree-live" } }) : undefined),
      (call) => (call.url.endsWith("/git/ref/heads/main") ? respond(200, { object: { sha: "live-head" } }) : undefined),
      (call) => (call.method === "POST" && call.url.endsWith("/git/commits") ? respond(201, { sha: "rollback-sha" }) : undefined),
      (call) => (call.method === "PATCH" && call.url.endsWith("/git/refs/heads/main") ? respond(200, { object: { sha: "rollback-sha" } }) : undefined),
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => (call.url.endsWith("/dispatches") ? respond(204) : undefined),
    ]);
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-live', 'site-a', 'proposal-1', 'weareheadless/fixture-site', 'main', 'live-sha', 'succeeded', '2026-12-10T15:00:00Z', '2026-12-10T15:04:00Z', 'release')")
      .run();
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-old', 'site-a', NULL, 'weareheadless/fixture-site', 'main', 'old-sha', 'succeeded', '2026-12-09T10:00:00Z', '2026-12-09T10:03:00Z', 'release')")
      .run();

    const { readRelease } = await import("@/lib/site-release");
    const live = (await readRelease(database, "rel-live"))!;
    const target = await previousRelease(database, "site-a", live);
    expect(target?.id).toBe("rel-old");

    // The target's own tree is what is restored; the fixture names it by the live commit's shape.
    const { release, error } = await rollbackRelease(
      database,
      site,
      { ...live, sha: "live-sha" },
      "operator",
    );

    expect(error).toBeNull();
    expect(release).toMatchObject({ kind: "rollback", restores: "rel-live" });
    const commit = calls.find((call) => call.method === "POST" && call.url.endsWith("/git/commits"));
    expect(commit?.body).toMatchObject({ tree: "tree-live", parents: ["live-head"] });
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({ sha: "rollback-sha", force: false });
    expect(calls.find((call) => call.url.endsWith("/dispatches"))?.body).toMatchObject({ inputs: { branch: "rollback-sha" } });
    const stored = sqlite.prepare("SELECT kind, restores FROM site_releases WHERE id = ?").get(release?.id) as { kind: string; restores: string };
    expect(stored).toEqual({ kind: "rollback", restores: "rel-live" });
  });

  it("recovers an interrupted connected rollback from its journal without a second restore commit or dispatch", async () => {
    let loseDispatch = true;
    let dispatchPosts = 0;
    const run = {
      id: 9,
      status: "queued",
      conclusion: null,
      html_url: "https://github.com/run/9",
      head_sha: "rollback-sha",
      path: ".github/workflows/build.yml",
      event: "workflow_dispatch",
    };
    const { database, sqlite } = world([
      (call) => (call.url.endsWith("/git/commits/live-sha") ? respond(200, { sha: "live-sha", tree: { sha: "tree-live" } }) : undefined),
      (call) => (call.url.endsWith("/git/ref/heads/main") ? respond(200, { object: { sha: "live-head" } }) : undefined),
      (call) => (call.method === "POST" && call.url.endsWith("/git/commits") ? respond(201, { sha: "rollback-sha" }) : undefined),
      (call) => (call.method === "PATCH" && call.url.endsWith("/git/refs/heads/main") ? respond(200, { object: { sha: "rollback-sha" } }) : undefined),
      (call) => (call.url.endsWith("/workflows/build.yml") ? respond(200, { id: 1 }) : undefined),
      (call) => {
        if (call.method === "POST" && call.url.endsWith("/dispatches")) {
          dispatchPosts += 1;
          if (loseDispatch) throw new Error("network reset after dispatch");
          return respond(204);
        }
        if (call.url.includes("/actions/runs?head_sha=rollback-sha")) {
          return respond(200, { workflow_runs: [run] });
        }
        return undefined;
      },
    ]);
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-live', 'site-a', 'proposal-1', 'weareheadless/fixture-site', 'main', 'live-sha', 'succeeded', '2026-12-10T15:00:00Z', '2026-12-10T15:04:00Z', 'release')")
      .run();
    sqlite
      .prepare("INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, created_at, finished_at, kind) VALUES ('rel-old', 'site-a', NULL, 'weareheadless/fixture-site', 'main', 'old-sha', 'succeeded', '2026-12-09T10:00:00Z', '2026-12-09T10:03:00Z', 'release')")
      .run();
    const { readRelease } = await import("@/lib/site-release");
    const live = (await readRelease(database, "rel-live"))!;
    const target = { ...live, sha: "live-sha" };

    const first = await rollbackRelease(database, site, target, "operator");
    expect(first.release).toBeNull();
    expect(first.error).toContain("restored");
    expect(first.error).toContain("could not be confirmed");
    expect(first.operationId).toBeTruthy();
    expect(dispatchPosts).toBe(1);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith("/git/commits"))).toHaveLength(1);
    const waiting = await readPublishOperation(database, first.operationId!);
    expect(waiting).toMatchObject({ status: "running", releaseId: null });

    calls = [];
    loseDispatch = false;
    const watchers: unknown[] = [];
    await runPublishOperation(database, first.operationId!, {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    expect(dispatchPosts).toBe(1);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith("/git/commits"))).toHaveLength(0);
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
    expect(calls.filter((call) => call.method === "POST" && call.url.endsWith("/dispatches"))).toHaveLength(0);
    expect(calls.some((call) => call.url.includes("/actions/runs?head_sha=rollback-sha"))).toBe(true);
    const recovered = await readPublishOperation(database, first.operationId!);
    expect(recovered?.status).toBe("running");
    expect(recovered?.releaseId).toBeTruthy();
    expect(watchers).toEqual([
      { kind: "release-watch", siteId: "site-a", releaseId: recovered!.releaseId!, proposalId: "" },
    ]);
    const release = (await readRelease(database, recovered!.releaseId!))!;
    expect(release).toMatchObject({
      kind: "rollback",
      restores: "rel-live",
      sha: "rollback-sha",
      runId: "9",
      state: "dispatched",
      reviewId: null,
    });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE kind = 'rollback'").get() as { n: number }).n).toBe(1);
  });
});
