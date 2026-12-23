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
import { parseReleaseProgress, type ReleaseProgress } from "./publish-progress";
import { requestContainerPublish } from "./container-publish";
import {
  grantForRelease,
  isContainerPublishSite,
  isWixWorkspaceSite,
  readWixAppId,
  readWorkerSiteConfig,
  siteHosting,
  workerConfigProblem,
} from "./publish-grants";
import { readTenantCredentialSealed } from "./tenant-credentials";
import { readSiteAgent } from "./site-agent-api";
import { WIX_CLI_KIND, WIX_CLI_PROVIDER } from "./wix-cli-api-key";
import { requireSetting } from "./env";
import { settleClaimedReview } from "./site-reviews";
import type { SiteRow } from "./sites";

/** A platform (or own-Worker) site publishes only through its tenant workspace container; a Wix
 *  site without a workspace keeps the repository's own workflow as the documented fallback. */
const PLATFORM_NO_WORKSPACE =
  "This site publishes through its tenant workspace container, but no workspace is connected, so nothing can be released.";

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
  /** How the release was built: in the tenant container under a grant, or by the repository's
   *  own workflow (the Wix fallback). Rollback targets must come from the site's own path. */
  source: "container" | "legacy";
  /** The URL the container reported publishing to, when a container publish named one. */
  publishedUrl?: string | null;
  /** A dry-run container preview's id and URL, when the publish was a dry run. */
  previewId?: string | null;
  previewUrl?: string | null;
  /** The last real step the container (or the route performing its swap) reported. */
  progress?: ReleaseProgress | null;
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
  source?: "container" | "legacy" | null;
  published_url?: string | null;
  preview_id?: string | null;
  preview_url?: string | null;
  progress_step?: string | null;
  progress_status?: string | null;
  progress_detail?: string | null;
  progress_at?: string | null;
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
    source: row.source === "container" ? "container" : "legacy",
    publishedUrl: row.published_url ?? null,
    previewId: row.preview_id ?? null,
    previewUrl: row.preview_url ?? null,
    progress: parseReleaseProgress(
      row.progress_step,
      row.progress_status,
      row.progress_detail,
      row.progress_at,
    ),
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

export type Run = {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  head_sha?: string;
  /** Present in GitHub's run listing; used to prove a run belongs to this release. */
  path?: string;
  event?: string;
};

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

type OperationRow = {
  id: string;
  steps_json: string;
  change_id: string | null;
  proposal_id: string | null;
  error: string | null;
  status: string;
  review_id: string | null;
};

type OperationStep = { name?: string; status?: string };

function parseOperationSteps(value: string): OperationStep[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as OperationStep[]) : [];
  } catch {
    return [];
  }
}

/**
 * The publish operation linked to this exact release, by `release_id` only. Never fall back to a
 * review lookup: a newer operation for the same review is not the operation that started this
 * release, and settling it would corrupt its state.
 */
async function operationForRelease(database: D1Database, releaseId: string): Promise<OperationRow | null> {
  return first<OperationRow>(
    database
      .prepare(
        "SELECT id, steps_json, change_id, proposal_id, error, status, review_id FROM publish_operations WHERE release_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .bind(releaseId),
  );
}

/**
 * Settle the publish operation linked by exact release_id when a code-only release becomes
 * terminal. A legacy operation that still carries a held content half is refused fail-closed:
 * code and content are never settled together.
 */
async function settleOperationForRelease(
  database: D1Database,
  release: SiteRelease,
  row: OperationRow | null,
): Promise<string | null> {
  if (!row) return release.state === "failed" ? (release.detail ?? "The build failed.") : null;
  const steps = parseOperationSteps(row.steps_json);
  const hasContent = Boolean(row.change_id) || steps.some((step) => typeof step.name === "string" && step.name.startsWith("content:"));
  if (hasContent) {
    const refusal = "This publish combined code and content, which is no longer supported. Nothing further was settled.";
    await database
      .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = COALESCE(finished_at, ?3) WHERE id = ?1")
      .bind(row.id, refusal, nowIso())
      .run();
    return refusal;
  }
  if (release.state === "succeeded") {
    await database
      .prepare("UPDATE publish_operations SET status = 'succeeded', error = NULL, finished_at = COALESCE(finished_at, ?2) WHERE id = ?1")
      .bind(row.id, nowIso())
      .run();
    return null;
  }
  const detail = release.detail ?? "The build failed.";
  await database
    .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = COALESCE(finished_at, ?3) WHERE id = ?1")
    .bind(row.id, detail, nowIso())
    .run();
  return detail;
}

async function remember(database: D1Database, release: SiteRelease): Promise<SiteRelease> {
  await database
    .prepare(
      "UPDATE site_releases SET sha = ?2, run_id = ?3, run_url = ?4, state = ?5, detail = ?6, finished_at = ?7, published_url = ?8, preview_id = ?9, preview_url = ?10 WHERE id = ?1",
    )
    .bind(
      release.id,
      release.sha,
      release.runId,
      release.runUrl,
      release.state,
      release.detail,
      release.state === "succeeded" || release.state === "failed" ? (release.finishedAt ?? nowIso()) : null,
      release.publishedUrl ?? null,
      release.previewId ?? null,
      release.previewUrl ?? null,
    )
    .run();
  /* A release that has reached a terminal state settles its linked operation (by exact
     release_id only) and exactly the review it claimed, and only while that review is still
     publishing (a newer review is never touched). A legacy review or operation that combines
     code and content is refused fail-closed rather than settled as published. */
  if (release.state === "succeeded" || release.state === "failed") {
    const operation = await operationForRelease(database, release.id);
    const review = release.reviewId
      ? await first<{ change_id: string | null; proposal_id: string | null }>(
          database.prepare("SELECT change_id, proposal_id FROM site_reviews WHERE id = ?1").bind(release.reviewId),
        )
      : null;
    const legacyMixed = Boolean(review?.change_id && review?.proposal_id);
    if (legacyMixed) {
      const refusal = "This review combined code and content, which is no longer supported. Nothing further was settled.";
      if (operation) {
        await database
          .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = COALESCE(finished_at, ?3) WHERE id = ?1")
          .bind(operation.id, refusal, nowIso())
          .run();
      }
      if (release.reviewId) await settleClaimedReview(database, release.reviewId, "failed", refusal);
      return release;
    }
    const operationError = await settleOperationForRelease(database, release, operation);
    if (release.reviewId) {
      const failed = release.state === "failed" || Boolean(operationError);
      await settleClaimedReview(
        database,
        release.reviewId,
        failed ? "failed" : "published",
        failed ? (operationError ?? release.detail ?? "The build failed.") : null,
      );
    }
  }
  return release;
}

/** Persist a release's outcome and settle its linked operation/review, for the container path. */
export async function saveReleaseResult(database: D1Database, release: SiteRelease): Promise<SiteRelease> {
  return remember(database, release);
}

/** The newest release of this site, for the card and for the chat's own knowledge. */
export async function latestRelease(database: D1Database, siteId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM site_releases WHERE site_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(siteId));
  return row ? show(row) : null;
}

/**
 * Whether a release is a valid rollback target for this site.
 *
 * A rollback restores source that a verified build already deployed, and the provider path has to
 * match the release that was built: a hosted release was built by the platform workflow from the
 * site repository's commit, while a connected release was built by the site repository's own
 * workflow. A row belonging to another site, never verified live, without a commit, or from the
 * other provider path is refused before any repository write.
 */
export function rollbackTargetProblem(
  site: Pick<SiteRow, "id" | "provider" | "code_repo"> & { hosting?: string | null },
  target: Pick<SiteRelease, "siteId" | "repo" | "sha" | "state" | "source"> | null,
): string | null {
  if (!site.code_repo) return "This site has no repository mapped, so there is nothing to roll back.";
  if (!target) return "There is no verified earlier release to put back.";
  if (target.siteId !== site.id) return "That release belongs to another site, so nothing was rolled back.";
  if (target.state !== "succeeded") return "Only a release that was verified live can be restored.";
  if (!target.sha) return "That release did not record a commit, so it cannot be restored.";
  if (target.repo !== site.code_repo) {
    return "That release belongs to a different repository, so it cannot be restored here.";
  }
  /* A platform site publishes only through its tenant container, so only a container release can
     be put back. A Wix site may still have legacy workflow releases alongside container ones. */
  if (siteHosting(site) !== "wix" && target.source !== "container") {
    return "That release was not built in the site's container, so it cannot be restored here.";
  }
  return null;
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

/** The release a stored review was claimed for, if any: a retry never creates a second one. */
export async function releaseForReview(database: D1Database, reviewId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(
    database.prepare("SELECT * FROM site_releases WHERE review_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(reviewId),
  );
  return row ? show(row) : null;
}

/** A failed release does not count as existing: a retry of the failed handoff creates a new row. */
async function existingReleaseOfProposal(database: D1Database, proposalId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM site_releases WHERE proposal_id = ?1 AND state != 'failed' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(proposalId),
  );
  return row ? show(row) : null;
}

async function existingReleaseForReview(database: D1Database, reviewId: string): Promise<SiteRelease | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM site_releases WHERE review_id = ?1 AND state != 'failed' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(reviewId),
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
    /* A container publish reports its own result to the internal route; it has no GitHub Actions
       run to read. If the grant already reached a terminal state while the release row did not
       (for example a crash between the two writes), reconcile from the grant so the same result
       completes the release. An issued/consumed grant means the result is still unknown: stay
       running and keep the site busy. */
    if (release.source === "container") {
      const grant = await grantForRelease(database, release.id);
      if (!grant || (grant.status !== "succeeded" && grant.status !== "failed")) return release;
      const ok = grant.status === "succeeded";
      const detail = grant.resultDetail ?? (ok ? null : "The container publish failed.");
      return remember(database, {
        ...release,
        state: ok ? "succeeded" : "failed",
        detail,
        finishedAt: grant.finishedAt ?? release.finishedAt ?? nowIso(),
        publishedUrl: ok ? (grant.resultUrl ?? release.publishedUrl ?? null) : release.publishedUrl ?? null,
        previewId: ok ? (grant.previewId ?? release.previewId ?? null) : release.previewId ?? null,
        previewUrl: ok ? (grant.previewUrl ?? release.previewUrl ?? null) : release.previewUrl ?? null,
      });
    }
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

export type ReleaseStepResult = {
  status: "succeeded" | "failed" | "uncertain";
  detail?: string | null;
  outcome?: Record<string, unknown> | null;
  retryable?: boolean;
};

/**
 * Durable step sink for a release run by a publish operation. Without one, `startRelease` keeps
 * its original synchronous behaviour and call order for existing callers and tests.
 */
export type ReleaseJournal = {
  read(name: string): Promise<{
    status: string;
    outcome?: Record<string, unknown> | null;
    detail?: string | null;
    retryable?: boolean;
    updatedAt?: string | null;
  } | null>;
  begin(name: string, outcome?: Record<string, unknown> | null): Promise<void>;
  finish(name: string, result: ReleaseStepResult): Promise<void>;
};

const failureMessage = (error: unknown): string => (error instanceof Error ? error.message : typeof error === "string" ? error : "unknown error");

/**
 * Whether a prior dispatch step may have created a run: still in flight (`running`/`uncertain`),
 * or a failed HTTP call whose 5xx answer leaves the outcome unknown. A 4xx refusal definitely did
 * not create a run and can be sent again.
 */
export function dispatchMayHaveRun(step: {
  status: string;
  outcome?: Record<string, unknown> | null;
  detail?: string | null;
  retryable?: boolean;
}): boolean {
  if (step.status === "running" || step.status === "uncertain") return true;
  if (step.status !== "failed") return false;
  const httpStatus = step.outcome?.httpStatus;
  if (typeof httpStatus === "number") return httpStatus >= 500;
  if (typeof step.retryable === "boolean") return step.retryable;
  if (typeof step.detail === "string" && /\(\s*5\d\d\s*\)/.test(step.detail)) return true;
  /* An old failed dispatch with no recorded HTTP outcome cannot be proven not to have created a
     run: fail closed rather than risk a second build. */
  return step.outcome === undefined || step.outcome === null;
}

/**
 * A run can only reconcile an uncertain dispatch when it provably is the release's own run:
 * the exact commit, this workflow when GitHub supplies the path, and a workflow_dispatch when
 * GitHub supplies the event.
 */
export function provesSameRun(run: Run, sha: string): boolean {
  if (!sha || typeof run.head_sha !== "string" || run.head_sha !== sha) return false;
  if (typeof run.path === "string" && run.path.length > 0) {
    const path = run.path.replace(/^\/+/, "");
    if (path !== `.github/workflows/${WORKFLOW}` && !path.endsWith(`/${WORKFLOW}`)) return false;
  }
  if (typeof run.event === "string" && run.event.length > 0 && run.event !== "workflow_dispatch") return false;
  return true;
}

/**
 * Check the repository-side prerequisites without merging or dispatching anything.
 *
 * A code approval checks the repository-side prerequisites before any external write starts, so
 * a missing workflow or an unstaged revision is reported before anything is merged or dispatched.
 * The workflow GET and its result are journaled as the `code:workflow` step, which `startRelease`
 * then reuses.
 */
export async function preflightRelease(
  database: D1Database,
  site: SiteRow,
  proposal: CodeProposal,
  reviewId: string | null = null,
  journal?: ReleaseJournal,
  options: { dryRun?: boolean } = {},
): Promise<ReleaseResult> {
  const repo = site.code_repo;
  if (!repo) return { release: null, error: "This site has no repository mapped, so there is nothing to build." };
  if (proposal.status === "released") {
    const existing = await existingReleaseOfProposal(database, proposal.id);
    if (existing) return { release: existing, error: null };
    if (!(await releaseOfProposal(database, proposal.id))) return { release: null, error: null };
  }
  const branch = releaseBranch(proposal);
  if (!branch) {
    return { release: null, error: "This change is in your site's working copy and has not been staged, so there is nothing to build yet." };
  }
  if (reviewId) {
    const existing = await existingReleaseForReview(database, reviewId);
    if (existing) return { release: existing, error: null };
  }
  if (await isContainerPublishSite(database, site)) {
    const agent = await readSiteAgent(database, site.id).catch(() => null);
    if (!agent) return { release: null, error: "This site has no workspace connected, so it cannot publish in its container." };
    if (await isWixWorkspaceSite(database, site)) {
      const credential = await readTenantCredentialSealed(database, site.customer_id, WIX_CLI_PROVIDER, WIX_CLI_KIND);
      if (!credential || credential.row.status !== "active") {
        return { release: null, error: "The Wix CLI API key is not connected for this tenant, so nothing can be published." };
      }
      const appId = await readWixAppId(database, site.id);
      if (!appId) {
        return { release: null, error: "The site's Wix app id is not configured, so the gateway cannot confine the publish. Add appId to the Wix connection config." };
      }
    }
    if (siteHosting(site) === "worker") {
      const problem = workerConfigProblem(await readWorkerSiteConfig(database, site.id));
      if (problem) return { release: null, error: problem };
    }
    return { release: null, error: null };
  }
  if (siteHosting(site) !== "wix") return { release: null, error: PLATFORM_NO_WORKSPACE };
  const priorWorkflow = journal ? await journal.read("code:workflow") : null;
  if (priorWorkflow?.status === "succeeded") return { release: null, error: null };
  await journal?.begin("code:workflow");
  try {
    const workflow = await codeGithub(`/repos/${repo}/actions/workflows/${WORKFLOW}`);
    if (!workflow.ok) {
      const error = `This site's repository has no release workflow (.github/workflows/${WORKFLOW}), so a click cannot publish it.`;
      await journal?.finish("code:workflow", { status: "failed", detail: error, retryable: true });
      return { release: null, error };
    }
    await journal?.finish("code:workflow", { status: "succeeded" });
    return { release: null, error: null };
  } catch (error) {
    const detail = failureMessage(error);
    await journal?.finish("code:workflow", { status: "uncertain", detail });
    return { release: null, error: `The site's repository could not be read (${detail}).` };
  }
}

/**
 * Prove that the commit a press will build is still the source that was staged.
 *
 * A squash merge is a different commit with the same tree; a branch that moved after staging is a
 * different commit, and a merge that had to resolve something is a different tree. The tree is
 * what a build actually deploys, so it is what is compared, together with the ref the build will
 * read: the opened pull request's head must still be the staged commit, and the branch-only
 * fallback's branch must still point at it. This runs before anything is merged, dispatched or
 * handed to a container, so a refused press changes nothing. A row with no stage of its current
 * revision has no frozen tree to compare and is left to the branch it names (the older branch
 * flow; see `releaseBranch`).
 *
 * Returns the sentence to refuse with, or null when the source is the one that was reviewed.
 */
async function verifyStagedSource(
  repo: string,
  reviewed: NonNullable<CodeProposal["staged"]>,
  source: { pullNumber: number | null; branch: string },
  journal?: ReleaseJournal,
): Promise<string | null> {
  const priorTree = journal ? await journal.read("code:tree") : null;
  if (priorTree?.status === "succeeded") return null;
  await journal?.begin("code:tree");
  const moved =
    "The site's code has moved since this revision was staged, so the source is not the one you were shown. Nothing was released.";
  try {
    const built = await codeGithub(`/repos/${repo}/git/commits/${reviewed.sha}`);
    if (!built.ok) {
      const error = `The commit this press would build could not be read (${built.status}).`;
      await journal?.finish("code:tree", { status: "failed", detail: error, retryable: built.status >= 500 });
      return error;
    }
    const tree = ((await built.json()) as { tree?: { sha?: string } }).tree?.sha ?? "";
    if (tree !== reviewed.tree) {
      await journal?.finish("code:tree", { status: "failed", detail: moved, retryable: false });
      return moved;
    }
    if (source.pullNumber !== null) {
      const read = await codeGithub(`/repos/${repo}/pulls/${source.pullNumber}`);
      if (!read.ok) {
        const error = `The pull request this press would merge could not be read (${read.status}).`;
        await journal?.finish("code:tree", { status: "failed", detail: error, retryable: read.status >= 500 });
        return error;
      }
      const pull = (await read.json()) as { head?: { sha?: string } };
      if ((pull.head?.sha ?? "") !== reviewed.sha) {
        await journal?.finish("code:tree", { status: "failed", detail: moved, retryable: false });
        return moved;
      }
    } else {
      const read = await codeGithub(`/repos/${repo}/git/ref/heads/${encodeURIComponent(source.branch)}`);
      if (!read.ok) {
        const error = `The branch this press would build could not be read (${read.status}).`;
        await journal?.finish("code:tree", { status: "failed", detail: error, retryable: read.status >= 500 });
        return error;
      }
      const head = ((await read.json()) as { object?: { sha?: string } }).object?.sha ?? "";
      if (head !== reviewed.sha) {
        await journal?.finish("code:tree", { status: "failed", detail: moved, retryable: false });
        return moved;
      }
    }
    await journal?.finish("code:tree", { status: "succeeded", outcome: { tree } });
    return null;
  } catch (error) {
    const detail = failureMessage(error);
    await journal?.finish("code:tree", { status: "uncertain", detail });
    return `The commit this press would build could not be read (${detail}).`;
  }
}

/**
 * Put this change live: merge it, then ask the site's repository to build and publish it.
 *
 * Every refusal is one sentence the card can show. Nothing is written to the site by this
 * function — the build is the site's own release, and the run's outcome is what says it worked.
 * With a `journal`, each external result is stored before the next call so a retry never repeats
 * a merge or a dispatch that already happened.
 */
export async function startRelease(
  database: D1Database,
  site: SiteRow,
  proposal: CodeProposal,
  author: string | null,
  reviewId: string | null = null,
  journal?: ReleaseJournal,
  options: { dryRun?: boolean } = {},
): Promise<ReleaseResult> {
  const repo = site.code_repo;
  if (!repo) return { release: null, error: "This site has no repository mapped, so there is nothing to build." };
  if (proposal.status === "released") {
    const existing = await existingReleaseOfProposal(database, proposal.id);
    if (existing) return { release: existing, error: null };
    if (!(await releaseOfProposal(database, proposal.id))) return { release: null, error: null };
  }
  /* A workspace turn edits the checkout and stops there: the change has no branch, so a release
     would build the code the site already has and report it as the owner's change. A staged
     revision is that branch — and only while the row still names the revision it staged. */
  const branch = releaseBranch(proposal);
  if (!branch) {
    return { release: null, error: "This change is in your site's working copy and has not been staged, so there is nothing to build yet." };
  }
  if (journal) {
    const existing = (reviewId ? await existingReleaseForReview(database, reviewId) : null) ?? (await existingReleaseOfProposal(database, proposal.id));
    if (existing) {
      await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(proposal.id).run();
      await journal.finish("code:release", {
        status: "succeeded",
        outcome: { releaseId: existing.id, runId: existing.runId, runUrl: existing.runUrl, existing: true },
      });
      return { release: existing, error: null };
    }
  }

  const containerPublish = await isContainerPublishSite(database, site);
  if (!containerPublish && siteHosting(site) !== "wix") {
    await journal?.finish("code:dispatch", { status: "failed", detail: PLATFORM_NO_WORKSPACE, retryable: false });
    return { release: null, error: PLATFORM_NO_WORKSPACE };
  }
  if (containerPublish && siteHosting(site) === "worker") {
    const problem = workerConfigProblem(await readWorkerSiteConfig(database, site.id));
    if (problem) {
      await journal?.finish("code:dispatch", { status: "failed", detail: problem, retryable: false });
      return { release: null, error: problem };
    }
  }
  if (!containerPublish) {
    const priorWorkflow = journal ? await journal.read("code:workflow") : null;
    if (priorWorkflow?.status !== "succeeded") {
      await journal?.begin("code:workflow");
      try {
        const workflow = await codeGithub(`/repos/${repo}/actions/workflows/${WORKFLOW}`);
        if (!workflow.ok) {
          const error = `This site's repository has no release workflow (.github/workflows/${WORKFLOW}), so a click cannot publish it.`;
          await journal?.finish("code:workflow", { status: "failed", detail: error, retryable: true });
          return { release: null, error };
        }
        await journal?.finish("code:workflow", { status: "succeeded" });
      } catch (error) {
        const detail = failureMessage(error);
        await journal?.finish("code:workflow", { status: "uncertain", detail });
        return { release: null, error: `The site's repository could not be read (${detail}).` };
      }
    }
  }

  /* The stage that belongs to this row: `releaseBranch` already chose its branch, and the same
     comparison decides whether its commit and tree are the ones a press may build. A stage written
     for an older revision is not a stage of this change. */
  const reviewed = proposal.staged?.revision === proposal.revision?.identity ? proposal.staged : null;
  const pullRequestNumber = proposal.pull_request ? pullNumber(proposal.url) : null;
  if (proposal.pull_request && !pullRequestNumber) {
    return { release: null, error: "The proposal's pull request link could not be read." };
  }
  /* Prove the staged source and its ref before any merge or dispatch: a refused press must not
     change the repository or leave a release row behind. */
  if (reviewed) {
    const sourceError = await verifyStagedSource(repo, reviewed, { pullNumber: pullRequestNumber, branch }, journal);
    if (sourceError) return { release: null, error: sourceError };
  }

  let sha: string | null = null;
  /* A merge produces a commit; a branch that could not be opened as a pull request has no merge
     commit at all, so the staged commit is the one built. */
  let merged = false;
  if (proposal.pull_request) {
    const number = pullRequestNumber!;
    const priorMerge = journal ? await journal.read("code:merge") : null;
    let mergeKnown = false;
    if (priorMerge?.status === "succeeded") {
      sha = typeof priorMerge.outcome?.sha === "string" ? priorMerge.outcome.sha : null;
      merged = Boolean(priorMerge.outcome?.merged);
      mergeKnown = true;
    } else if (priorMerge && (priorMerge.status === "running" || priorMerge.status === "uncertain")) {
      /* The merge call may have landed before the outcome was stored: ask the pull request.
         Only a merge that actually landed is treated as done; otherwise it is safe to retry. */
      try {
        const read = await codeGithub(`/repos/${repo}/pulls/${number}`);
        if (read.ok) {
          const pull = (await read.json()) as { merged?: boolean; merge_commit_sha?: string | null; head?: { sha?: string } };
          if (pull.merged) {
            sha = pull.merge_commit_sha ?? pull.head?.sha ?? null;
            merged = Boolean(sha);
            mergeKnown = true;
            await journal?.finish("code:merge", { status: "succeeded", outcome: { sha, merged, reconciled: true } });
          }
        }
      } catch {
        // The earlier outcome remains uncertain; retry the merge below.
      }
    }
    if (!mergeKnown) {
      await journal?.begin("code:merge");
      try {
        const response = await codeGithub(`/repos/${repo}/pulls/${number}/merge`, {
          method: "PUT",
          body: { merge_method: "squash" },
        });
        if (response.ok) {
          sha = ((await response.json()) as { sha?: string }).sha ?? null;
          merged = true;
          await journal?.finish("code:merge", { status: "succeeded", outcome: { sha, merged } });
        } else {
          /* Already merged by a person between the proposal and the click: the release is still the
             right next step, and the pull request says which commit to build. */
          const read = await codeGithub(`/repos/${repo}/pulls/${number}`);
          if (!read.ok) {
            const error = `The change could not be merged (${response.status}).`;
            await journal?.finish("code:merge", { status: "failed", detail: error, retryable: response.status >= 500 });
            return { release: null, error };
          }
          const pull = (await read.json()) as { merged?: boolean; merge_commit_sha?: string | null; head?: { sha?: string } };
          if (!pull.merged) {
            const error = "The change no longer applies cleanly to the site's current code, so it was not released.";
            await journal?.finish("code:merge", { status: "failed", detail: error, retryable: false });
            return { release: null, error };
          }
          sha = pull.merge_commit_sha ?? pull.head?.sha ?? null;
          merged = Boolean(sha);
          await journal?.finish("code:merge", { status: "succeeded", outcome: { sha, merged } });
        }
      } catch (error) {
        const detail = failureMessage(error);
        await journal?.finish("code:merge", { status: "uncertain", detail });
        return { release: null, error: `The change could not be merged (${detail}).` };
      }
    }
  } else {
    /* A credential that cannot open pull requests still made the branch; that branch is what the
       owner was shown, so it is what the run builds. The row names the staged commit, not the ref:
       a dispatched run reports the commit its ref pointed at, and `refreshRelease` finds the run by
       that head. A branch name there would be a release that could never be confirmed. */
    sha = reviewed?.sha ?? null;
  }

  if (containerPublish) {
    /* The commit proved above, which is the staged one when there was no pull request to merge. */
    const commit = sha;
    if (!commit) {
      const detail = "The approved change has no commit for the container to publish, so it was not released.";
      await journal?.finish("code:dispatch", { status: "failed", detail, retryable: false });
      return { release: null, error: detail };
    }
    const release: SiteRelease = {
      id: crypto.randomUUID(),
      siteId: site.id,
      proposalId: proposal.id,
      repo,
      branch,
      sha: commit,
      runId: null,
      runUrl: null,
      state: "running",
      detail: null,
      requestedBy: author,
      createdAt: nowIso(),
      finishedAt: null,
      kind: "release",
      restores: null,
      reviewId: reviewId ?? null,
      source: "container",
      publishedUrl: null,
      previewId: null,
      previewUrl: null,
    };
    try {
      await database
        .prepare(
          "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, run_id, run_url, state, requested_by, created_at, review_id, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'container')",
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
          author,
          release.createdAt,
          release.reviewId,
        )
        .run();
    } catch (error) {
      const detail = `The container release could not be recorded (${failureMessage(error)}).`;
      await journal?.finish("code:dispatch", { status: "failed", detail, retryable: false });
      return { release: null, error: detail };
    }
    await journal?.begin("code:dispatch", { grantFor: commit, dryRun: Boolean(options.dryRun) });
    const submit = await requestContainerPublish(database, site, {
      commit,
      dryRun: Boolean(options.dryRun),
      proposalId: proposal.id,
      reviewId: reviewId ?? null,
      releaseId: release.id,
      createdBy: author,
    });
    if (submit.accepted) {
      /* The grant is accepted and the container runs in the background. The release stays
         "running" until the DO posts the result to the dashboard internal route. */
      await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(proposal.id).run();
      await journal?.finish("code:dispatch", {
        status: "succeeded",
        detail: null,
        retryable: false,
        outcome: { grantId: submit.grantId, commit: submit.commit, dryRun: submit.dryRun, accepted: true },
      });
      await journal?.finish("code:release", {
        status: "succeeded",
        detail: null,
        retryable: false,
        outcome: { releaseId: release.id, grantId: submit.grantId, commit: submit.commit, dryRun: submit.dryRun, accepted: true },
      });
      return { release, error: null };
    }
    const finished: SiteRelease = {
      ...release,
      state: "failed",
      detail: submit.detail ?? "The container publish was not accepted.",
      finishedAt: nowIso(),
    };
    const saved = await saveReleaseResult(database, finished);
    await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(proposal.id).run();
    await journal?.finish("code:dispatch", {
      status: "failed",
      detail: finished.detail,
      retryable: false,
      outcome: { grantId: submit.grantId, commit: submit.commit, dryRun: submit.dryRun, accepted: false },
    });
    await journal?.finish("code:release", {
      status: "failed",
      detail: finished.detail,
      retryable: false,
      outcome: { releaseId: saved.id, grantId: submit.grantId, commit: submit.commit, dryRun: submit.dryRun },
    });
    return { release: saved, error: finished.detail };
  }

  let dispatchedRunId: string | null = null;
  let dispatchedRunUrl: string | null = null;
  const releaseRepo = repo;
  const releaseRunRef = branch;
  const priorDispatch = journal ? await journal.read("code:dispatch") : null;
  let dispatchDone = false;
    if (priorDispatch?.status === "succeeded") {
      dispatchDone = true;
      dispatchedRunId = typeof priorDispatch.outcome?.runId === "string" ? priorDispatch.outcome.runId : null;
      dispatchedRunUrl = typeof priorDispatch.outcome?.runUrl === "string" ? priorDispatch.outcome.runUrl : null;
    } else if (priorDispatch && dispatchMayHaveRun(priorDispatch)) {
      /* The dispatch may have created a run before its outcome was stored (running/uncertain), or
         GitHub may have accepted a dispatch it answered with 5xx. A run is never sent again on a
         lookup that is absent, failed, empty or ambiguous: only a provably same run reconciles it,
         otherwise this fails closed with the dispatch left uncertain for a later retry. */
      const failClosed = async (detail: string): Promise<ReleaseResult> => {
        await journal?.finish("code:dispatch", { status: "uncertain", detail, retryable: true });
        return { release: null, error: detail };
      };
      if (!sha) {
        return failClosed(
          "The site's build could not be confirmed because this release has no commit to match a run, so it was not started again.",
        );
      }
      let listed: Response;
      try {
        listed = await codeGithub(`/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=5`);
      } catch (error) {
        return failClosed(
          `The site's build could not be confirmed (${failureMessage(error)}), so it was not started again.`,
        );
      }
      if (!listed.ok) {
        return failClosed(`The site's build could not be confirmed (${listed.status}), so it was not started again.`);
      }
      let runs: Run[] = [];
      try {
        runs = ((await listed.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
      } catch (error) {
        return failClosed(
          `The site's build could not be confirmed (${failureMessage(error)}), so it was not started again.`,
        );
      }
      const matches = runs.filter((candidate) => provesSameRun(candidate, sha));
      if (matches.length !== 1) {
        return failClosed(
          matches.length === 0
            ? "The site's build could not be confirmed: GitHub listed no run for this commit, so it was not started again."
            : "The site's build could not be confirmed: more than one run matches this commit, so it was not started again.",
        );
      }
      const found = matches[0]!;
      dispatchDone = true;
      dispatchedRunId = String(found.id);
      dispatchedRunUrl = found.html_url;
      await journal?.finish("code:dispatch", { status: "succeeded", outcome: { runId: dispatchedRunId, runUrl: dispatchedRunUrl, reconciled: true } });
    }
    if (!dispatchDone) {
      await journal?.begin("code:dispatch");
      try {
        const dispatched = await codeGithub(`/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, {
          method: "POST",
          /* A merged change is built from `main`, where the merge landed. A branch that could not be
             opened as a pull request is built from itself: the run's head is then the commit that was
             reviewed, which is also what lets the release be read back and confirmed. */
          body: { ref: merged ? "main" : branch, inputs: { reason: proposal.message.slice(0, 200), branch: merged ? sha ?? branch : branch } },
        });
        if (!dispatched.ok) {
          const error = `The site's build could not be started (${dispatched.status}).`;
          await journal?.finish("code:dispatch", {
            status: "failed",
            detail: error,
            outcome: { httpStatus: dispatched.status },
            retryable: dispatched.status >= 500,
          });
          return { release: null, error };
        }
        await journal?.finish("code:dispatch", { status: "succeeded", outcome: { runId: dispatchedRunId, runUrl: dispatchedRunUrl } });
      } catch (error) {
        const detail = failureMessage(error);
        await journal?.finish("code:dispatch", { status: "uncertain", detail });
        return { release: null, error: `The site's build could not be started (${detail}).` };
      }
    }

  const release: SiteRelease = {
    id: crypto.randomUUID(),
    siteId: site.id,
    proposalId: proposal.id,
    repo: releaseRepo,
    branch: releaseRunRef,
    sha,
    runId: dispatchedRunId,
    runUrl: dispatchedRunUrl,
    state: "dispatched",
    detail: null,
    requestedBy: author,
    createdAt: nowIso(),
    finishedAt: null,
    kind: "release",
    restores: null,
    reviewId: reviewId ?? null,
    source: "legacy",
  };
  await database
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, run_id, run_url, state, requested_by, created_at, review_id, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'legacy')",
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
      author,
      release.createdAt,
      release.reviewId,
    )
    .run();
  await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(proposal.id).run();
  await journal?.finish("code:release", {
    status: "succeeded",
    outcome: { releaseId: release.id, runId: release.runId, runUrl: release.runUrl },
  });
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
