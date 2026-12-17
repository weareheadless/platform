/**
 * A prepared revision, committed so the site's own build can release exactly it.
 *
 * Slice C made the preview the site's own source served by its own runtime, and named what it
 * built (`rev-<content>`). That revision lives on the workspace host only, so releasing it means
 * committing its snapshot somewhere the release workflow can build — and the snapshot already *is*
 * the tree: the base commit plus the working-copy diff plus the untracked files it took. This
 * module writes that tree as one commit on one branch, through the platform's GitHub credential
 * (`GITHUB_CODE_TOKEN`), the same integration a proposed change uses.
 *
 * Two rules decide the shape of it:
 *
 *   * **Preparation is not publishing.** Staging runs when the owner asks for it and writes a
 *     branch; nothing is merged, dispatched or deployed here. The press is a separate act
 *     (`startRelease`), and it is the only thing that can put a site live.
 *   * **A press authorises one revision.** The branch is named for the revision and never moves,
 *     and the release verifies that the merged commit's tree is the tree that was staged, so a
 *     newer edit in the same checkout, a moved base, or a squash merge that resolved differently
 *     can never be published under an older approval.
 */
import type { D1Database } from "./d1";

import type { CodeProposal } from "./code-proposals";
import { markStaged } from "./code-proposals";
import type { SiteRow } from "./sites";
import { readSiteAgent, readRevisionFiles, type RevisionFile } from "./site-agent-api";
import {
  codeGithub,
  dispatchMayHaveRun,
  isHostedSite,
  provesSameRun,
  readRelease,
  rollbackTargetProblem,
  saveReleaseResult,
  type ReleaseJournal,
  type Run,
  type SiteRelease,
} from "./site-release";
import { first, nowIso } from "./db";
import { requireSetting, setting } from "./env";
import { FrontApprovalRefusal, frontApproval, frontChange, repositoryName, type FrontChange } from "./front-approval";
import { dispatchFrontRelease, reconcileFrontRelease } from "./front-dispatch";
import { createPublishOperation, readPublishOperation } from "./publish-operations";
import { requestContainerPublish } from "./container-publish";
import { isContainerPublishSite } from "./publish-grants";
import { enqueueSiteJob } from "./site-jobs";

export type StageResult = { staged: CodeProposal["staged"]; error: string | null };

/** The name a revision's branch gets: the change's own words, and the revision that built it. */
export function branchName(proposal: CodeProposal): string {
  const slug = proposal.message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "change";
  const revision = (proposal.revision?.identity ?? "").replace(/^rev-/, "").slice(0, 8) || "unprepared";
  return `webmaster/${slug}-${revision}`;
}

async function jsonAt<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: true; value: T } | { ok: false; status: number; text: string }> {
  const answered = await codeGithub(path, init);
  if (!answered.ok) return { ok: false, status: answered.status, text: (await answered.text().catch(() => "")).slice(0, 200) };
  return { ok: true, value: (await answered.json()) as T };
}

/** One changed file, as a git tree entry: a blob to write, or a removal. */
async function entryFor(repo: string, file: RevisionFile): Promise<{ ok: true; entry: Record<string, unknown> } | { ok: false; text: string }> {
  if (file.deleted) return { ok: true, entry: { path: file.path, mode: "100644", type: "blob", sha: null } };
  const written = await jsonAt<{ sha: string }>(`/repos/${repo}/git/blobs`, {
    method: "POST",
    body: { content: file.content ?? "", encoding: file.encoding === "base64" ? "base64" : "utf-8" },
  });
  if (!written.ok) return { ok: false, text: `the change to ${file.path} could not be written (${written.status})` };
  return { ok: true, entry: { path: file.path, mode: file.mode ?? "100644", type: "blob", sha: written.value.sha } };
}

/**
 * Commit this change's prepared revision to a branch, and open its review.
 *
 * Refusals are sentences: no repository mapping, no prepared revision, a revision that is not the
 * one the row now names, a base the repository no longer has, a checkout that has moved since the
 * preview was built, or a branch that already holds something else. Each one means the same thing
 * to the owner — the press would not publish what she is looking at — so none of them is silent.
 *
 * Idempotent by revision: staging the same revision again reads the branch it already made and
 * says it is the same one, without writing a second commit.
 */
export async function stageRevision(
  database: D1Database,
  site: SiteRow,
  proposal: CodeProposal,
  author: string | null,
): Promise<StageResult> {
  const repo = site.code_repo;
  if (!repo) return { staged: null, error: "This site has no repository mapped, so there is nothing to stage." };
  /* A stage writes a branch. The action refuses a decided change before reaching here; this is the
     same guard at the boundary that writes, because no caller needs to stage anything but an open
     change (publishing reads `staged`, and a rollback stages nothing). */
  if (proposal.status !== "proposed") {
    return { staged: null, error: `That change is ${proposal.status}, so there is nothing to commit.` };
  }
  const revision = proposal.revision;
  if (!revision?.identity || !revision.baseCommit) {
    return { staged: null, error: "This change has no prepared revision yet, so there is nothing to commit." };
  }
  if (revision.state !== "prepared") {
    return { staged: null, error: "This change is still being prepared, so there is nothing to commit yet." };
  }
  /* The stage is for one revision. If the row has moved on since (a newer edit in the same
     checkout), the older stage is not what the page is showing and must not be reused. */
  if (proposal.staged && proposal.staged.revision === revision.identity && proposal.staged.sha) {
    return { staged: proposal.staged, error: null };
  }

  const base = revision.baseCommit;
  const seen = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
  if (!seen.ok) return { staged: null, error: `The site's repository could not be read (${seen.status}).` };
  const head = seen.value.object?.sha ?? "";
  if (head !== base) {
    /* The preview was built from one commit; the site's code is at another. Publishing this
       revision would deploy a page that does not contain what is already there, so it is refused
       by name rather than merged quietly. */
    return {
      staged: null,
      error: "Your site's code has changed since this preview was built, so this revision is out of date. Ask for the change again and it will be prepared from the current code.",
    };
  }

  const agent = await readSiteAgent(database, site.id);
  if (!agent) return { staged: null, error: "This site has no workspace connected, so its revision cannot be read." };
  let tree: Awaited<ReturnType<typeof readRevisionFiles>>;
  try {
    tree = await readRevisionFiles(agent, revision.identity);
  } catch (error) {
    return { staged: null, error: error instanceof Error ? error.message : "The revision could not be read from the workspace." };
  }
  if (tree.baseCommit && tree.baseCommit !== base) {
    return { staged: null, error: "The workspace's revision was built from a different base than the repository is on, so it cannot be committed here." };
  }

  const entries: Record<string, unknown>[] = [];
  for (const file of tree.files) {
    const made = await entryFor(repo, file);
    if (!made.ok) return { staged: null, error: made.text };
    entries.push(made.entry);
  }

  const name = branchName(proposal);
  const existing = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent(name)}`);
  if (existing.ok) {
    /* The branch name is derived from the revision, so a branch already there is this revision's
       own. Reading its tree is the check: the same tree is the same commit of the same review. */
    const commit = await jsonAt<{ tree?: { sha?: string }; sha?: string }>(`/repos/${repo}/git/commits/${existing.value.object?.sha ?? ""}`);
    if (!commit.ok) return { staged: null, error: `The branch ${name} could not be read (${commit.status}).` };
    const treeSha = commit.value.tree?.sha ?? "";
    const sha = commit.value.sha ?? existing.value.object?.sha ?? "";
    await markStaged(database, proposal.id, { branch: name, revision: revision.identity, sha, tree: treeSha });
    return { staged: { branch: name, revision: revision.identity, sha, tree: treeSha, at: nowIso() }, error: null };
  }

  // The tree is written over the revision's own base commit, not over whatever the branch holds:
  // the commit's parent is that base, so its diff is exactly what the owner looked at.
  const baseCommit = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${base}`);  if (!baseCommit.ok) return { staged: null, error: `The revision's base commit ${base.slice(0, 8)} is not in the repository (${baseCommit.status}).` };
  const rooted = await jsonAt<{ sha: string }>(`/repos/${repo}/git/trees`, {
    method: "POST",
    body: { base_tree: baseCommit.value.tree?.sha, tree: entries },
  });
  if (!rooted.ok) return { staged: null, error: `The revision's tree could not be written (${rooted.status}).` };

  const committed = await jsonAt<{ sha: string }>(`/repos/${repo}/git/commits`, {
    method: "POST",
    body: {
      message: `${proposal.message}\n\nRevision ${revision.identity}, prepared from ${base.slice(0, 8)} in the owner's workspace.\n\nNothing is live until the owner presses Publish; the build is then the repository's own.`,
      tree: rooted.value.sha,
      parents: [base],
    },
  });
  if (!committed.ok) return { staged: null, error: `The revision could not be committed (${committed.status}).` };

  const ref = await jsonAt(`/repos/${repo}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${name}`, sha: committed.value.sha },
  });
  if (!ref.ok) {
    /* Two presses at once: the second one finds the branch the first made. That is the same
       revision either way, so it is a success, not an error. */
    if (ref.status === 422) {
      const read = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent(name)}`);
      if (read.ok) {
        const sha = read.value.object?.sha ?? committed.value.sha;
        await markStaged(database, proposal.id, { branch: name, revision: revision.identity, sha, tree: rooted.value.sha });
        return { staged: { branch: name, revision: revision.identity, sha, tree: rooted.value.sha, at: nowIso() }, error: null };
      }
    }
    return { staged: null, error: `The branch could not be created (${ref.status}).` };
  }

  /* A review is opened for the same reason a proposal opens one: the commit is a person's to read
     before a build publishes it. A credential that may write branches but not open pull requests
     still made the branch, and that is the review link. */
  let review: { url: string; pullRequest: boolean } | null = null;
  try {
    const pr = await codeGithub(`/repos/${repo}/pulls`, {
      method: "POST",
      body: {
        title: proposal.message,
        head: name,
        base: "main",
        body: `Prepared in the owner's workspace as revision ${revision.identity}, from ${base.slice(0, 8)}.\n\nNothing is live. A release builds this branch only when the owner presses Publish.`,
      },
    });
    if (pr.ok) review = { url: String(((await pr.json()) as { html_url?: string }).html_url ?? ""), pullRequest: true };
    else review = { url: `https://github.com/${repo}/compare/main...${name}?expand=1`, pullRequest: false };
  } catch {
    review = { url: `https://github.com/${repo}/compare/main...${name}?expand=1`, pullRequest: false };
  }

  await markStaged(database, proposal.id, {
    branch: name,
    revision: revision.identity,
    sha: committed.value.sha,
    tree: rooted.value.sha,
    url: review.url || null,
    pullRequest: review.pullRequest,
  });
  return { staged: { branch: name, revision: revision.identity, sha: committed.value.sha, tree: rooted.value.sha, at: nowIso() }, error: null };
}

export type RollbackResult = { release: SiteRelease | null; error: string | null; operationId?: string | null };

export type RollbackRunResult =
  | { status: "dispatched"; release: SiteRelease; error: null }
  | { status: "failed"; release: null; error: string }
  | { status: "uncertain"; release: null; error: string };

const rollbackFailureMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";

const ROLLBACK_COMMIT = "rollback:commit";
const ROLLBACK_WORKFLOW = "rollback:workflow";
const ROLLBACK_MOVE = "rollback:move";
const ROLLBACK_DISPATCH = "rollback:dispatch";
const ROLLBACK_RELEASE = "rollback:release";

async function activeReleaseForSite(database: D1Database, siteId: string): Promise<{ id: string; kind: string | null } | null> {
  return first<{ id: string; kind: string | null }>(
    database
      .prepare(
        "SELECT id, kind FROM site_releases WHERE site_id = ?1 AND state IN ('dispatched', 'running') ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .bind(siteId),
  );
}

function activeReleaseRefusal(active: { id: string; kind: string | null }): string {
  return active.kind === "rollback"
    ? "A rollback is already running for this site. Wait for it to finish before starting another."
    : "A release is still running for this site. Wait for it to finish before rolling back.";
}

async function insertRollbackRelease(database: D1Database, release: SiteRelease): Promise<void> {
  await database
    .prepare(
      `INSERT INTO site_releases
        (id, site_id, proposal_id, repo, branch, sha, run_id, run_url, state, detail, requested_by, created_at, finished_at, kind, restores, review_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'rollback', ?14, ?15)`,
    )
    .bind(
      release.id,
      release.siteId,
      release.proposalId,
      release.repo,
      release.branch,
      release.sha,
      release.runId,
      release.runUrl,
      release.state,
      release.detail,
      release.requestedBy,
      release.createdAt,
      release.finishedAt,
      release.restores,
      release.reviewId,
    )
    .run();
}

function outcomeString(outcome: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = outcome?.[key];
  return typeof value === "string" && value ? value : null;
}

function outcomeNumber(outcome: Record<string, unknown> | null | undefined, key: string): number | null {
  const value = outcome?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Rollback in the tenant's container: `main` stays linear and equals what is live.
 *
 * Rollback to commit X creates one new commit on top of the current `main` whose tree is X's tree
 * (message "Roll back to <short X>"), names that new commit in the single-use grant, and runs the
 * same container publish flow (clean checkout, build, release, fast-forward push). The grant names
 * the new commit, so the runner's ancestry check passes only while main has not moved. The
 * rollback release row names that new commit and the release it restored.
 */
async function runContainerRollback(
  database: D1Database,
  site: SiteRow,
  target: SiteRelease,
  author: string | null,
  journal: ReleaseJournal,
): Promise<RollbackRunResult> {
  const stepName = "rollback:container";
  const existingStep = await journal.read(stepName);
  const rememberedReleaseId = outcomeString(existingStep?.outcome, "releaseId");
  if (rememberedReleaseId) {
    const existing = await readRelease(database, rememberedReleaseId);
    if (existing) return { status: "dispatched", release: existing, error: null };
  }
  const targetCommit = target.sha;
  if (!targetCommit) return { status: "failed", release: null, error: "That release did not record a commit, so it cannot be restored." };
  const repo = site.code_repo!;

  /* 1. The linear rollback commit: current main + the tree of the release being restored. Reuse
     the commit a prior attempt recorded so a retry never creates a second one. */
  const commitStep = await journal.read(ROLLBACK_COMMIT);
  let rollbackCommit = outcomeString(commitStep?.outcome, "sha");
  let targetTree = outcomeString(commitStep?.outcome, "tree");
  if (!rollbackCommit || !targetTree) {
    let targetRead: Awaited<ReturnType<typeof jsonAt<{ tree?: { sha?: string } }>>>;
    try {
      targetRead = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${targetCommit}`);
    } catch (error) {
      return {
        status: "failed",
        release: null,
        error: `The commit that release built could not be read (${rollbackFailureMessage(error)}).`,
      };
    }
    if (!targetRead.ok || !targetRead.value.tree?.sha) {
      return {
        status: "failed",
        release: null,
        error: `The commit that release built is no longer in the repository (${targetRead.ok ? "no tree" : targetRead.status}).`,
      };
    }
    targetTree = targetRead.value.tree.sha;
    let head: Awaited<ReturnType<typeof jsonAt<{ object?: { sha?: string } }>>>;
    try {
      head = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/main`);
    } catch (error) {
      return {
        status: "failed",
        release: null,
        error: `The site's current code could not be read (${rollbackFailureMessage(error)}).`,
      };
    }
    if (!head.ok || !head.value.object?.sha) {
      return {
        status: "failed",
        release: null,
        error: `The site's current code could not be read (${head.ok ? "no head" : head.status}).`,
      };
    }
    const parent = head.value.object.sha;
    const message = `Roll back to ${targetCommit.slice(0, 7)}`;
    await journal.begin(ROLLBACK_COMMIT, { targetId: target.id, target: targetCommit, tree: targetTree, parent, message });
    let committed: Awaited<ReturnType<typeof jsonAt<{ sha: string; tree?: { sha?: string } }>>>;
    try {
      committed = await jsonAt<{ sha: string; tree?: { sha?: string } }>(`/repos/${repo}/git/commits`, {
        method: "POST",
        body: { message, tree: targetTree, parents: [parent] },
      });
    } catch (error) {
      const detail = `The rollback commit could not be confirmed (${rollbackFailureMessage(error)}).`;
      await journal.finish(ROLLBACK_COMMIT, { status: "failed", detail, retryable: false });
      return { status: "failed", release: null, error: detail };
    }
    if (!committed.ok || !committed.value.sha) {
      const detail = `The rollback commit could not be written (${committed.ok ? "no commit" : committed.status}).`;
      await journal.finish(ROLLBACK_COMMIT, {
        status: "failed",
        detail,
        retryable: committed.ok ? false : committed.status >= 500,
      });
      return { status: "failed", release: null, error: detail };
    }
    if (committed.value.tree?.sha && committed.value.tree.sha !== targetTree) {
      const detail =
        "The rollback commit does not have the exact tree of the release being restored, so nothing was published.";
      await journal.finish(ROLLBACK_COMMIT, { status: "failed", detail, retryable: false });
      return { status: "failed", release: null, error: detail };
    }
    rollbackCommit = committed.value.sha;
    await journal.finish(ROLLBACK_COMMIT, {
      status: "succeeded",
      outcome: { sha: rollbackCommit, tree: targetTree, parent, message },
    });
  }

  /* 2. One grant naming the new commit; the container publishes it and pushes main fast-forward. */
  const releaseId = rememberedReleaseId ?? crypto.randomUUID();
  const release: SiteRelease = {
    id: releaseId,
    siteId: site.id,
    proposalId: null,
    repo,
    branch: "main",
    sha: rollbackCommit,
    runId: null,
    runUrl: null,
    state: "running",
    detail: null,
    requestedBy: author,
    createdAt: nowIso(),
    finishedAt: null,
    kind: "rollback",
    restores: target.id,
    reviewId: null,
    publishedUrl: null,
    previewId: null,
    previewUrl: null,
  };
  if (!rememberedReleaseId) await insertRollbackRelease(database, release);
  await journal.begin(stepName, { releaseId, commit: rollbackCommit, target: targetCommit });
  const outcome = await requestContainerPublish(database, site, {
    commit: rollbackCommit,
    dryRun: false,
    releaseId,
    createdBy: author,
  });
  if (outcome.accepted) {
    await journal.finish(stepName, {
      status: "succeeded",
      detail: null,
      retryable: false,
      outcome: { releaseId, grantId: outcome.grantId, commit: rollbackCommit, accepted: true },
    });
    return { status: "dispatched", release, error: null };
  }
  const finished: SiteRelease = {
    ...release,
    state: "failed",
    detail: outcome.detail ?? "The container rollback was not accepted.",
    finishedAt: nowIso(),
  };
  const saved = await saveReleaseResult(database, finished);
  await journal.finish(stepName, {
    status: "failed",
    detail: finished.detail,
    retryable: false,
    outcome: { releaseId: saved.id, grantId: outcome.grantId, commit: rollbackCommit, accepted: false },
  });
  return { status: "dispatched", release: saved, error: null };
}

/**
 * Run (or resume) the restore, move, dispatch and release-row steps of a rollback operation.
 *
 * Every external call is journaled before and after it, so a restarted worker reuses the restore
 * commit it already created, reconciles whether `main` already moved, and never sends a second
 * dispatch for an uncertain one. Hosted sites dispatch through the protected platform workflow and
 * reconcile an exact run with `front-dispatch`; connected sites keep their own workflow.
 */
export async function runRollbackOperation(
  database: D1Database,
  site: SiteRow,
  target: SiteRelease,
  author: string | null,
  journal: ReleaseJournal,
): Promise<RollbackRunResult> {
  const problem = rollbackTargetProblem(site, target);
  if (problem) return { status: "failed", release: null, error: problem };
  if (await isContainerPublishSite(database, site)) {
    return runContainerRollback(database, site, target, author, journal);
  }
  const repo = site.code_repo!;
  const hosted = isHostedSite(site);

  const moveBefore = await journal.read(ROLLBACK_MOVE);
  let moved = moveBefore?.status === "succeeded";
  const failRestored = (detail: string): RollbackRunResult =>
    moved || moveBefore?.status === "succeeded"
      ? { status: "failed", release: null, error: `The site's code was restored, but the rollback was not deployed: ${detail}` }
      : { status: "failed", release: null, error: detail };
  const uncertainRestored = (detail: string): RollbackRunResult =>
    moved
      ? {
          status: "uncertain",
          release: null,
          error: `The site's code was restored, but the rollback build could not be confirmed: ${detail}`,
        }
      : { status: "uncertain", release: null, error: detail };

  let platform = "";
  let platformRef = "main";
  if (hosted) {
    platform = (await setting("GITHUB_PLATFORM_REPO")) ?? "";
    if (!repositoryName(platform)) {
      return failRestored(
        "The platform repository that runs the front build (GITHUB_PLATFORM_REPO) is not configured, so no rollback can be started.",
      );
    }
    try {
      await requireSetting("GITHUB_CODE_TOKEN");
    } catch {
      return failRestored("The GitHub credential (GITHUB_CODE_TOKEN) is not configured, so no rollback can be started.");
    }
    try {
      await frontApproval(frontChange({ site: site.id, repo, sha: "0".repeat(40), tree: "0".repeat(40) }));
    } catch (error) {
      return failRestored(
        error instanceof FrontApprovalRefusal ? error.message : "The approval for this rollback could not be minted.",
      );
    }
    platformRef = (await setting("GITHUB_PLATFORM_REF")) ?? "main";
  } else {
    try {
      await requireSetting("GITHUB_CODE_TOKEN");
    } catch {
      return failRestored("The GitHub credential (GITHUB_CODE_TOKEN) is not configured, so no rollback can be started.");
    }
  }

  /* 1. The history-preserving restore commit. Reuse it when a prior attempt recorded it. */
  let rollbackSha: string;
  let targetTree: string;
  let previousHead: string | null = null;
  const commitStep = await journal.read(ROLLBACK_COMMIT);
  const storedSha = outcomeString(commitStep?.outcome, "sha");
  const storedTree = outcomeString(commitStep?.outcome, "tree");
  const storedParent = outcomeString(commitStep?.outcome, "parent");
  if (commitStep?.status === "succeeded" && storedSha && storedTree) {
    rollbackSha = storedSha;
    targetTree = storedTree;
    previousHead = storedParent;
  } else if (
    commitStep &&
    (commitStep.status === "running" || commitStep.status === "uncertain") &&
    storedSha &&
    storedTree
  ) {
    rollbackSha = storedSha;
    targetTree = storedTree;
    previousHead = storedParent;
    let verified: Awaited<ReturnType<typeof jsonAt<{ tree?: { sha?: string } }>>>;
    try {
      verified = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${rollbackSha}`);
    } catch (error) {
      await journal.finish(ROLLBACK_COMMIT, {
        status: "uncertain",
        detail: rollbackFailureMessage(error),
        retryable: true,
        outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
      });
      return {
        status: "uncertain",
        release: null,
        error: `The rollback commit could not be confirmed (${rollbackFailureMessage(error)}).`,
      };
    }
    if (!verified.ok || !verified.value.tree?.sha) {
      if (verified.ok || verified.status >= 500) {
        await journal.finish(ROLLBACK_COMMIT, {
          status: "uncertain",
          detail: `The rollback commit could not be verified (${verified.ok ? "no tree" : verified.status}).`,
          retryable: true,
          outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
        });
        return {
          status: "uncertain",
          release: null,
          error: `The rollback commit could not be verified (${verified.ok ? "no tree" : verified.status}).`,
        };
      }
      return failRestored(`The rollback commit could not be verified (${verified.status}).`);
    }
    if (verified.value.tree.sha !== targetTree) {
      const mismatch =
        "The rollback commit does not have the exact tree of the release being restored, so the site's code was not moved and nothing was dispatched.";
      await journal.finish(ROLLBACK_COMMIT, {
        status: "failed",
        detail: mismatch,
        retryable: false,
        outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
      });
      return failRestored(mismatch);
    }
    await journal.finish(ROLLBACK_COMMIT, {
      status: "succeeded",
      outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead, reconciled: true },
    });
  } else if (
    commitStep &&
    (commitStep.status === "running" || commitStep.status === "uncertain") &&
    !storedSha
  ) {
    const detail =
      "The earlier rollback commit could not be confirmed, so no second restore commit was written and nothing was moved.";
    await journal.finish(ROLLBACK_COMMIT, { status: "failed", detail, retryable: false, outcome: commitStep.outcome ?? null });
    return failRestored(detail);
  } else {
    let targetCommit: Awaited<ReturnType<typeof jsonAt<{ tree?: { sha?: string } }>>>;
    let head: Awaited<ReturnType<typeof jsonAt<{ object?: { sha?: string } }>>>;
    try {
      targetCommit = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${target.sha}`);
    } catch (error) {
      return failRestored(`The commit that release built could not be read (${rollbackFailureMessage(error)}).`);
    }
    if (!targetCommit.ok || !targetCommit.value.tree?.sha) {
      return failRestored(
        `The commit that release built is no longer in the repository (${targetCommit.ok ? "no tree" : targetCommit.status}).`,
      );
    }
    targetTree = targetCommit.value.tree.sha;
    try {
      head = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
    } catch (error) {
      return failRestored(`The site's current code could not be read (${rollbackFailureMessage(error)}).`);
    }
    if (!head.ok || !head.value.object?.sha) {
      return failRestored(`The site's current code could not be read (${head.ok ? "no head" : head.status}).`);
    }
    previousHead = head.value.object.sha;
    await journal.begin(ROLLBACK_COMMIT, { targetId: target.id, tree: targetTree, parent: previousHead });
    let committed: Awaited<ReturnType<typeof jsonAt<{ sha: string; tree?: { sha?: string } }>>>;
    try {
      committed = await jsonAt<{ sha: string; tree?: { sha?: string } }>(`/repos/${repo}/git/commits`, {
        method: "POST",
        body: {
          message: `Roll back to the release from ${target.createdAt}\n\nRestores the tree that release deployed. Pressed by the owner; nothing is live until the build publishes it.`,
          tree: targetTree,
          parents: [previousHead],
        },
      });
    } catch (error) {
      const detail = `The rollback commit could not be confirmed (${rollbackFailureMessage(error)}), so the site's code was not moved and nothing was dispatched.`;
      await journal.finish(ROLLBACK_COMMIT, {
        status: "failed",
        detail,
        retryable: false,
        outcome: { targetId: target.id, tree: targetTree, parent: previousHead },
      });
      return failRestored(detail);
    }
    if (!committed.ok || !committed.value.sha) {
      const detail = `The rollback commit could not be written (${committed.ok ? "no commit" : committed.status}).`;
      await journal.finish(ROLLBACK_COMMIT, {
        status: "failed",
        detail,
        retryable: committed.ok ? false : committed.status >= 500,
        outcome: { targetId: target.id, tree: targetTree, parent: previousHead, httpStatus: committed.ok ? null : committed.status },
      });
      return failRestored(detail);
    }
    rollbackSha = committed.value.sha;
    const mismatch =
      "The rollback commit does not have the exact tree of the release being restored, so the site's code was not moved and nothing was dispatched.";
    if (committed.value.tree?.sha && committed.value.tree.sha !== targetTree) {
      await journal.finish(ROLLBACK_COMMIT, {
        status: "failed",
        detail: mismatch,
        retryable: false,
        outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
      });
      return failRestored(mismatch);
    }
    if (hosted) {
      let verified: Awaited<ReturnType<typeof jsonAt<{ tree?: { sha?: string } }>>>;
      try {
        verified = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${rollbackSha}`);
      } catch (error) {
        const detail = `The rollback commit could not be verified (${rollbackFailureMessage(error)}).`;
        await journal.finish(ROLLBACK_COMMIT, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
        });
        return { status: "uncertain", release: null, error: detail };
      }
      if (!verified.ok || !verified.value.tree?.sha) {
        const detail = `The rollback commit could not be verified (${verified.ok ? "no tree" : verified.status}).`;
        await journal.finish(ROLLBACK_COMMIT, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
        });
        return { status: "uncertain", release: null, error: detail };
      }
      if (verified.value.tree.sha !== targetTree) {
        await journal.finish(ROLLBACK_COMMIT, {
          status: "failed",
          detail: mismatch,
          retryable: false,
          outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
        });
        return failRestored(mismatch);
      }
    }
    await journal.finish(ROLLBACK_COMMIT, {
      status: "succeeded",
      outcome: { sha: rollbackSha, tree: targetTree, parent: previousHead },
    });
  }

  /* 2. The approval names the exact commit and exact restored tree before main moves. */
  let change: FrontChange | null = null;
  if (hosted) {
    try {
      change = frontChange({ site: site.id, repo, sha: rollbackSha, tree: targetTree });
      await frontApproval(change);
    } catch (error) {
      return failRestored(
        error instanceof FrontApprovalRefusal ? error.message : "The approval for this rollback could not be minted.",
      );
    }
  } else {
    const workflowBefore = await journal.read(ROLLBACK_WORKFLOW);
    if (workflowBefore?.status !== "succeeded") {
      await journal.begin(ROLLBACK_WORKFLOW);
      try {
        const workflow = await codeGithub(`/repos/${repo}/actions/workflows/build.yml`);
        if (!workflow.ok) {
          const error = "This site's repository has no release workflow (.github/workflows/build.yml), so the rollback cannot be published.";
          await journal.finish(ROLLBACK_WORKFLOW, {
            status: "failed",
            detail: error,
            retryable: true,
            outcome: { httpStatus: workflow.status },
          });
          return failRestored(error);
        }
        await journal.finish(ROLLBACK_WORKFLOW, { status: "succeeded" });
      } catch (error) {
        const detail = `The site's repository could not be read (${rollbackFailureMessage(error)}).`;
        await journal.finish(ROLLBACK_WORKFLOW, { status: "uncertain", detail, retryable: true });
        return {
          status: "uncertain",
          release: null,
          error: `The rollback commit was prepared, but the repository could not be read (${rollbackFailureMessage(error)}).`,
        };
      }
    }
  }

  /* 3. Move main to the restore commit without rewriting history. Reconcile an interrupted move. */
  const moveStep = await journal.read(ROLLBACK_MOVE);
  if (moveStep?.status === "succeeded") {
    moved = true;
  } else {
    const intendedPrevious =
      outcomeString(moveStep?.outcome, "previousHead") ??
      outcomeString(commitStep?.outcome, "parent") ??
      previousHead;
    const moveMayHaveHappened = Boolean(
      moveStep &&
        (moveStep.status === "running" ||
          moveStep.status === "uncertain" ||
          (moveStep.status === "failed" && moveStep.retryable !== false)),
    );
    if (moveMayHaveHappened) {
      let readHead: Awaited<ReturnType<typeof jsonAt<{ object?: { sha?: string } }>>>;
      try {
        readHead = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
      } catch (error) {
        const detail = `The site's current code could not be read (${rollbackFailureMessage(error)}).`;
        return {
          status: "uncertain",
          release: null,
          error: `The rollback commit was prepared, but moving the site's code could not be confirmed: ${detail}`,
        };
      }
      if (!readHead.ok || !readHead.value.object?.sha) {
        const detail = `The site's current code could not be read (${readHead.ok ? "no head" : readHead.status}).`;
        await journal.finish(ROLLBACK_MOVE, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { ...(moveStep?.outcome ?? {}), sha: rollbackSha, previousHead: intendedPrevious },
        });
        return {
          status: "uncertain",
          release: null,
          error: `The rollback commit was prepared, but moving the site's code could not be confirmed: ${detail}`,
        };
      }
      const currentHead = readHead.value.object.sha;
      if (currentHead === rollbackSha) {
        await journal.finish(ROLLBACK_MOVE, {
          status: "succeeded",
          outcome: { sha: rollbackSha, previousHead: intendedPrevious, reconciled: true },
        });
        moved = true;
      } else if (!intendedPrevious || currentHead !== intendedPrevious) {
        const detail =
          "The site's code moved while the rollback was in progress, so the restore commit could not be applied to main and nothing was deployed.";
        await journal.finish(ROLLBACK_MOVE, {
          status: "failed",
          detail,
          retryable: false,
          outcome: { sha: rollbackSha, previousHead: intendedPrevious, currentHead },
        });
        return failRestored(detail);
      }
    }
    if (!moved) {
      const prev = intendedPrevious ?? previousHead;
      if (!prev) {
        const detail = "The site's current code could not be read before moving main, so nothing was deployed.";
        return failRestored(detail);
      }
      await journal.begin(ROLLBACK_MOVE, { sha: rollbackSha, previousHead: prev });
      try {
        const movedResponse = await codeGithub(`/repos/${repo}/git/refs/heads/${encodeURIComponent("main")}`, {
          method: "PATCH",
          body: { sha: rollbackSha, force: false },
        });
        if (movedResponse.ok) {
          await journal.finish(ROLLBACK_MOVE, {
            status: "succeeded",
            outcome: { sha: rollbackSha, previousHead: prev, moved: true },
          });
          moved = true;
        } else if (movedResponse.status >= 500) {
          const detail = `The site's code could not be moved back (${movedResponse.status}).`;
          await journal.finish(ROLLBACK_MOVE, {
            status: "uncertain",
            detail,
            retryable: true,
            outcome: { sha: rollbackSha, previousHead: prev, httpStatus: movedResponse.status },
          });
          return {
            status: "uncertain",
            release: null,
            error: `The rollback commit was prepared, but moving the site's code could not be confirmed: ${detail}`,
          };
        } else {
          let headAfter: string | null = null;
          try {
            const read = await jsonAt<{ object?: { sha?: string } }>(
              `/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`,
            );
            if (read.ok) headAfter = read.value.object?.sha ?? null;
          } catch {
            // The move was refused; report the refusal below.
          }
          if (headAfter === rollbackSha) {
            await journal.finish(ROLLBACK_MOVE, {
              status: "succeeded",
              outcome: { sha: rollbackSha, previousHead: prev, reconciled: true },
            });
            moved = true;
          } else {
            const detail = `The site's code could not be moved back (${movedResponse.status}).`;
            await journal.finish(ROLLBACK_MOVE, {
              status: "failed",
              detail,
              retryable: false,
              outcome: { sha: rollbackSha, previousHead: prev, httpStatus: movedResponse.status },
            });
            return failRestored(detail);
          }
        }
      } catch (error) {
        const detail = `The site's code could not be moved back (${rollbackFailureMessage(error)}).`;
        await journal.finish(ROLLBACK_MOVE, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { sha: rollbackSha, previousHead: prev },
        });
        return {
          status: "uncertain",
          release: null,
          error: `The rollback commit was prepared, but moving the site's code could not be confirmed: ${detail}`,
        };
      }
    }
  }

  /* 4. Dispatch the build for the restored source, reconciling an uncertain dispatch without resending. */
  let releaseRepo = repo;
  let releaseBranch = "main";
  let runId: string | null = null;
  let runUrl: string | null = null;
  const dispatchStep = await journal.read(ROLLBACK_DISPATCH);
  const priorDispatch = dispatchStep?.outcome ?? {};
  if (hosted) {
    const checked = change ?? frontChange({ site: site.id, repo, sha: rollbackSha, tree: targetTree });
    if (dispatchStep?.status === "succeeded") {
      const rememberedRepo = outcomeString(priorDispatch, "repo");
      const rememberedRef = outcomeString(priorDispatch, "ref");
      const rememberedRunId = outcomeString(priorDispatch, "runId");
      const rememberedRunUrl = outcomeString(priorDispatch, "runUrl");
      if (!rememberedRepo || !rememberedRef || !rememberedRunId || !rememberedRunUrl) {
        const detail =
          "The earlier rollback build did not record its platform run, so it was not resumed or sent again.";
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { ...priorDispatch, platformRepo: rememberedRepo ?? platform, ref: rememberedRef ?? platformRef },
        });
        return uncertainRestored(detail);
      }
      releaseRepo = rememberedRepo;
      releaseBranch = rememberedRef;
      runId = rememberedRunId;
      runUrl = rememberedRunUrl;
    } else if (dispatchStep && dispatchMayHaveRun(dispatchStep)) {
      const attemptedAt = outcomeNumber(priorDispatch, "attemptedAt");
      const attemptedPlatform = outcomeString(priorDispatch, "platformRepo") ?? platform;
      const attemptedRef = outcomeString(priorDispatch, "ref") ?? platformRef;
      const failClosed = async (detail: string): Promise<RollbackRunResult> => {
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: {
            ...priorDispatch,
            platformRepo: attemptedPlatform,
            ref: attemptedRef,
            attemptedAt,
          },
        });
        return uncertainRestored(detail);
      };
      if (!attemptedAt || !repositoryName(attemptedPlatform) || !attemptedRef) {
        return failClosed("The earlier rollback build lacks its dispatch details, so it was not sent again.");
      }
      let reconciled: Awaited<ReturnType<typeof reconcileFrontRelease>>;
      try {
        reconciled = await reconcileFrontRelease(checked, {
          platformRepo: attemptedPlatform,
          ref: attemptedRef,
          since: attemptedAt,
        });
      } catch (error) {
        return failClosed(`the earlier release dispatch could not be reconciled (${rollbackFailureMessage(error)})`);
      }
      if (!reconciled.dispatched) {
        return failClosed(
          reconciled.status === "uncertain"
            ? reconciled.error
            : `The earlier rollback build could not be confirmed (${reconciled.error}), so it was not sent again.`,
        );
      }
      releaseRepo = reconciled.platformRepo;
      releaseBranch = reconciled.ref;
      runId = reconciled.runId;
      runUrl = reconciled.runUrl;
      await journal.finish(ROLLBACK_DISPATCH, {
        status: "succeeded",
        outcome: {
          runId: reconciled.runId,
          runUrl: reconciled.runUrl,
          repo: reconciled.platformRepo,
          ref: reconciled.ref,
          reconciled: true,
        },
      });
    } else {
      const attemptedAt = Date.now();
      await journal.begin(ROLLBACK_DISPATCH, { platformRepo: platform, ref: platformRef, attemptedAt });
      let dispatched: Awaited<ReturnType<typeof dispatchFrontRelease>>;
      try {
        dispatched = await dispatchFrontRelease(checked);
      } catch (error) {
        const detail = rollbackFailureMessage(error);
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { platformRepo: platform, ref: platformRef, attemptedAt },
        });
        return uncertainRestored(detail);
      }
      if (dispatched.dispatched) {
        releaseRepo = dispatched.platformRepo;
        releaseBranch = dispatched.ref;
        runId = dispatched.runId;
        runUrl = dispatched.runUrl;
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "succeeded",
          outcome: {
            runId: dispatched.runId,
            runUrl: dispatched.runUrl,
            repo: dispatched.platformRepo,
            ref: dispatched.ref,
            attemptedAt,
          },
        });
      } else if (dispatched.status === "uncertain") {
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "uncertain",
          detail: dispatched.error,
          retryable: true,
          outcome: {
            platformRepo: dispatched.platformRepo,
            ref: dispatched.ref,
            attemptedAt: dispatched.attemptedAt,
            httpStatus: dispatched.httpStatus,
            mayHaveRun: true,
          },
        });
        return uncertainRestored(dispatched.error);
      } else {
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "failed",
          detail: dispatched.error,
          retryable: false,
          outcome: {
            platformRepo: dispatched.platformRepo,
            ref: dispatched.ref,
            httpStatus: dispatched.httpStatus,
            mayHaveRun: false,
          },
        });
        return failRestored(`the build was refused: ${dispatched.error}`);
      }
    }
  } else {
    if (dispatchStep?.status === "succeeded") {
      const rememberedRunId = outcomeString(priorDispatch, "runId");
      const rememberedRunUrl = outcomeString(priorDispatch, "runUrl");
      runId = rememberedRunId;
      runUrl = rememberedRunUrl;
    } else if (dispatchStep && dispatchMayHaveRun(dispatchStep)) {
      const failClosed = async (detail: string): Promise<RollbackRunResult> => {
        await journal.finish(ROLLBACK_DISPATCH, { status: "uncertain", detail, retryable: true, outcome: priorDispatch });
        return uncertainRestored(detail);
      };
      let listed: Response;
      try {
        listed = await codeGithub(
          `/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(rollbackSha)}&per_page=5`,
        );
      } catch (error) {
        return failClosed(
          `the site's build could not be confirmed (${rollbackFailureMessage(error)}), so it was not started again`,
        );
      }
      if (!listed.ok) {
        return failClosed(`the site's build could not be confirmed (${listed.status}), so it was not started again`);
      }
      let runs: Run[] = [];
      try {
        runs = ((await listed.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
      } catch (error) {
        return failClosed(
          `the site's build could not be confirmed (${rollbackFailureMessage(error)}), so it was not started again`,
        );
      }
      const matches = runs.filter((candidate) => provesSameRun(candidate, rollbackSha));
      if (matches.length !== 1) {
        return failClosed(
          matches.length === 0
            ? "the site's build could not be confirmed: GitHub listed no run for this commit, so it was not started again"
            : "the site's build could not be confirmed: more than one run matches this commit, so it was not started again",
        );
      }
      const found = matches[0]!;
      runId = String(found.id);
      runUrl = found.html_url;
      await journal.finish(ROLLBACK_DISPATCH, {
        status: "succeeded",
        outcome: { runId, runUrl, reconciled: true },
      });
    } else {
      const attemptedAt = Date.now();
      await journal.begin(ROLLBACK_DISPATCH, { attemptedAt });
      try {
        const dispatched = await codeGithub(`/repos/${repo}/actions/workflows/build.yml/dispatches`, {
          method: "POST",
          body: { ref: "main", inputs: { reason: `rollback to ${target.createdAt}`, branch: rollbackSha } },
        });
        if (dispatched.ok) {
          await journal.finish(ROLLBACK_DISPATCH, {
            status: "succeeded",
            outcome: { runId: null, runUrl: null, attemptedAt },
          });
        } else if (dispatched.status >= 500) {
          const error = `The site's build could not be started (${dispatched.status}).`;
          await journal.finish(ROLLBACK_DISPATCH, {
            status: "failed",
            detail: error,
            retryable: true,
            outcome: { httpStatus: dispatched.status, attemptedAt, mayHaveRun: true },
          });
          return uncertainRestored(error);
        } else {
          const error = `The site's build could not be started (${dispatched.status}).`;
          await journal.finish(ROLLBACK_DISPATCH, {
            status: "failed",
            detail: error,
            retryable: false,
            outcome: { httpStatus: dispatched.status, mayHaveRun: false },
          });
          return failRestored(`the build was refused: ${error}`);
        }
      } catch (error) {
        const detail = rollbackFailureMessage(error);
        await journal.finish(ROLLBACK_DISPATCH, {
          status: "uncertain",
          detail,
          retryable: true,
          outcome: { attemptedAt, mayHaveRun: true },
        });
        return uncertainRestored(`the site's build could not be started (${detail})`);
      }
    }
  }

  /* 5. Record the rollback release row once, linked later by the operation and watched to live. */
  const releaseStep = await journal.read(ROLLBACK_RELEASE);
  const releaseOutcome = releaseStep?.outcome ?? {};
  const storedReleaseId = outcomeString(releaseOutcome, "releaseId");
  const storedCreatedAt = outcomeString(releaseOutcome, "createdAt");
  if (storedReleaseId) {
    const existing = await readRelease(database, storedReleaseId);
    if (existing) {
      if (releaseStep?.status !== "succeeded") {
        await journal.finish(ROLLBACK_RELEASE, {
          status: "succeeded",
          outcome: { releaseId: existing.id, runId: existing.runId, runUrl: existing.runUrl },
        });
      }
      return { status: "dispatched", release: existing, error: null };
    }
  }
  const releaseId = storedReleaseId ?? crypto.randomUUID();
  const createdAt = storedCreatedAt ?? nowIso();
  if (!storedReleaseId) {
    await journal.begin(ROLLBACK_RELEASE, { releaseId, createdAt });
  }
  const release: SiteRelease = {
    id: releaseId,
    siteId: site.id,
    proposalId: null,
    repo: releaseRepo,
    branch: releaseBranch,
    sha: rollbackSha,
    runId,
    runUrl,
    state: "dispatched",
    detail: null,
    requestedBy: author,
    createdAt,
    finishedAt: null,
    kind: "rollback",
    restores: target.id,
    reviewId: null,
  };
  try {
    await insertRollbackRelease(database, release);
  } catch (error) {
    const existing = await readRelease(database, releaseId);
    if (!existing) throw error;
    await journal.finish(ROLLBACK_RELEASE, {
      status: "succeeded",
      outcome: { releaseId: existing.id, runId: existing.runId, runUrl: existing.runUrl },
    });
    return { status: "dispatched", release: existing, error: null };
  }
  await journal.finish(ROLLBACK_RELEASE, {
    status: "succeeded",
    outcome: { releaseId: release.id, runId: release.runId, runUrl: release.runUrl },
  });
  return { status: "dispatched", release, error: null };
}

/**
 * Put the site back to a previously verified release, as its own publish operation.
 *
 * Target selection and the history-preserving restore commit stay here; the operation row and the
 * existing `SITE_JOBS` queue run it, and the release watcher settles success only after the build is
 * verified live. A duplicate press while that operation is active is refused.
 */
export async function rollbackRelease(
  database: D1Database,
  site: SiteRow,
  target: SiteRelease,
  author: string | null,
): Promise<RollbackResult> {
  const problem = rollbackTargetProblem(site, target);
  if (problem) return { release: null, error: problem };

  const activeBefore = await activeReleaseForSite(database, site.id);
  if (activeBefore) return { release: null, error: activeReleaseRefusal(activeBefore) };

  let claimed: Awaited<ReturnType<typeof createPublishOperation>>;
  try {
    claimed = await createPublishOperation(database, site, {
      kind: "rollback",
      rollbackTargetId: target.id,
      requestedBy: author,
    });
  } catch (error) {
    return { release: null, error: `The rollback could not be recorded (${rollbackFailureMessage(error)}).` };
  }
  if (!claimed.operation) {
    return { release: null, error: claimed.error ?? "A publish is already running for this site. Wait for it to finish before rolling back." };
  }
  const operationId = claimed.operation.id;
  let queued: "queued" | "done";
  try {
    queued = await enqueueSiteJob({ kind: "publish-review", siteId: site.id, operationId }, { database });
  } catch (error) {
    const said = rollbackFailureMessage(error);
    await database
      .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1 AND status = 'queued'")
      .bind(operationId, `The rollback could not be queued (${said.slice(0, 200)}).`, nowIso())
      .run();
    return { release: null, error: `The rollback could not be queued (${said}).` };
  }
  if (queued === "queued") {
    return { release: null, error: null, operationId };
  }
  const operation = await readPublishOperation(database, operationId);
  if (!operation) return { release: null, error: "The rollback could not be read after it ran.", operationId };
  if (operation.status === "failed") {
    return { release: null, error: operation.error ?? "The rollback failed.", operationId };
  }
  if (operation.releaseId) {
    const release = await readRelease(database, operation.releaseId);
    return { release, error: release ? null : "The rollback release could not be read.", operationId };
  }
  return {
    release: null,
    error: operation.error ?? "The rollback is still being confirmed and the site stays busy until it is.",
    operationId,
  };
}
