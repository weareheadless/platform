/**
 * Ask the protected workflow to build and publish this site's front.
 *
 * The workflow lives once, in the platform repository (`.github/workflows/build.yml`), not in each
 * site's repository: a site repository carries source and a lockfile, and no workflow or token that
 * could drift. This module is the dashboard half of that call — validate the exact reviewed change
 * against its staged revision and commit, mint the approval for exactly this dispatch
 * (lib/front-approval.ts), hand GitHub the five inputs the workflow takes, and return a definitive
 * platform workflow run identity.
 *
 * Two platform-wide settings name where it goes, not a per-tenant key: `GITHUB_PLATFORM_REPO`
 * (`owner/name` of the dashboard's own repository, which holds the workflow) and, optionally,
 * `GITHUB_PLATFORM_REF` (the branch to dispatch on; `main` when unset). The credential is the same
 * `GITHUB_CODE_TOKEN` every other GitHub call in this app uses.
 *
 * A dispatch is not resent when its outcome is unknown. GitHub's `return_run_details` response names
 * the run directly; when GitHub answers without run details, the run is found only by a unique exact
 * correlation of the run-name marker (site, commit, tree) within the dispatch's time window. A
 * platform run's `head_sha` is the platform ref's commit — identical for every dispatch — so it is
 * never used to correlate this site's build.
 *
 * Every failure is a sentence the card can show. Nothing here throws at its caller: a GitHub that
 * answers oddly, or a platform that cannot sign, is a refusal or an uncertain outcome, never an
 * exception.
 */
import type { CodeProposal } from "./code-proposals";
import type { SiteReview } from "./site-reviews";
import type { SiteRow } from "./sites";

import { frontApproval, frontChange, FrontApprovalRefusal, repositoryName, type FrontChange } from "./front-approval";
import { requireSetting, setting } from "./env";

/** The workflow `build.yml` (the platform's one protected front build). */
const WORKFLOW = "build.yml";
const DEFAULT_REF = "main";
const API = "https://api.github.com";
const GIT_COMMIT_OR_TREE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** GitHub timestamps are second-resolution; allow a minute of clock difference around dispatch. */
const CORRELATION_CLOCK_SKEW_MS = 60_000;
const REASON_LIMIT = 150;

/** A returned run identity is always for this platform repository and this workflow. */
export type FrontRunIdentity = {
  platformRepo: string;
  ref: string;
  workflow: string;
  runId: string;
  runUrl: string;
  reconciled: boolean;
};

export type FrontDispatch =
  | ({ dispatched: true; status: "dispatched" } & FrontRunIdentity)
  | {
      dispatched: false;
      status: "refused";
      error: string;
      platformRepo: string | null;
      ref: string | null;
      httpStatus: number | null;
      /** Definite refusal (validation, configuration or GitHub 4xx): no run was created. */
      mayHaveRun: false;
    }
  | {
      dispatched: false;
      status: "uncertain";
      error: string;
      platformRepo: string;
      ref: string;
      httpStatus: number | null;
      /** Millisecond clock recorded immediately before the dispatch POST was sent. */
      attemptedAt: number;
      /** The dispatch may have created a run; it must never be sent again for this approval. */
      mayHaveRun: true;
    };

export type FrontDispatchDeps = {
  /** The platform repository that holds the workflow. Defaults to `GITHUB_PLATFORM_REPO`. */
  platformRepo?: string;
  /** The ref the workflow runs on. Defaults to `GITHUB_PLATFORM_REF`, then `main`. */
  ref?: string;
  /** The clock the approval is minted against. Defaults to `Date.now`. */
  now?: () => number;
  /** How many times a fresh dispatch may look for its run while GitHub's list catches up. */
  correlationAttempts?: number;
  /** Wait between those lookups; injectable so tests do not wait. */
  sleep?: (ms: number) => Promise<void>;
};

/**
 * The reviewed change a hosted repository release dispatches.
 *
 * The review is the immutable record, the proposal carries the staged commit written for the exact
 * revision the review froze, and the site owns the repository. The validator compares all of them
 * before an approval is minted or GitHub is called.
 */
export type ReviewedFrontInput = {
  site: Pick<SiteRow, "id" | "code_repo">;
  proposal: Pick<CodeProposal, "site_id" | "status" | "revision" | "staged">;
  review: Pick<SiteReview, "site_id" | "status" | "source"> | null;
};

/** A sentence a refusal can show, without ever echoing request data that could contain a secret. */
function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The exact marker `build.yml` places in its `run-name`.
 *
 * It contains no secret: site id, commit and tree are the reviewed source and the reason the run
 * exists. The workflow file must interpolate these three inputs in this exact order and spacing,
 * which a focused test checks.
 */
export function frontRunName(change: Pick<FrontChange, "site" | "sha" | "tree">): string {
  return `front ${change.site} ${change.sha} ${change.tree}`;
}

/**
 * Validate the exact reviewed site/repo/tree against the staged immutable revision and commit.
 *
 * A squash merge gives one commit for one tree; this front path dispatches that staged commit
 * directly. The staged revision must still be the revision the proposal names, and the immutable
 * stored review must have frozen that same revision (and the same tree when the review recorded
 * one). A stale stage, another site's review, or a review frozen from different source is refused
 * before any approval exists.
 */
export function reviewedFrontChange(input: ReviewedFrontInput): FrontChange {
  const siteId = trimmed(input.site.id);
  const repo = trimmed(input.site.code_repo);
  if (!repo) {
    throw new FrontApprovalRefusal("This site has no source repository mapped, so no reviewed release can be dispatched.");
  }
  if (trimmed(input.proposal.site_id) !== siteId) {
    throw new FrontApprovalRefusal("That change does not belong to this site, so nothing was dispatched.");
  }
  if (input.proposal.status !== "proposed") {
    throw new FrontApprovalRefusal(`That change is ${input.proposal.status}, so nothing was dispatched.`);
  }
  const review = input.review;
  if (!review) {
    throw new FrontApprovalRefusal("This change has no stored review, so its staged revision cannot be confirmed and nothing was dispatched.");
  }
  if (trimmed(review.site_id) !== siteId) {
    throw new FrontApprovalRefusal("That review belongs to another site, so nothing was dispatched.");
  }
  if (review.status !== "ready" && review.status !== "publishing") {
    throw new FrontApprovalRefusal(`That review is ${review.status}, so it cannot be dispatched.`);
  }
  const revisionIdentity = trimmed(input.proposal.revision?.identity);
  if (!revisionIdentity) {
    throw new FrontApprovalRefusal("This change has no prepared revision, so nothing was dispatched.");
  }
  const staged = input.proposal.staged;
  if (!staged) {
    throw new FrontApprovalRefusal("This change has not been staged as a commit, so nothing was dispatched.");
  }
  const stagedRevision = trimmed(staged.revision);
  if (stagedRevision !== revisionIdentity) {
    throw new FrontApprovalRefusal("The staged commit is for a different revision than the one reviewed, so nothing was dispatched.");
  }
  const reviewIdentity = trimmed(review.source?.identity);
  if (!reviewIdentity) {
    throw new FrontApprovalRefusal("The stored review names no source revision, so the staged revision cannot be confirmed.");
  }
  if (reviewIdentity !== stagedRevision) {
    throw new FrontApprovalRefusal("The staged revision is not the exact revision the stored review froze, so nothing was dispatched.");
  }
  const stagedSha = trimmed(staged.sha);
  if (!GIT_COMMIT_OR_TREE.test(stagedSha)) {
    throw new FrontApprovalRefusal("The staged commit id is not a commit id, so nothing was dispatched.");
  }
  const stagedTree = trimmed(staged.tree);
  if (!GIT_COMMIT_OR_TREE.test(stagedTree)) {
    throw new FrontApprovalRefusal("The staged tree id is not a tree id, so nothing was dispatched.");
  }
  const reviewTree = trimmed(review.source?.tree);
  if (!reviewTree) {
    throw new FrontApprovalRefusal("The stored review names no source tree, so the staged tree cannot be confirmed and nothing was dispatched.");
  }
  if (reviewTree !== stagedTree) {
    throw new FrontApprovalRefusal("The staged tree is not the exact source tree the stored review froze, so nothing was dispatched.");
  }
  return frontChange({ site: siteId, repo, sha: stagedSha, tree: stagedTree });
}

/** GitHub's own words for what it refused, on one line and short enough for a card. */
async function reasonOf(response: Response, limit = REASON_LIMIT): Promise<string> {
  let text = "";
  try {
    text = (await response.text()).trim();
  } catch {
    return "the response could not be read";
  }
  if (!text) return "no reason was given";
  let message = text;
  try {
    const body = JSON.parse(text) as { message?: unknown };
    if (typeof body.message === "string" && body.message.trim()) message = body.message;
  } catch {
    // Not JSON: GitHub's proxy pages are prose, and the prose is the reason.
  }
  const one = message.replace(/\s+/g, " ").trim();
  return one.length > limit ? `${one.slice(0, limit)}...` : one;
}

/** The same authenticated GitHub request shape every other dashboard call uses. */
async function github(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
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

function canonicalRunUrl(platform: string, runId: string): string {
  return `https://github.com/${platform}/actions/runs/${runId}`;
}

type RunDetails = { runId: string; runUrl: string };

/**
 * Read GitHub's `return_run_details` answer. A run URL is accepted only when it names this exact
 * platform repository and run id (API or web form); the returned URL is always the canonical web
 * URL. Missing details returns null so the caller can fall back to exact correlation.
 */
function readRunDetails(body: unknown, platform: string): RunDetails | null {
  if (!body || typeof body !== "object") return null;
  const raw = body as { workflow_run_id?: unknown; run_url?: unknown };
  let runId: string;
  if (typeof raw.workflow_run_id === "number" && Number.isSafeInteger(raw.workflow_run_id) && raw.workflow_run_id > 0) {
    runId = String(raw.workflow_run_id);
  } else if (typeof raw.workflow_run_id === "string" && /^[1-9]\d*$/.test(raw.workflow_run_id)) {
    runId = raw.workflow_run_id;
  } else {
    return null;
  }
  if (typeof raw.run_url === "string" && raw.run_url.trim()) {
    let parsed: URL;
    try {
      parsed = new URL(raw.run_url.trim());
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const api = host === "api.github.com";
    const web = host === "github.com";
    if (!api && !web) return null;
    const match = api
      ? /^\/repos\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d*)\/?$/.exec(parsed.pathname)
      : /^\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d*)\/?$/.exec(parsed.pathname);
    if (!match) return null;
    if (match[1]!.toLowerCase() !== platform.toLowerCase()) return null;
    if (match[2] !== runId) return null;
  }
  return { runId, runUrl: canonicalRunUrl(platform, runId) };
}

function dispatchedResult(platformRepo: string, ref: string, run: RunDetails, reconciled: boolean): FrontDispatch {
  return {
    dispatched: true,
    status: "dispatched",
    platformRepo,
    ref,
    workflow: WORKFLOW,
    runId: run.runId,
    runUrl: run.runUrl,
    reconciled,
  };
}

type Correlation =
  | { status: "found"; runId: string; runUrl: string }
  | { status: "none" }
  | { status: "ambiguous"; count: number }
  | { status: "error"; reason: string; httpStatus: number | null };

/**
 * Whether one listed run is provably the run for this exact change.
 *
 * `head_sha` is deliberately not read: every workflow_dispatch on the platform repository runs at
 * the platform ref's head, so matching it would accept another site's dispatch or reject this one
 * after the platform branch advances. The exact run-name marker, workflow event/path, dispatched
 * branch and creation window are the correlation.
 */
function matchesFrontRun(value: unknown, change: FrontChange, ref: string, sinceMs: number, nowMs: number): boolean {
  if (!value || typeof value !== "object") return false;
  const run = value as Record<string, unknown>;
  const id = run.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return false;
  if (run.event !== "workflow_dispatch") return false;
  if (run.head_branch !== ref) return false;
  if (typeof run.path === "string" && run.path.length > 0) {
    const path = run.path.replace(/^\/+/, "");
    if (path !== `.github/workflows/${WORKFLOW}` && !path.endsWith(`/${WORKFLOW}`)) return false;
  }
  if (run.display_title !== frontRunName(change)) return false;
  if (typeof run.created_at !== "string") return false;
  const createdAt = Date.parse(run.created_at);
  if (!Number.isFinite(createdAt)) return false;
  if (createdAt < sinceMs - CORRELATION_CLOCK_SKEW_MS || createdAt > nowMs + CORRELATION_CLOCK_SKEW_MS) return false;
  return true;
}

/**
 * Find this dispatch's run when GitHub did not return run details. Exactly one exact match is
 * accepted; zero or several are uncertain and never replaced by an arbitrary or HEAD-based pick.
 */
async function correlateFrontRun(
  token: string,
  change: FrontChange,
  input: { platformRepo: string; ref: string; since: number; now: number },
): Promise<Correlation> {
  const query = new URLSearchParams({ event: "workflow_dispatch", branch: input.ref, per_page: "100" });
  let response: Response;
  try {
    response = await github(token, `/repos/${input.platformRepo}/actions/workflows/${WORKFLOW}/runs?${query.toString()}`);
  } catch (error) {
    console.error("[front] the release run could not be looked up", change.repo, error instanceof Error ? error.message : error);
    return { status: "error", reason: "the run list could not be read", httpStatus: null };
  }
  if (!response.ok) {
    return { status: "error", reason: await reasonOf(response), httpStatus: response.status };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { status: "error", reason: "the run list could not be parsed", httpStatus: response.status };
  }
  const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
  if (!Array.isArray(runs)) {
    return { status: "error", reason: "the run list has no workflow_runs", httpStatus: response.status };
  }
  const matches = runs.filter((run) => matchesFrontRun(run, change, input.ref, input.since, input.now));
  if (matches.length === 1) {
    const runId = String((matches[0] as { id: number }).id);
    return { status: "found", runId, runUrl: canonicalRunUrl(input.platformRepo, runId) };
  }
  if (matches.length === 0) return { status: "none" };
  return { status: "ambiguous", count: matches.length };
}

/**
 * Dispatch the protected build for one change.
 *
 * The approval is minted first, because a dispatch without one can only ever be refused by the
 * workflow's publish job — it would burn a build and leave a red run nobody can explain. The
 * request asks GitHub for run details (`return_run_details=true`) and falls back to unique exact
 * correlation only when that identity was not returned. Transport failures and 5xx answers are
 * uncertain: a run may exist, so the result says so and the dispatch is never sent again.
 */
export async function dispatchFrontRelease(change: FrontChange, deps: FrontDispatchDeps = {}): Promise<FrontDispatch> {
  const now = (): number => deps.now?.() ?? Date.now();
  let checked: FrontChange;
  let approval: string;
  try {
    checked = frontChange(change);
    approval = await frontApproval(checked, now());
  } catch (error) {
    return {
      dispatched: false,
      status: "refused",
      error: error instanceof FrontApprovalRefusal ? error.message : "The approval for this release could not be minted.",
      platformRepo: null,
      ref: null,
      httpStatus: null,
      mayHaveRun: false,
    };
  }

  const platform = deps.platformRepo ?? (await setting("GITHUB_PLATFORM_REPO")) ?? "";
  if (!repositoryName(platform)) {
    return {
      dispatched: false,
      status: "refused",
      error: "The platform repository that runs the front build (GITHUB_PLATFORM_REPO) is not configured, so no release can be started.",
      platformRepo: null,
      ref: null,
      httpStatus: null,
      mayHaveRun: false,
    };
  }
  const ref = deps.ref ?? (await setting("GITHUB_PLATFORM_REF")) ?? DEFAULT_REF;

  let token: string;
  try {
    token = await requireSetting("GITHUB_CODE_TOKEN");
  } catch {
    return {
      dispatched: false,
      status: "refused",
      error: "The GitHub credential (GITHUB_CODE_TOKEN) is not configured, so no release can be started.",
      platformRepo: platform,
      ref,
      httpStatus: null,
      mayHaveRun: false,
    };
  }

  const attemptedAt = now();
  let response: Response;
  try {
    response = await github(
      token,
      `/repos/${platform}/actions/workflows/${WORKFLOW}/dispatches?return_run_details=true`,
      {
        method: "POST",
        body: { ref, inputs: { site: checked.site, repo: checked.repo, sha: checked.sha, tree: checked.tree, approval } },
      },
    );
  } catch (error) {
    /* The token is ours and never travels into a message; the repository and the error text do. */
    console.error("[front] the release dispatch could not be confirmed", checked.repo, error instanceof Error ? error.message : error);
    return {
      dispatched: false,
      status: "uncertain",
      error: "The release could not be confirmed to GitHub because the request did not complete. It may have started, so it was not sent again.",
      platformRepo: platform,
      ref,
      httpStatus: null,
      attemptedAt,
      mayHaveRun: true,
    };
  }

  if (response.status === 200) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const details = readRunDetails(body, platform);
    if (details) return dispatchedResult(platform, ref, details, false);
  } else if (response.status === 204) {
    // GitHub accepted the dispatch but named no run: resolve it by unique exact correlation below.
  } else if (response.status >= 400 && response.status < 500) {
    const reason = await reasonOf(response);
    console.error("[front] GitHub refused the release dispatch", response.status, checked.repo, reason);
    return {
      dispatched: false,
      status: "refused",
      error: `GitHub refused the release (${response.status}): ${reason}`,
      platformRepo: platform,
      ref,
      httpStatus: response.status,
      mayHaveRun: false,
    };
  } else {
    const reason = await reasonOf(response);
    console.error("[front] GitHub did not confirm the release dispatch", response.status, checked.repo, reason);
    return {
      dispatched: false,
      status: "uncertain",
      error: `GitHub did not confirm the release (${response.status}): ${reason}. It may have started; it will not be sent again.`,
      platformRepo: platform,
      ref,
      httpStatus: response.status,
      attemptedAt,
      mayHaveRun: true,
    };
  }

  /* GitHub can answer a dispatch with 204 and its run list can lag a moment behind the run it just
     created. A fresh list that is still empty is not proof the run does not exist: look a few times
     before failing closed, and never send the dispatch again. */
  const attempts = Math.max(1, deps.correlationAttempts ?? 8);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let correlated = await correlateFrontRun(token, checked, { platformRepo: platform, ref, since: attemptedAt, now: now() });
  for (let attempt = 1; attempt < attempts && correlated.status === "none"; attempt += 1) {
    await sleep(1000);
    correlated = await correlateFrontRun(token, checked, { platformRepo: platform, ref, since: attemptedAt, now: now() });
  }
  if (correlated.status === "found") {
    return dispatchedResult(platform, ref, correlated, true);
  }
  const why =
    correlated.status === "none"
      ? "GitHub listed no run matching this exact change"
      : correlated.status === "ambiguous"
        ? `GitHub listed ${correlated.count} runs matching this exact change`
        : `the run lookup failed (${correlated.reason})`;
  console.error("[front] the release run could not be uniquely confirmed", checked.repo, why);
  return {
    dispatched: false,
    status: "uncertain",
    error: `The release was sent to GitHub but its run could not be uniquely confirmed: ${why}. It was not sent again.`,
    platformRepo: platform,
    ref,
    httpStatus: response.status,
    attemptedAt,
    mayHaveRun: true,
  };
}

/**
 * Validate the exact reviewed/staged change, then dispatch it — the one call site-release needs for
 * a hosted repository release. Validation refusals return before any approval or GitHub request.
 */
export async function dispatchReviewedFrontRelease(input: ReviewedFrontInput, deps: FrontDispatchDeps = {}): Promise<FrontDispatch> {
  let change: FrontChange;
  try {
    change = reviewedFrontChange(input);
  } catch (error) {
    return {
      dispatched: false,
      status: "refused",
      error: error instanceof FrontApprovalRefusal ? error.message : "The reviewed change could not be validated, so nothing was dispatched.",
      platformRepo: null,
      ref: null,
      httpStatus: null,
      mayHaveRun: false,
    };
  }
  return dispatchFrontRelease(change, deps);
}

export type FrontReconcileInput = {
  platformRepo: string;
  ref: string;
  /** Millisecond clock recorded before the earlier dispatch attempt (`attemptedAt`). */
  since: number;
};

/**
 * Reconcile an earlier uncertain dispatch without ever sending it again.
 *
 * Only a unique exact run match returns dispatched; a missing, ambiguous or failed lookup stays
 * uncertain. No POST is made here and no platform HEAD is consulted.
 */
export async function reconcileFrontRelease(
  change: FrontChange,
  input: FrontReconcileInput,
  deps: Pick<FrontDispatchDeps, "now"> = {},
): Promise<FrontDispatch> {
  const now = deps.now?.() ?? Date.now();
  let checked: FrontChange;
  try {
    checked = frontChange(change);
  } catch (error) {
    return {
      dispatched: false,
      status: "refused",
      error: error instanceof FrontApprovalRefusal ? error.message : "The change cannot be reconciled.",
      platformRepo: repositoryName(input.platformRepo) ? input.platformRepo : null,
      ref: input.ref || null,
      httpStatus: null,
      mayHaveRun: false,
    };
  }
  const platformRepo = trimmed(input.platformRepo);
  const ref = trimmed(input.ref);
  const since = input.since;
  if (!repositoryName(platformRepo) || !ref || !Number.isFinite(since) || since <= 0) {
    return {
      dispatched: false,
      status: "uncertain",
      error: "The earlier release dispatch could not be reconciled because its platform repository, ref or attempt time was not recorded, so it was not sent again.",
      platformRepo: repositoryName(platformRepo) ? platformRepo : "",
      ref,
      httpStatus: null,
      attemptedAt: Number.isFinite(since) && since > 0 ? since : now,
      mayHaveRun: true,
    };
  }
  let token: string;
  try {
    token = await requireSetting("GITHUB_CODE_TOKEN");
  } catch {
    return {
      dispatched: false,
      status: "uncertain",
      error: "The earlier release dispatch could not be confirmed because GITHUB_CODE_TOKEN is not configured, so it was not sent again.",
      platformRepo,
      ref,
      httpStatus: null,
      attemptedAt: since,
      mayHaveRun: true,
    };
  }
  const correlated = await correlateFrontRun(token, checked, { platformRepo, ref, since, now });
  if (correlated.status === "found") {
    return dispatchedResult(platformRepo, ref, correlated, true);
  }
  const why =
    correlated.status === "none"
      ? "GitHub listed no run matching this exact change"
      : correlated.status === "ambiguous"
        ? `GitHub listed ${correlated.count} runs matching this exact change`
        : `the run lookup failed (${correlated.reason})`;
  return {
    dispatched: false,
    status: "uncertain",
    error: `The earlier release dispatch could not be uniquely confirmed: ${why}. It was not sent again.`,
    platformRepo,
    ref,
    httpStatus: correlated.status === "error" ? correlated.httpStatus : null,
    attemptedAt: since,
    mayHaveRun: true,
  };
}
