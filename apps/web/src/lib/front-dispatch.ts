/**
 * Ask the protected workflow to build and publish this site's front.
 *
 * The workflow lives once, in the platform repository (`.github/workflows/build.yml`), not in each
 * site's repository: a site repository carries source and a lockfile, and no workflow or token that
 * could drift. This module is the dashboard half of that call — mint the approval for exactly this
 * dispatch (lib/front-approval.ts) and hand GitHub the five inputs the workflow takes.
 *
 * Two platform-wide settings name where it goes, not a per-tenant key: `GITHUB_PLATFORM_REPO`
 * (`owner/name` of the dashboard's own repository, which holds the workflow) and, optionally,
 * `GITHUB_PLATFORM_REF` (the branch to dispatch on; `main` when unset). The credential is the same
 * `GITHUB_CODE_TOKEN` every other GitHub call in this app uses.
 *
 * Every failure is a sentence the card can show. Nothing here throws at its caller: a GitHub that
 * answers oddly, or a platform that cannot sign, is a refusal and not an exception.
 */
import { frontApproval, frontChange, FrontApprovalRefusal, repositoryName, type FrontChange } from "./front-approval";
import { setting } from "./env";
import { codeGithub } from "./site-release";

/** The workflow `build.yml` (the platform's one protected front build). */
const WORKFLOW = "build.yml";
const DEFAULT_REF = "main";

export type FrontDispatch = { dispatched: true; runUrl: string } | { dispatched: false; error: string };

export type FrontDispatchDeps = {
  /** The platform repository that holds the workflow. Defaults to `GITHUB_PLATFORM_REPO`. */
  platformRepo?: string;
  /** The ref the workflow runs on. Defaults to `GITHUB_PLATFORM_REF`, then `main`. */
  ref?: string;
  /** The clock the approval is minted against. Defaults to `Date.now`. */
  now?: () => number;
};

/** GitHub's own words for what it refused, on one line and short enough for a card. */
async function reasonOf(response: Response, limit = 200): Promise<string> {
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

/**
 * Where the run is, as far as the dispatch answer can say.
 *
 * A dispatch answers 204 with no body and usually no run yet, so the answer is the workflow's own
 * page unless GitHub named the run.
 */
function runUrlOf(response: Response, platform: string): string {
  const location = response.headers.get("location")?.trim();
  if (location) return location.startsWith("http") ? location : `https://github.com${location.startsWith("/") ? "" : "/"}${location}`;
  return `https://github.com/${platform}/actions/workflows/${WORKFLOW}`;
}

/**
 * Dispatch the protected build for one change.
 *
 * The approval is minted first, because a dispatch without one can only ever be refused by the
 * workflow's publish job — it would burn a build and leave a red run nobody can explain.
 */
export async function dispatchFrontRelease(change: FrontChange, deps: FrontDispatchDeps = {}): Promise<FrontDispatch> {
  let checked: FrontChange;
  let approval: string;
  try {
    checked = frontChange(change);
    approval = await frontApproval(checked, deps.now?.() ?? Date.now());
  } catch (error) {
    return {
      dispatched: false,
      error: error instanceof FrontApprovalRefusal ? error.message : "The approval for this release could not be minted.",
    };
  }

  const platform = deps.platformRepo ?? (await setting("GITHUB_PLATFORM_REPO")) ?? "";
  if (!repositoryName(platform)) {
    return {
      dispatched: false,
      error: "The platform repository that runs the front build (GITHUB_PLATFORM_REPO) is not configured, so no release can be started.",
    };
  }
  const ref = deps.ref ?? (await setting("GITHUB_PLATFORM_REF")) ?? DEFAULT_REF;

  let response: Response;
  try {
    response = await codeGithub(`/repos/${platform}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      body: { ref, inputs: { site: checked.site, repo: checked.repo, sha: checked.sha, tree: checked.tree, approval } },
    });
  } catch (error) {
    /* The token is ours and never travels into a message; the repository and the error text do. */
    console.error("[front] the release dispatch could not be sent", checked.repo, error instanceof Error ? error.message : error);
    return { dispatched: false, error: "The release could not be sent to GitHub, so nothing was started." };
  }

  if (response.status !== 204) {
    const reason = await reasonOf(response);
    console.error("[front] GitHub refused the release dispatch", response.status, checked.repo, reason);
    return { dispatched: false, error: `GitHub refused the release (${response.status}): ${reason}` };
  }

  return { dispatched: true, runUrl: runUrlOf(response, platform) };
}
