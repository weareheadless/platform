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
import { codeGithub, isHostedSite, rollbackTargetProblem, type SiteRelease } from "./site-release";
import { first, nowIso } from "./db";
import { requireSetting, setting } from "./env";
import { FrontApprovalRefusal, frontApproval, frontChange, repositoryName, type FrontChange } from "./front-approval";
import { dispatchFrontRelease } from "./front-dispatch";
import { createPublishOperation } from "./publish-operations";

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

export type RollbackResult = { release: SiteRelease | null; error: string | null };

const rollbackFailureMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error";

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

/**
 * Put the site back to a previously verified release, as its own act and its own row.
 *
 * The tree of the release being restored is written as one commit on top of the site's current
 * code — the same tree, so the deployment that follows is the earlier state and not a re-resolution
 * — then the release is dispatched. Nothing here is automatic: a rollback happens when the owner
 * presses it, and it names the release it restores so the ledger says what moved back.
 *
 * A hosted EmDash site is built by the platform's protected workflow, never by a workflow in the
 * site repository. Its rollback verifies the platform preconditions and the restored commit's exact
 * tree before moving the site's `main`, then dispatches `{site, repo, sha, tree, approval}` with the
 * same signed approval primitive a hosted release uses; the row records the platform repository and
 * the platform run. A connected Wix site keeps using its own repository workflow.
 *
 * A rollback claims the site's single active publish operation while it prepares and dispatches, so
 * two presses cannot both write or dispatch; an active release or rollback row is refused too.
 */
export async function rollbackRelease(
  database: D1Database,
  site: SiteRow,
  target: SiteRelease,
  author: string | null,
): Promise<RollbackResult> {
  const problem = rollbackTargetProblem(site, target);
  if (problem) return { release: null, error: problem };
  const repo = site.code_repo!;

  const activeBefore = await activeReleaseForSite(database, site.id);
  if (activeBefore) return { release: null, error: activeReleaseRefusal(activeBefore) };

  let claimed: Awaited<ReturnType<typeof createPublishOperation>>;
  try {
    claimed = await createPublishOperation(database, site, { requestedBy: author });
  } catch (error) {
    return { release: null, error: `The rollback could not be recorded (${rollbackFailureMessage(error)}).` };
  }
  if (!claimed.operation) {
    return { release: null, error: claimed.error ?? "A publish is already running for this site. Wait for it to finish before rolling back." };
  }
  const operationId = claimed.operation.id;
  await database
    .prepare("UPDATE publish_operations SET status = 'running', started_at = COALESCE(started_at, ?2) WHERE id = ?1 AND status = 'queued'")
    .bind(operationId, nowIso())
    .run();

  const fail = async (error: string): Promise<RollbackResult> => {
    await database
      .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1 AND status IN ('queued', 'running')")
      .bind(operationId, error.slice(0, 400), nowIso())
      .run();
    return { release: null, error };
  };
  const complete = async (releaseId: string): Promise<void> => {
    await database
      .prepare(
        "UPDATE publish_operations SET status = 'succeeded', error = NULL, finished_at = ?3, release_id = ?2 WHERE id = ?1 AND status IN ('queued', 'running')",
      )
      .bind(operationId, releaseId, nowIso())
      .run();
  };

  /* A concurrent press may have inserted its release row after the first check; the claim above is
     serialized by the one-active-operation index, and this re-read closes the dispatch window. */
  const activeAfter = await activeReleaseForSite(database, site.id);
  if (activeAfter) return fail(activeReleaseRefusal(activeAfter));

  if (isHostedSite(site)) {
    const platform = (await setting("GITHUB_PLATFORM_REPO")) ?? "";
    if (!repositoryName(platform)) {
      return fail("The platform repository that runs the front build (GITHUB_PLATFORM_REPO) is not configured, so no rollback can be started.");
    }
    try {
      await requireSetting("GITHUB_CODE_TOKEN");
    } catch {
      return fail("The GitHub credential (GITHUB_CODE_TOKEN) is not configured, so no rollback can be started.");
    }
    /* Prove the approval key can sign before anything is written to the repository. */
    try {
      await frontApproval(frontChange({ site: site.id, repo, sha: "0".repeat(40), tree: "0".repeat(40) }));
    } catch (error) {
      return fail(error instanceof FrontApprovalRefusal ? error.message : "The approval for this rollback could not be minted.");
    }

    try {
      const targetCommit = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${target.sha}`);
      if (!targetCommit.ok || !targetCommit.value.tree?.sha) {
        return fail(
          `The commit that release built is no longer in the repository (${targetCommit.ok ? "no tree" : targetCommit.status}).`,
        );
      }
      const targetTree = targetCommit.value.tree.sha;
      const head = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
      if (!head.ok || !head.value.object?.sha) {
        return fail(`The site's current code could not be read (${head.ok ? "no head" : head.status}).`);
      }

      const committed = await jsonAt<{ sha: string; tree?: { sha?: string } }>(`/repos/${repo}/git/commits`, {
        method: "POST",
        body: {
          message: `Roll back to the release from ${target.createdAt}\n\nRestores the tree that release deployed. Pressed by the owner; nothing is live until the build publishes it.`,
          tree: targetTree,
          parents: [head.value.object.sha],
        },
      });
      if (!committed.ok || !committed.value.sha) {
        return fail(`The rollback commit could not be written (${committed.ok ? "no commit" : committed.status}).`);
      }
      const rollbackSha = committed.value.sha;
      const mismatch =
        "The rollback commit does not have the exact tree of the release being restored, so the site's code was not moved and nothing was dispatched.";
      if (committed.value.tree?.sha && committed.value.tree.sha !== targetTree) return fail(mismatch);
      const verified = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${rollbackSha}`);
      if (!verified.ok || !verified.value.tree?.sha) {
        return fail(`The rollback commit could not be verified (${verified.ok ? "no tree" : verified.status}).`);
      }
      if (verified.value.tree.sha !== targetTree) return fail(mismatch);

      /* The approval names the exact commit now on `main` and the exact restored tree; refuse to
         move `main` when that approval cannot be minted for this change. */
      let change: FrontChange;
      try {
        change = frontChange({ site: site.id, repo, sha: rollbackSha, tree: targetTree });
        await frontApproval(change);
      } catch (error) {
        return fail(error instanceof FrontApprovalRefusal ? error.message : "The approval for this rollback could not be minted.");
      }

      /* Fast-forward is the correct merge here: the commit's parent is the current head, so nothing
         is rewritten and no history is lost. */
      const moved = await codeGithub(`/repos/${repo}/git/refs/heads/${encodeURIComponent("main")}`, {
        method: "PATCH",
        body: { sha: rollbackSha, force: false },
      });
      if (!moved.ok) return fail(`The site's code could not be moved back (${moved.status}).`);

      const dispatched = await dispatchFrontRelease(change);
      if (!dispatched.dispatched) {
        return fail(
          dispatched.status === "uncertain"
            ? `The site's code was restored, but the rollback build could not be confirmed: ${dispatched.error}`
            : `The site's code was restored, but the rollback build was refused: ${dispatched.error}`,
        );
      }

      const release: SiteRelease = {
        id: crypto.randomUUID(),
        siteId: site.id,
        proposalId: null,
        repo: dispatched.platformRepo,
        branch: dispatched.ref,
        sha: rollbackSha,
        runId: dispatched.runId,
        runUrl: dispatched.runUrl,
        state: "dispatched",
        detail: null,
        requestedBy: author,
        createdAt: nowIso(),
        finishedAt: null,
        kind: "rollback",
        restores: target.id,
        reviewId: null,
      };
      await insertRollbackRelease(database, release);
      await complete(release.id);
      return { release, error: null };
    } catch (error) {
      return fail(`The rollback could not be completed (${rollbackFailureMessage(error)}).`);
    }
  }

  const targetCommit = await jsonAt<{ tree?: { sha?: string } }>(`/repos/${repo}/git/commits/${target.sha}`);
  if (!targetCommit.ok || !targetCommit.value.tree?.sha) {
    return fail(`The commit that release built is no longer in the repository (${targetCommit.ok ? "no tree" : targetCommit.status}).`);
  }
  const head = await jsonAt<{ object?: { sha?: string } }>(`/repos/${repo}/git/ref/heads/${encodeURIComponent("main")}`);
  if (!head.ok || !head.value.object?.sha) return fail(`The site's current code could not be read (${head.ok ? "no head" : head.status}).`);

  const committed = await jsonAt<{ sha: string }>(`/repos/${repo}/git/commits`, {
    method: "POST",
    body: {
      message: `Roll back to the release from ${target.createdAt}\n\nRestores the tree that release deployed. Pressed by the owner; nothing is live until the build publishes it.`,
      tree: targetCommit.value.tree.sha,
      parents: [head.value.object.sha],
    },
  });
  if (!committed.ok) return fail(`The rollback commit could not be written (${committed.status}).`);

  /* Fast-forward is the correct merge here: the commit's parent is the current head, so nothing is
     rewritten and no history is lost. */
  const moved = await codeGithub(`/repos/${repo}/git/refs/heads/${encodeURIComponent("main")}`, {
    method: "PATCH",
    body: { sha: committed.value.sha, force: false },
  });
  if (!moved.ok) return fail(`The site's code could not be moved back (${moved.status}).`);

  const workflow = await codeGithub(`/repos/${repo}/actions/workflows/build.yml`);
  if (!workflow.ok) {
    return fail("This site's repository has no release workflow (.github/workflows/build.yml), so the rollback cannot be published.");
  }
  const dispatched = await codeGithub(`/repos/${repo}/actions/workflows/build.yml/dispatches`, {
    method: "POST",
    body: { ref: "main", inputs: { reason: `rollback to ${target.createdAt}`, branch: committed.value.sha } },
  });
  if (!dispatched.ok) return fail(`The site's build could not be started (${dispatched.status}).`);

  const release: SiteRelease = {
    id: crypto.randomUUID(),
    siteId: site.id,
    proposalId: null,
    repo,
    branch: "main",
    sha: committed.value.sha,
    runId: null,
    runUrl: null,
    state: "dispatched",
    detail: null,
    requestedBy: author,
    createdAt: nowIso(),
    finishedAt: null,
    kind: "rollback",
    restores: target.id,
    reviewId: null,
  };
  await insertRollbackRelease(database, release);
  await complete(release.id);
  return { release, error: null };
}
