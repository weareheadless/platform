/**
 * The release: the owner's click, the site's own build, and the answer coming back.
 *
 * A change to a site's source is a pull request (lib/site-code.ts). It goes live by being built
 * and published from the repository that holds it — the platform runs no build at all
 * (AGENTS.md), so nothing here compiles a customer's site. This module does the three things the
 * platform is allowed to do: merge the change, ask the repository to run its release workflow,
 * and read what the run said.
 *
 * That last part is the point. Without it a proposal is "proposed" forever, and the assistant
 * either says the site has not changed or guesses that it has. With it the card says "live at
 * 14:02", the chat knows which change went out, and a failed build is a sentence instead of
 * silence.
 *
 * The credential is the platform's GitHub token for the repository mapping (`sites.code_repo`);
 * the site's own Wix key is what the workflow uses to publish. Nothing here holds a session.
 */
import type { D1Database } from "./d1";

import { releaseBranch, type CodeProposal } from "./code-proposals";
import { first, nowIso } from "./db";
import { requireSetting } from "./env";
import { settleClaimedReview } from "./site-reviews";
import type { SiteRow } from "./sites";

const API = "https://api.github.com";
/** The workflow a site's repository runs to publish itself. */
const WORKFLOW = "build.yml";

export type ReleaseState = "dispatched" | "running" | "succeeded" | "failed";

export type SiteRelease = {
  id: string;
  siteId: string;
  proposalId: string | null;
  repo: string;
  branch: string;
  sha: string | null;
  runId: string | null;
  runUrl: string | null;
  state: ReleaseState;
  detail: string | null;
  requestedBy: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** A release publishes a change; a rollback puts the site back to one that was already verified. */
  kind: "release" | "rollback";
  /** A rollback's own row names the release it restored. */
  restores: string | null;
  /** The exact stored review claimed for this release; null for rollbacks or no stored review. */
  reviewId: string | null;
};

type Row = {
  id: string;
  site_id: string;
  proposal_id: string | null;
  repo: string;
  branch: string;
  sha: string | null;
  run_id: string | null;
  run_url: string | null;
  state: ReleaseState;
  detail: string | null;
  requested_by: string | null;
  created_at: string;
  finished_at: string | null;
  kind: "release" | "rollback" | null;
  restores: string | null;
  review_id: string | null;
};

function show(row: Row): SiteRelease {
  return {
    id: row.id,
    siteId: row.site_id,
    proposalId: row.proposal_id,
    repo: row.repo,
    branch: row.branch,
    sha: row.sha,
    runId: row.run_id,
    runUrl: row.run_url,
    state: row.state,
    detail: row.detail,
    requestedBy: row.requested_by,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    kind: row.kind === "rollback" ? "rollback" : "release",
    restores: row.restores,
    reviewId: row.review_id ?? null,
  };
}

export async function codeGithub(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const token = await requireSetting("GITHUB_CODE_TOKEN");
  return fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "WeAreHeadless/1.0",
      "x-github-api-version": "2022-11-28",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
}

/** The pull request number in a proposal's link, or null when the credential could not open one. */
function pullNumber(url: string): number | null {
  const match = /\/pulls?\/(\d+)\b/.exec(url);
  return match ? Number(match[1]) : null;
}

type Run = { id: number; status: string; conclusion: string | null; html_url: string; head_sha?: string };

/** What GitHub says about a run, in the four states the card draws. */
function stateOf(run: Run): ReleaseState {
  if (run.status === "completed") return run.conclusion === "success" ? "succeeded" : "failed";
  return run.status === "queued" || run.status === "requested" ? "dispatched" : "running";
}

/** The build that failed, in words the owner can act on: which step, not a status code. */
async function failureText(repo: string, run: Run): Promise<string | null> {
  if (run.conclusion === "success" || run.status !== "completed") return null;
  try {
    const listed = await codeGithub(`/repos/${repo}/actions/runs/${run.id}/jobs`);
    if (!listed.ok) return "The build failed.";
    const jobs = ((await listed.json()) as { jobs?: { steps?: { name: string; conclusion: string | null }[] }[] }).jobs ?? [];
    for (const job of jobs) {
      for (const step of job.steps ?? []) {
        if (step.conclusion === "failure") return `The build failed at "${step.name}".`;
      }
    }
  } catch {
    // The run's own answer is enough.
  }
  return "The build failed.";
}

async function remember(database: D1Database, release: SiteRelease): Promise<SiteRelease> {
  await database
    .prepare("UPDATE site_releases SET sha = ?2, run_id = ?3, run_url = ?4, state = ?5, detail = ?6, finished_at = ?7 WHERE id = ?1")
    .bind(
      release.id,
      release.sha,
      release.runId,
      release.runUrl,
      release.state,
      release.detail,
      release.state === "succeeded" || release.state === "failed" ? (release.finishedAt ?? nowIso()) : null,
    )
    .run();
  /* A release that has reached a terminal state settles exactly the review it claimed, and only
     while that review is still publishing (a newer review is never touched). */
  if (release.reviewId && (release.state === "succeeded" || release.state === "failed")) {
    await settleClaimedReview(
      database,
      release.reviewId,
      release.state === "succeeded" ? "published" : "failed",
      release.state === "failed" ? (release.detail ?? "The build failed.") : null,
    );
  }
  return release;
}

/** The newest release of this site, for the card and for the chat's own knowledge. */
export async function latestRelease(database: D1Database, siteId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM site_releases WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(siteId));
  return row ? show(row) : null;
}

/**
 * The release a rollback would restore: the newest one that went live before the one being undone.
 *
 * Only a release that was verified live counts — rolling back onto a build that failed would move
 * the site to source nothing ever deployed. It is the release's own row that is named, so the
 * ledger says which one came back.
 */
export async function previousRelease(database: D1Database, siteId: string, current: SiteRelease | null): Promise<SiteRelease | null> {
  const row = current
    ? await first<Row>(
        database
          .prepare("SELECT * FROM site_releases WHERE site_id = ?1 AND state = 'succeeded' AND created_at < ?2 ORDER BY created_at DESC LIMIT 1")
          .bind(siteId, current.createdAt),
      )
    : await first<Row>(
        database.prepare("SELECT * FROM site_releases WHERE site_id = ?1 AND state = 'succeeded' ORDER BY created_at DESC LIMIT 1").bind(siteId),
      );
  return row ? show(row) : null;
}

export async function readRelease(database: D1Database, id: string): Promise<SiteRelease | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM site_releases WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

export async function releaseOfProposal(database: D1Database, proposalId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(
    database.prepare("SELECT * FROM site_releases WHERE proposal_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(proposalId),
  );
  return row ? show(row) : null;
}

/**
 * Read the run again and store what it says.
 *
 * Called when a page draws a release that is not yet done, so the card is the run's own answer
 * rather than the state it had when the button was pressed. A GitHub that cannot be reached
 * leaves the row as it was: a released change never becomes "unknown" because a read failed.
 */
export async function refreshRelease(database: D1Database, release: SiteRelease): Promise<SiteRelease> {
  if (release.state === "succeeded" || release.state === "failed") return release;
  try {
    let run: Run | null = null;
    if (release.runId) {
      const answered = await codeGithub(`/repos/${release.repo}/actions/runs/${release.runId}`);
      if (answered.ok) run = (await answered.json()) as Run;
    } else if (release.sha) {
      /* The dispatch answers before the run exists. The run is found by the commit it builds,
         which is also the proof that this release built the change the owner pressed. */
      const listed = await codeGithub(`/repos/${release.repo}/actions/runs?head_sha=${encodeURIComponent(release.sha)}&per_page=5`);
      if (listed.ok) {
        const runs = ((await listed.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
        run = runs.find((candidate) => candidate.status !== "completed" || candidate.head_sha === release.sha) ?? runs[0] ?? null;
      }
    }
    if (!run) return release;
    /* The run found must build the commit that was approved. A run on a branch that moved, or on
       the newer head of main, is somebody else's build: accepting its success would call the
       site live on a commit nobody pressed for. */
    const built = run.head_sha ?? "";
    if (release.sha && built && !built.startsWith(release.sha.slice(0, 7)) && !built.startsWith(release.sha)) {
      return remember(database, {
        ...release,
        runId: String(run.id),
        runUrl: run.html_url,
        state: "failed",
        detail: "The site's code moved while this was being released, so that build does not contain this change.",
        finishedAt: nowIso(),
      });
    }
    const state = stateOf(run);
    return remember(database, {
      ...release,
      runId: String(run.id),
      runUrl: run.html_url,
      state,
      detail: state === "failed" ? await failureText(release.repo, run) : release.detail,
      finishedAt: state === "succeeded" || state === "failed" ? release.finishedAt ?? nowIso() : null,
    });
  } catch (error) {
    console.error("[release] could not read the run", release.repo, error);
    return release;
  }
}

export type ReleaseResult = { release: SiteRelease | null; error: string | null };

/**
 * Put this change live: merge it, then ask the site's repository to build and publish it.
 *
 * Every refusal is one sentence the card can show. Nothing is written to the site by this
 * function — the build is the site's own release, and the run's outcome is what says it worked.
 */
export async function startRelease(
  database: D1Database,
  site: SiteRow,
  proposal: CodeProposal,
  author: string | null,
  reviewId: string | null = null,
): Promise<ReleaseResult> {
  const repo = site.code_repo;
  if (!repo) return { release: null, error: "This site has no repository mapped, so there is nothing to build." };
  if (proposal.status === "released") return { release: await releaseOfProposal(database, proposal.id), error: null };
  /* A workspace turn edits the checkout and stops there: the change has no branch, so a release
     would build the code the site already has and report it as the owner's change. A staged
     revision is that branch — and only while the row still names the revision it staged. */
  const branch = releaseBranch(proposal);
  if (!branch) {
    return { release: null, error: "This change is in your site's working copy and has not been staged, so there is nothing to build yet." };
  }

  const workflow = await codeGithub(`/repos/${repo}/actions/workflows/${WORKFLOW}`);
  if (!workflow.ok) {
    return {
      release: null,
      error: `This site's repository has no release workflow (.github/workflows/${WORKFLOW}), so a click cannot publish it.`,
    };
  }

  let sha: string | null = null;
  /* A merge produces a commit; a branch that could not be opened as a pull request is a ref name.
     Only the first can have its tree compared with what was reviewed. */
  let merged = false;
  if (proposal.pull_request) {
    const number = pullNumber(proposal.url);
    if (!number) return { release: null, error: "The proposal's pull request link could not be read." };
    const response = await codeGithub(`/repos/${repo}/pulls/${number}/merge`, {
      method: "PUT",
      body: { merge_method: "squash" },
    });
    if (response.ok) {
      sha = ((await response.json()) as { sha?: string }).sha ?? null;
      merged = true;
    } else {
      /* Already merged by a person between the proposal and the click: the release is still the
         right next step, and the pull request says which commit to build. */
      const read = await codeGithub(`/repos/${repo}/pulls/${number}`);
      if (!read.ok) return { release: null, error: `The change could not be merged (${response.status}).` };
      const pull = (await read.json()) as { merged?: boolean; merge_commit_sha?: string | null; head?: { sha?: string } };
      if (!pull.merged) {
        return { release: null, error: "The change no longer applies cleanly to the site's current code, so it was not released." };
      }
      sha = pull.merge_commit_sha ?? pull.head?.sha ?? null;
      merged = Boolean(sha);
    }
  } else {
    /* A credential that cannot open pull requests still made the branch; that branch is what the
       owner was shown, so it is what the run builds. The row names the staged commit, not the ref:
       a dispatched run reports the commit its ref pointed at, and `refreshRelease` finds the run by
       that head. A branch name there would be a release that could never be confirmed. */
    sha = proposal.staged?.sha ?? null;
  }

  /* A squash merge is a different commit with the same tree; a merge that had to resolve something
     is a different tree. The tree is what a build deploys, so it is what is compared: the release
     builds the source the owner looked at, or it does not happen. */
  const reviewed = proposal.staged?.revision === proposal.revision?.identity ? proposal.staged : null;
  if (reviewed && merged && sha) {
    const merged = await codeGithub(`/repos/${repo}/git/commits/${sha}`);
    if (!merged.ok) return { release: null, error: `The merged commit could not be read (${merged.status}).` };
    const tree = ((await merged.json()) as { tree?: { sha?: string } }).tree?.sha ?? "";
    if (tree !== reviewed.tree) {
      return {
        release: null,
        error: "The site's code has moved since this revision was staged, so the merged source is not the one you were shown. Nothing was released.",
      };
    }
  }

  const dispatched = await codeGithub(`/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    /* A merged change is built from `main`, where the merge landed. A branch that could not be
       opened as a pull request is built from itself: the run's head is then the commit that was
       reviewed, which is also what lets the release be read back and confirmed. */
    body: { ref: merged ? "main" : branch, inputs: { reason: proposal.message.slice(0, 200), branch: merged ? sha ?? branch : branch } },
  });
  if (!dispatched.ok) {
    return { release: null, error: `The site's build could not be started (${dispatched.status}).` };
  }

  const release: SiteRelease = {
    id: crypto.randomUUID(),
    siteId: site.id,
    proposalId: proposal.id,
    repo,
    branch,
    sha,
    runId: null,
    runUrl: null,
    state: "dispatched",
    detail: null,
    requestedBy: author,
    createdAt: nowIso(),
    finishedAt: null,
    kind: "release",
    restores: null,
    reviewId: reviewId ?? null,
  };
  await database
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, review_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .bind(release.id, release.siteId, release.proposalId, repo, release.branch, release.sha, release.state, author, release.createdAt, release.reviewId)
    .run();
  await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(proposal.id).run();
  return { release, error: null };
}

/** One line for the chat and the card: what went out, and when. */
export function releaseLine(release: SiteRelease): string {
  const at = new Date(release.finishedAt ?? release.createdAt);
  const time = at.toISOString().slice(11, 16);
  if (release.state === "succeeded") return `live at ${time} (UTC)`;
  if (release.state === "failed") return release.detail ?? "the build failed";
  return release.state === "running" ? "building now" : "the build has been asked to start";
}
