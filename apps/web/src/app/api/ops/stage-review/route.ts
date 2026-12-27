/**
 * Operator only: hold an existing branch of a site's own repository as one review.
 *
 *   POST /api/ops/stage-review   Authorization: Bearer <OPS_TOKEN>
 *   { "siteId": "…", "branch": "feat/…", "sha": "<full 40/64-hex sha>", "message": "…", "dryRun": true }
 *
 * A branch that already exists is not something the workspace prepared, so there is no revision to
 * copy: the commit on the branch *is* the revision, and this records exactly the three things a
 * press has to match — the branch, its commit and that commit's tree — through the same rows and
 * the same functions the product's own staging uses (`createProposal`, `recordReview`,
 * `markStaged`). The review host builds that commit over the live CMS, so the page the owner is
 * shown is the one the press would publish; nothing is dispatched, merged or deployed.
 *
 * The commit is read from the site's repository through the platform's GitHub credential, and the
 * ref must be at the sha that was named. A branch that has moved since the operator looked at it
 * is refused rather than staged, because the review would otherwise draw a commit nobody read.
 * Its first parent must also be the repository's current `main`: a branch reused after its
 * earlier commit was squash-merged has the same tree as `main` but a parent that `main` no longer
 * is, so a press of it would publish over code the review never contained.
 */
import { same } from "@/lib/autopilot-lane";
import { createProposal, markStaged, readProposal } from "@/lib/code-proposals";
import { db, first, nowIso } from "@/lib/db";
import { requireSetting } from "@/lib/env";
import { codeGithub } from "@/lib/site-release";
import { recordReview } from "@/lib/site-reviews";
import { readSiteById } from "@/lib/sites";

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
/**
 * A branch name is one path in the repository. `..`, a leading or trailing slash and a trailing
 * `.lock` are the shapes that make the ref API read something other than the branch named.
 */
const BRANCH = /^[A-Za-z0-9._/-]+$/;

const MAX_MESSAGE = 200;

function failure(status: number, error: string, detail?: string): Response {
  return Response.json(
    { error, ...(detail ? { detail } : {}) },
    { status, headers: { "cache-control": "no-store" } },
  );
}

type Answered<T> = { ok: true; value: T } | { ok: false; status: number; text: string };

async function github<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<Answered<T>> {
  const answer = await codeGithub(path, init);
  if (!answer.ok) {
    return { ok: false, status: answer.status, text: (await answer.text().catch(() => "")).slice(0, 200) };
  }
  return { ok: true, value: (await answer.json()) as T };
}

/**
 * The pull request for this branch, or the comparison that stands in for one.
 *
 * The same rule the product's staging follows: a credential that may write a branch but not open
 * a pull request still made the branch, and the compare link is where a person reads it. A 422
 * means the pull request already exists for this head, so it is read rather than reported.
 */
async function reviewLink(repo: string, branch: string, title: string, sha: string): Promise<{ url: string; pullRequest: boolean }> {
  const compare = `https://github.com/${repo}/compare/main...${branch}?expand=1`;
  try {
    const opened = await codeGithub(`/repos/${repo}/pulls`, {
      method: "POST",
      body: {
        title,
        head: branch,
        base: "main",
        body: `Staged from ${branch} at ${sha.slice(0, 12)} by the operator.\n\nNothing is live. A release builds this branch only when the owner presses Publish.`,
      },
    });
    if (opened.ok) {
      const said = (await opened.json().catch(() => ({}))) as { html_url?: string };
      return { url: String(said.html_url ?? "") || compare, pullRequest: true };
    }
    if (opened.status === 422) {
      const existing = await github<{ html_url?: string }[]>(
        `/repos/${repo}/pulls?head=${encodeURIComponent(`${repo.split("/")[0]}:${branch}`)}&base=main&state=open`,
      );
      const url = existing.ok ? existing.value[0]?.html_url : undefined;
      if (url) return { url, pullRequest: true };
    }
  } catch {
    /* No credential to open a pull request with: the branch is still the review. */
  }
  return { url: compare, pullRequest: false };
}

export async function POST(request: Request): Promise<Response> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token || !same(token, await requireSetting("OPS_TOKEN"))) return new Response("Forbidden", { status: 403 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return failure(400, "invalid_json");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return failure(400, "invalid_request");
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "siteId" && key !== "branch" && key !== "sha" && key !== "message" && key !== "dryRun") {
      return failure(400, "unexpected_field", key);
    }
  }
  const siteId = typeof record.siteId === "string" ? record.siteId.trim() : "";
  if (!siteId || siteId.length > 128) return failure(400, "siteId_required");
  const branch = typeof record.branch === "string" ? record.branch.trim() : "";
  if (!branch || branch.length > 200) return failure(400, "branch_required");
  if (!BRANCH.test(branch) || branch.includes("..") || branch.startsWith("/") || branch.endsWith("/") || branch.endsWith(".lock")) {
    return failure(400, "invalid_branch");
  }
  const sha = typeof record.sha === "string" ? record.sha.trim() : "";
  if (!SHA.test(sha)) return failure(400, "invalid_sha");
  const asked = typeof record.message === "string" ? record.message.trim() : "";
  if (asked.length > MAX_MESSAGE) return failure(400, "message_too_long");
  const dryRun = record.dryRun === true;

  const database = await db();
  const site = await readSiteById(database, siteId);
  if (!site) return failure(404, "no_such_site");
  const repo = site.code_repo?.trim();
  if (!repo) return failure(409, "no_repository", "This site has no repository mapped, so there is nothing to stage.");

  let baseCommit: string | null;
  let mainHead: string;
  let tree: string;
  try {
    const ref = await github<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
    if (!ref.ok) {
      return failure(409, "branch_unreadable", `The branch ${branch} could not be read from ${repo} (${ref.status}).`);
    }
    const head = ref.value.object?.sha ?? "";
    if (head !== sha) {
      return failure(
        409,
        "branch_moved",
        `The branch ${branch} is at ${head.slice(0, 12) || "an unknown commit"}, not ${sha.slice(0, 12)}. Stage the commit the branch is on now.`,
      );
    }
    const commit = await github<{ tree?: { sha?: string }; parents?: { sha?: string }[] }>(`/repos/${repo}/git/commits/${sha}`);
    if (!commit.ok) {
      return failure(409, "commit_unreadable", `The commit ${sha.slice(0, 12)} could not be read from ${repo} (${commit.status}).`);
    }
    tree = commit.value.tree?.sha ?? "";
    baseCommit = commit.value.parents?.[0]?.sha ?? null;
    if (!tree) {
      return failure(409, "commit_unreadable", `The commit ${sha.slice(0, 12)} names no tree, so a release could not verify it.`);
    }
    const object = await github<{ sha?: string }>(`/repos/${repo}/git/trees/${tree}`);
    if (!object.ok) {
      return failure(409, "tree_unreadable", `The tree ${tree.slice(0, 12)} of commit ${sha.slice(0, 12)} could not be read (${object.status}).`);
    }
    /* A review is pressed over the code `main` holds now. A commit whose parent is any other
       commit (a branch reused after a squash merge, the same tree on a diverged history) would
       publish over code nobody reviewed, so it is refused by name rather than rebased here. */
    const main = await github<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
    if (!main.ok) {
      return failure(409, "main_unreadable", `The main branch of ${repo} could not be read (${main.status}).`);
    }
    mainHead = main.value.object?.sha ?? "";
    if (baseCommit !== mainHead) {
      return Response.json(
        {
          error: "stale_base",
          message: `The commit's parent is not the site's current main (${(baseCommit ?? "").slice(0, 12) || "no parent"} vs ${mainHead.slice(0, 12) || "an unknown commit"}). Rebase it onto main and stage again.`,
          baseCommit,
          main: mainHead,
        },
        { status: 409, headers: { "cache-control": "no-store" } },
      );
    }
  } catch (error) {
    const said = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
    return failure(502, "github_unavailable", `The site's repository could not be read (${said}).`);
  }

  const identity = `rev-${sha.slice(0, 12)}`;
  const message = asked || `Review ${branch} at ${sha.slice(0, 12)}`;
  const plan = { siteId: site.id, customerId: site.customer_id, repo, branch, sha, baseCommit, tree, identity };

  if (dryRun) {
    return Response.json({ ...plan, dryRun: true, proposalId: null, reviewId: null, url: null, pullRequest: null, reused: false }, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  }

  /* Staging the same commit twice is the same review, the way the product's own stage is
     idempotent by revision: the branch name would be the same one, so the row it made is reused
     while its review for this revision is still the site's ready one. */
  const reusable = await first<{ id: string }>(
    database
      .prepare(
        `SELECT p.id FROM code_proposals p
           JOIN site_reviews s ON s.proposal_id = p.id AND s.status = 'ready'
          WHERE p.site_id = ?1 AND p.staged_sha = ?2 AND p.status = 'proposed'
            AND json_extract(s.source_json, '$.identity') = ?3
          ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
      )
      .bind(site.id, sha, identity),
  );
  if (reusable) {
    const held = await readProposal(database, reusable.id);
    const review = await first<{ id: string }>(
      database
        .prepare("SELECT id FROM site_reviews WHERE proposal_id = ?1 AND status = 'ready' ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .bind(reusable.id),
    );
    return Response.json(
      { ...plan, dryRun: false, proposalId: reusable.id, reviewId: review?.id ?? null, url: held?.url ?? null, pullRequest: held?.pull_request ?? null, reused: true },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  }

  const proposal = await createProposal(database, {
    site_id: site.id,
    customer_id: site.customer_id,
    message,
    /* The product's workspace stage keeps `branch` for the turn's own branch and puts the commit
       it made in `staged`; a branch an operator hands over is the same case. */
    branch: "",
    url: "",
    pull_request: false,
    files: [],
    preview: null,
    author: "operator",
    revision: {
      identity,
      state: "prepared",
      baseCommit,
      tree,
      manifest: [],
      manifestTotal: 0,
      error: null,
      preparedAt: nowIso(),
    },
  });

  let review;
  try {
    review = await recordReview(database, site, {
      message,
      proposalId: proposal.id,
      identity,
      baseCommit,
      tree,
      author: "operator",
    });
  } catch (error) {
    /* A proposal with no review would be offered as a press with nothing behind it, so it
       is withdrawn by the same status field a decision uses and drops out of the offer list. */
    await database.prepare("UPDATE code_proposals SET status = 'withdrawn' WHERE id = ?1").bind(proposal.id).run();
    const said = error instanceof Error ? error.message.slice(0, 300) : "unknown error";
    return failure(502, "review_failed", `The review could not be recorded, so nothing was staged (${said}).`);
  }

  const link = await reviewLink(repo, branch, message, sha);
  await markStaged(database, proposal.id, {
    branch,
    revision: identity,
    sha,
    tree,
    url: link.url || null,
    pullRequest: link.pullRequest,
  });

  return Response.json(
    { ...plan, dryRun: false, proposalId: proposal.id, reviewId: review.id, url: link.url || null, pullRequest: link.pullRequest, reused: false },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
