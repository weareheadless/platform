/**
 * Site preview runs in the site's own repository, as a dispatch of `build.yml` with
 * `inputs.mode = "preview"` and `inputs.branch = <ref>`.
 *
 * The workflow definition is always taken from the repository's DEFAULT branch
 * (`POST .../actions/workflows/build.yml/dispatches { ref: defaultBranch, inputs: { mode:
 * "preview", branch: ref } }`), never from the review branch's copy: review content can add
 * changed files, but it must not be able to supply the workflow code that builds and uploads a
 * preview. The default branch's `build.yml` checks out `inputs.branch`.
 *
 * The dashboard asks GitHub for the run id and later maps the run's state. The preview URL is
 * read from the preview job's plain-text job log: the workflow's preview job must print one line
 * `preview_url=<https url>` (echoing it is enough; writing it to `$GITHUB_STEP_SUMMARY` as well
 * is fine for humans). The last such line in the preview job's log is returned once the run has
 * concluded successfully.
 */
import { first } from "./db";
import type { D1Database } from "./d1";
import { setting } from "./env";

const API = "https://api.github.com";
const WORKFLOW = "build.yml";
const PREVIEW_URL = /preview_url\s*[=:]\s*["']?((?:https?:\/\/)[^\s"'<>]+)/gi;

export type SitePreviewStatus = "queued" | "running" | "done" | "failed";

export type DispatchPreviewResult =
  | { ok: true; runId: string }
  | { ok: false; status: 404; error: "no_site_repository" }
  | { ok: false; status: 500; error: "github_not_configured" }
  | { ok: false; status: 502; error: "dispatch_failed" | "run_not_returned" };

export type PreviewStatusResult =
  | { ok: true; body: { status: SitePreviewStatus; url?: string } }
  | { ok: false; status: 404; error: "no_site_repository" | "run_not_found" }
  | { ok: false; status: 500; error: "github_not_configured" }
  | { ok: false; status: 502; error: "github_unreachable" };

type PreviewSite = { id: string; code_repo: string };

async function siteForCustomer(database: D1Database, customerId: string): Promise<PreviewSite | null> {
  const row = await first<PreviewSite>(
    database
      .prepare(
        "SELECT id, code_repo FROM sites WHERE customer_id = ?1 AND code_repo IS NOT NULL AND TRIM(code_repo) != '' ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .bind(customerId),
  );
  return row && row.code_repo.trim() ? { id: row.id, code_repo: row.code_repo.trim() } : null;
}

async function github(token: string, path: string, init: { method?: string; body?: unknown; raw?: boolean } = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: init.raw ? "text/plain, */*" : "application/vnd.github+json",
      "user-agent": "WeAreHeadless/1.0",
      "x-github-api-version": "2022-11-28",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
  });
}

function readRunId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { workflow_run_id?: unknown; run_url?: unknown; html_url?: unknown };
  const raw = record.workflow_run_id;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return String(raw);
  if (typeof raw === "string" && /^[1-9]\d*$/.test(raw)) return raw;
  for (const link of [record.run_url, record.html_url]) {
    if (typeof link !== "string") continue;
    const match = /\/actions\/runs\/([1-9]\d*)\/?$/.exec(link);
    if (match) return match[1]!;
  }
  return null;
}

async function defaultBranch(token: string, repo: string): Promise<string | null> {
  let response: Response;
  try {
    response = await github(token, `/repos/${repo}`);
  } catch (error) {
    console.error("[site-preview] repository read failed", repo, error instanceof Error ? error.message : "unknown");
    return null;
  }
  if (!response.ok) {
    console.error("[site-preview] GitHub refused repository read", repo, response.status);
    return null;
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") return null;
  const name = (body as { default_branch?: unknown }).default_branch;
  if (typeof name !== "string") return null;
  const branch = name.trim();
  if (!branch || branch.length > 256 || /[\s\u0000-\u001f\u007f]/.test(branch)) return null;
  return branch;
}

export async function dispatchSitePreview(database: D1Database, customerId: string, ref: string): Promise<DispatchPreviewResult> {
  const site = await siteForCustomer(database, customerId);
  if (!site) return { ok: false, status: 404, error: "no_site_repository" };
  const token = await setting("GITHUB_CODE_TOKEN");
  if (!token) return { ok: false, status: 500, error: "github_not_configured" };
  const target = await defaultBranch(token, site.code_repo);
  if (!target) return { ok: false, status: 502, error: "dispatch_failed" };
  let response: Response;
  try {
    response = await github(token, `/repos/${site.code_repo}/actions/workflows/${WORKFLOW}/dispatches?return_run_details=true`, {
      method: "POST",
      body: { ref: target, inputs: { mode: "preview", branch: ref } },
    });
  } catch (error) {
    console.error("[site-preview] dispatch failed", site.id, error instanceof Error ? error.message : "unknown");
    return { ok: false, status: 502, error: "dispatch_failed" };
  }
  if (!response.ok) {
    console.error("[site-preview] GitHub refused dispatch", site.id, response.status);
    return { ok: false, status: 502, error: "dispatch_failed" };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const runId = readRunId(body);
  if (!runId) return { ok: false, status: 502, error: "run_not_returned" };
  return { ok: true, runId };
}

function mapStatus(status: unknown): SitePreviewStatus {
  const value = typeof status === "string" ? status.toLowerCase() : "";
  if (value === "in_progress") return "running";
  if (value === "completed") return "done";
  if (value === "queued" || value === "waiting" || value === "pending" || value === "requested" || value === "") return "queued";
  return "running";
}

function parsePreviewUrl(text: string): string | undefined {
  let found: string | undefined;
  for (const match of text.matchAll(PREVIEW_URL)) {
    const candidate = match[1]?.replace(/[),.;]+$/, "").trim();
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") found = candidate;
    } catch {
      // Not a URL; ignore the line.
    }
  }
  return found;
}

async function previewUrlFromLogs(
  token: string,
  repo: string,
  jobs: Array<{ id?: unknown; name?: unknown }>,
): Promise<string | undefined> {
  const usable = jobs.filter(
    (job): job is { id: number; name?: string } => typeof job.id === "number" && Number.isSafeInteger(job.id) && job.id > 0,
  );
  const named = usable.filter((job) => typeof job.name === "string" && /preview/i.test(job.name));
  const candidates = named.length ? named : usable;
  for (const job of candidates) {
    try {
      const response = await github(token, `/repos/${repo}/actions/jobs/${job.id}/logs`, { raw: true });
      if (!response.ok) continue;
      const text = await response.text();
      const url = parsePreviewUrl(text);
      if (url) return url;
    } catch {
      // Logs may not be available yet; the status answer does not depend on them.
    }
  }
  return undefined;
}

export async function readSitePreview(database: D1Database, customerId: string, runId: string): Promise<PreviewStatusResult> {
  const site = await siteForCustomer(database, customerId);
  if (!site) return { ok: false, status: 404, error: "no_site_repository" };
  const token = await setting("GITHUB_CODE_TOKEN");
  if (!token) return { ok: false, status: 500, error: "github_not_configured" };
  let response: Response;
  try {
    response = await github(token, `/repos/${site.code_repo}/actions/runs/${runId}`);
  } catch (error) {
    console.error("[site-preview] run read failed", site.id, error instanceof Error ? error.message : "unknown");
    return { ok: false, status: 502, error: "github_unreachable" };
  }
  if (response.status === 404) return { ok: false, status: 404, error: "run_not_found" };
  if (!response.ok) return { ok: false, status: 502, error: "github_unreachable" };
  let run: { status?: unknown; conclusion?: unknown; path?: unknown } | null = null;
  try {
    run = (await response.json()) as { status?: unknown; conclusion?: unknown; path?: unknown };
  } catch {
    run = null;
  }
  if (!run || typeof run !== "object") return { ok: false, status: 502, error: "github_unreachable" };
  if (typeof run.path === "string" && run.path.trim()) {
    const path = run.path.replace(/^\/+/, "");
    if (path !== `.github/workflows/${WORKFLOW}` && !path.endsWith(`/${WORKFLOW}`)) {
      return { ok: false, status: 404, error: "run_not_found" };
    }
  }
  if (typeof run.status === "string" && run.status.toLowerCase() === "completed") {
    const conclusion = typeof run.conclusion === "string" ? run.conclusion.toLowerCase() : "";
    if (conclusion !== "success") return { ok: true, body: { status: "failed" } };
    let url: string | undefined;
    try {
      const listed = await github(token, `/repos/${site.code_repo}/actions/runs/${runId}/jobs?per_page=100`);
      if (listed.ok) {
        const body = (await listed.json()) as { jobs?: Array<{ id?: unknown; name?: unknown }> };
        if (Array.isArray(body.jobs)) url = await previewUrlFromLogs(token, site.code_repo, body.jobs);
      }
    } catch {
      // Done, with no URL read yet: still a valid answer.
    }
    return { ok: true, body: url ? { status: "done", url } : { status: "done" } };
  }
  return { ok: true, body: { status: mapStatus(run.status) } };
}
