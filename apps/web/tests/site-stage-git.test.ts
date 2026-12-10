import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SiteRow } from "@/lib/sites";
import { readProposal } from "@/lib/code-proposals";
import { stageRevision } from "@/lib/site-stage";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The commit a press would publish, proved with git itself.
 *
 * The other stage test asserts the shape of the calls; this one answers the question that matters:
 * the branch the site's build would check out holds exactly the tree the revision's snapshot holds.
 * The GitHub API is answered by real git plumbing against a disposable bare repository — blobs,
 * a tree written over the base commit, a commit whose parent is that base, a ref — so nothing here
 * can be right by the fixture agreeing with the stub.
 *
 * Nothing is pushed anywhere, nothing is dispatched, and no customer repository is touched: the
 * repository is a scratch directory, which is what `docs/WORKSPACE-EDITING-IMPLEMENTATION-PLAN.md`
 * asks this slice be proved on.
 */

const REVISION = "rev-0123456789abcdef";
const BASE_FILES: Record<string, string> = {
  "package.json": '{"name":"probe","version":"0.0.1"}\n',
  "src/page.css": "h1 { color: black; }\n",
  "removed.css": "p { margin: 0; }\n",
};
const SNAPSHOT_FILES: Record<string, string> = {
  "package.json": '{"name":"probe","version":"0.0.1"}\n',
  "src/page.css": "h1 { color: rebeccapurple; }\n",
  "src/notes.md": "what changed\n",
};

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let scratch = "";

function git(args: string[], env: Record<string, string> = {}): string {
  return execFileSync("git", args, { env: { ...process.env, ...env }, encoding: "utf8" }).trim();
}

function put(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** The tree of the files in `where`, computed by git from the base commit: the snapshot's own. */
function treeOf(where: string, gitDir: string, index: string): string {
  /* The index is loaded from the base commit without touching the work tree: `add -A` then
     stages what this directory holds, including the files it no longer has. */
  git([`--git-dir=${gitDir}`, `--work-tree=${where}`, "read-tree", "main"], { GIT_INDEX_FILE: index });
  git([`--git-dir=${gitDir}`, `--work-tree=${where}`, "add", "-A"], { GIT_INDEX_FILE: index });
  return git([`--git-dir=${gitDir}`, "write-tree"], { GIT_INDEX_FILE: index });
}

describe("the branch holds the revision's own tree", () => {
  beforeEach(() => {
    calls = [];
    scratch = mkdtempSync(join(tmpdir(), "slice-d-"));
    process.env.GITHUB_CODE_TOKEN = "test-token";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.GITHUB_CODE_TOKEN;
    rmSync(scratch, { recursive: true, force: true });
  });

  it("commits the snapshot as one branch, over its base, and dispatches nothing", async () => {
    /* The site's repository: its own commits, its own base. */
    const repo = join(scratch, "repo");
    git(["init", "-q", "-b", "main", repo]);
    put(repo, BASE_FILES);
    git(["-C", repo, "config", "user.email", "probe@example.test"]);
    git(["-C", repo, "config", "user.name", "Probe"]);
    git(["-C", repo, "add", "-A"]);
    git(["-C", repo, "commit", "-qm", "first"]);
    const base = git(["-C", repo, "rev-parse", "HEAD"]);

    /* A disposable bare remote, and the worktree git writes trees through. */
    const bare = join(scratch, "gh.git");
    git(["init", "-q", "--bare", bare]);
    git([`--git-dir=${bare}`, "fetch", repo, `main:refs/heads/main`]);
    const guest = join(scratch, "guest");
    mkdirSync(guest, { recursive: true });
    const index = join(scratch, "guest.idx");
    const snapshot = join(scratch, "snapshot");
    mkdirSync(snapshot, { recursive: true });
    put(snapshot, SNAPSHOT_FILES);
    const expected = treeOf(snapshot, bare, join(scratch, "expected.idx"));
    expect(expected).not.toBe(git([`--git-dir=${bare}`, "rev-parse", "main^{tree}"]));

    const author = { GIT_AUTHOR_NAME: "Probe", GIT_AUTHOR_EMAIL: "probe@example.test", GIT_COMMITTER_NAME: "Probe", GIT_COMMITTER_EMAIL: "probe@example.test" };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const call: Call = {
          method: init?.method ?? "GET",
          url: String(input),
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        };
        calls.push(call);
        const reply = (status: number, body?: unknown) =>
          new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

        if (call.url.endsWith(`/revision/${REVISION}/files`)) {
          return reply(200, {
            identity: REVISION,
            base_commit: base,
            files: [
              { path: "src/page.css", change: "modified", content: SNAPSHOT_FILES["src/page.css"], encoding: "utf-8", mode: "100644" },
              { path: "src/notes.md", change: "untracked", content: SNAPSHOT_FILES["src/notes.md"], encoding: "utf-8", mode: "100644" },
              { path: "removed.css", change: "deleted", deleted: true, mode: "100644" },
            ],
          });
        }
        const path = decodeURIComponent(call.url.replace("https://api.github.com", ""));
        if (path.endsWith("/git/ref/heads/main")) return reply(200, { object: { sha: git([`--git-dir=${bare}`, "rev-parse", "main"]) } });
        if (path.includes("/git/ref/heads/webmaster/")) return reply(404, { message: "Not Found" });
        if (path.endsWith(`/git/commits/${base}`)) return reply(200, { sha: base, tree: { sha: git([`--git-dir=${bare}`, "rev-parse", `${base}^{tree}`]) } });
        if (path.endsWith("/git/blobs")) {
          const content = String(call.body?.content ?? "");
          const sha = execFileSync("git", [`--git-dir=${bare}`, "hash-object", "-w", "--stdin"], { input: content, encoding: "utf8" }).trim();
          return reply(201, { sha });
        }
        if (path.endsWith("/git/trees")) {
          /* git writes the tree, from the base commit's own checkout plus the entries handed over. */
          git([`--git-dir=${bare}`, `--work-tree=${guest}`, "read-tree", "--reset", "-u", "main"], { GIT_INDEX_FILE: index });
          for (const entry of (call.body?.tree ?? []) as { path: string; mode: string; sha: string | null }[]) {
            const at = join(guest, entry.path);
            if (entry.sha === null) {
              rmSync(at, { force: true });
              continue;
            }
            const content = execFileSync("git", [`--git-dir=${bare}`, "cat-file", "blob", entry.sha], { encoding: "utf8" });
            mkdirSync(dirname(at), { recursive: true });
            writeFileSync(at, content);
            if (entry.mode === "100755") chmodSync(at, 0o755);
          }
          git([`--git-dir=${bare}`, `--work-tree=${guest}`, "add", "-A"], { GIT_INDEX_FILE: index });
          return reply(201, { sha: git([`--git-dir=${bare}`, "write-tree"], { GIT_INDEX_FILE: index }) });
        }
        if (path.endsWith("/git/commits") && call.method === "POST") {
          const sha = git([`--git-dir=${bare}`, "commit-tree", String(call.body?.tree), "-p", String((call.body?.parents as string[])[0]), "-m", String(call.body?.message)], author);
          return reply(201, { sha });
        }
        if (path.endsWith("/git/refs") && call.method === "POST") {
          git([`--git-dir=${bare}`, "update-ref", String(call.body?.ref), String(call.body?.sha)]);
          return reply(201, { ref: call.body?.ref });
        }
        if (path.endsWith("/pulls") && call.method === "POST") {
          return reply(201, { html_url: "https://github.com/weareheadless/probe/pull/1" });
        }
        throw new Error(`unexpected request: ${call.method} ${call.url}`);
      }),
    );

    const { database, sqlite } = testDatabase();
    seedTenant(sqlite, "tenant-a");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix', 'weareheadless/probe')")
      .run();
    sqlite
      .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.invalid/v1/workspace', 'token', NULL, 'now', 'now')")
      .run();
    sqlite
      .prepare(
        "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, created_at) VALUES ('proposal-1', 'site-a', 'tenant-a', ?, '', '', 0, '[]', ?, 'proposed', 'now')",
      )
      .run("Make the heading purple", JSON.stringify({ revision: { identity: REVISION, state: "prepared", base_commit: base } }));
    const site = { id: "site-a", customer_id: "tenant-a", url: "https://fixture.invalid", provider: "wix", code_repo: "weareheadless/probe" } as unknown as SiteRow;

    const proposal = (await readProposal(database, "proposal-1"))!;
    const { staged, error } = await stageRevision(database, site, proposal, "operator");

    expect(error).toBeNull();
    expect(staged?.tree).toBe(expected);
    const branch = `refs/heads/${staged!.branch}`;
    expect(git([`--git-dir=${bare}`, "rev-parse", `${branch}^{tree}`])).toBe(expected);
    /* The branch is the snapshot: the same paths, the changed words, and the deleted file gone. */
    const paths = git([`--git-dir=${bare}`, "ls-tree", "-r", "--name-only", branch]).split("\n").sort();
    expect(paths).toEqual(Object.keys(SNAPSHOT_FILES).sort());
    expect(git([`--git-dir=${bare}`, "cat-file", "blob", `${staged!.branch}:src/page.css`])).toBe((SNAPSHOT_FILES["src/page.css"] ?? "").trim());
    /* Its parent is the base she was shown, so its diff is the change and nothing else. */
    expect(git([`--git-dir=${bare}`, "rev-parse", `${branch}^{commit}^`])).toBe(base);
    /* No press, no build: staging wrote a branch and opened a review, nothing more. */
    expect(calls.some((call) => call.url.includes("/dispatches"))).toBe(false);
    expect(calls.some((call) => call.url.includes("/merge"))).toBe(false);
  });
});
