/**
 * A workspace revision written to the site's repository so its own build can preview exactly it.
 *
 * The workspace can read its checkout and prepare a snapshot, but its git is read-only by design
 * and it holds no GitHub write credential. The dashboard holds `GITHUB_CODE_TOKEN` and the
 * per-tenant repository mapping (`sites.code_repo`), so the coordinator hands it the changed
 * files of one prepared revision and this module writes them with the GitHub git data API:
 *
 *   baseCommit + changed files -> one commit -> branch `review/<identity>`
 *
 * A preview is then dispatched for that branch (`POST /api/internal/site-preview { ref }`), with
 * the workflow definition always taken from the repository's default branch. This
 * writes only the review branch; nothing is merged, staged to `main` or released. The existing
 * publish stage (`site-stage.ts`) uses the same git data API for a reviewed proposal's branch,
 * but it reads the workspace snapshot itself, names the branch for the revision's proposal and
 * opens a pull request — too tied to a proposal to serve a live preview of uncommitted workspace
 * state. The write shape (blob -> tree -> commit -> ref) and the GitHub credential are the same.
 *
 * Re-running with the same identity and content is idempotent: an existing branch whose commit
 * has the same tree and base is returned unchanged. Reusing an identity with different content
 * force-updates the branch.
 *
 * The hourly/daily sweep (`sweepReviewBranches`, called from `worker.mjs`) deletes review branches
 * older than 14 days or whose identity was published or discarded (terminal `code_proposals` or
 * `site_reviews` rows).
 */
import type { D1Database } from "./d1";

import { first } from "./db";
import { setting } from "./env";

const API = "https://api.github.com";
const REVIEW_PREFIX = "review/";
export const MAX_REVISION_BYTES = 20 * 1024 * 1024;
const REVIEW_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type RevisionFileInput = { path: string; contentBase64: string | null };

export type ParsedRevisionRequest = {
  customerId: string;
  workspaceId: string;
  identity: string;
  baseCommit: string;
  files: RevisionFileInput[];
};

export type RevisionParse =
  | { ok: true; value: ParsedRevisionRequest }
  | { ok: false; error: string };

export type CreateRevisionResult =
  | { ok: true; ref: string; commit: string }
  | { ok: false; status: number; error: string };

export type ReviewSweepResult = { repos: number; branches: number; deleted: number; failed: number };

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function decodedSize(base64: string): number | null {
  if (base64.length % 4 !== 0 || !BASE64.test(base64)) return null;
  if (base64.length > 0 && !/[A-Za-z0-9+/]/.test(base64[0]!)) return null;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/**
 * A repository-relative path that cannot escape the checkout or change protected files.
 *
 * Returns the clean path, or `protected` when the path is inside the checkout but touches a
 * workflow (`.github/`), `.git/` or an env file (`.env*`), or `null` when it is not a path a
 * repository file can have (absolute, traversal, backslash, control characters).
 */
function checkPath(value: unknown): { ok: true; path: string } | { ok: false; reason: "invalid" | "protected" } {
  if (typeof value !== "string") return { ok: false, reason: "invalid" };
  const path = value.trim();
  if (!path || path.length > 1024) return { ok: false, reason: "invalid" };
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) {
    return { ok: false, reason: "invalid" };
  }
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return { ok: false, reason: "invalid" };
  }
  const first = segments[0]!.toLowerCase();
  if (first === ".github" || segments.some((segment) => segment.toLowerCase() === ".git")) {
    return { ok: false, reason: "protected" };
  }
  const basename = segments[segments.length - 1]!.toLowerCase();
  if (basename.startsWith(".env")) return { ok: false, reason: "protected" };
  return { ok: true, path };
}

export function parseRevisionRequest(raw: unknown): RevisionParse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "bad_request" };
  const body = raw as Record<string, unknown>;
  const customerId = trimmed(body.customerId);
  const workspaceId = trimmed(body.workspaceId);
  const identity = trimmed(body.identity);
  const baseCommit = trimmed(body.baseCommit);
  if (!customerId || !workspaceId) return { ok: false, error: "customerId and workspaceId are required" };
  if (!identity || identity.length > 120 || !IDENTITY.test(identity) || identity.includes("..") || identity.endsWith(".") || identity.endsWith(".lock")) {
    return { ok: false, error: "invalid_identity" };
  }
  if (!COMMIT_SHA.test(baseCommit)) return { ok: false, error: "invalid_base_commit" };
  if (!Array.isArray(body.files)) return { ok: false, error: "invalid_files" };

  const files: RevisionFileInput[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const entry of body.files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { ok: false, error: "invalid_files" };
    const record = entry as Record<string, unknown>;
    const checked = checkPath(record.path);
    if (!checked.ok) return { ok: false, error: checked.reason === "protected" ? "protected_path" : "invalid_path" };
    if (seen.has(checked.path)) return { ok: false, error: "duplicate_path" };
    seen.add(checked.path);
    const content = record.contentBase64;
    if (content === null) {
      files.push({ path: checked.path, contentBase64: null });
      continue;
    }
    if (typeof content !== "string") return { ok: false, error: "invalid_content" };
    const size = decodedSize(content);
    if (size === null) return { ok: false, error: "invalid_content" };
    totalBytes += size;
    if (totalBytes > MAX_REVISION_BYTES) return { ok: false, error: "files_too_large" };
    files.push({ path: checked.path, contentBase64: content });
  }
  return { ok: true, value: { customerId, workspaceId, identity, baseCommit: baseCommit.toLowerCase(), files } };
}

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
    signal: AbortSignal.timeout(30_000),
  });
}

async function jsonReply<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ ok: true; status: number; value: T } | { ok: false; status: number }> {
  try {
    const response = await github(token, path, init);
    if (!response.ok) return { ok: false, status: response.status };
    const value = (await response.json().catch(() => null)) as T | null;
    if (value === null) return { ok: false, status: response.status };
    return { ok: true, status: response.status, value };
  } catch (error) {
    console.error("[site-revision] GitHub request failed", path, error instanceof Error ? error.message : "unknown");
    return { ok: false, status: 0 };
  }
}

async function revisionSite(database: D1Database, customerId: string, workspaceId: string): Promise<{ id: string; code_repo: string } | null> {
  const row = await first<{ id: string; code_repo: string }>(
    database
      .prepare(
        `SELECT s.id AS id, TRIM(s.code_repo) AS code_repo
           FROM sites s
           JOIN site_agents a ON a.site_id = s.id
          WHERE s.customer_id = ?1
            AND COALESCE(NULLIF(TRIM(a.workspace_id), ''), s.id) = ?2
            AND s.code_repo IS NOT NULL AND TRIM(s.code_repo) != ''
          ORDER BY s.created_at DESC, s.id DESC
          LIMIT 1`,
      )
      .bind(customerId, workspaceId),
  );
  return row && row.code_repo ? row : null;
}

type GitEntry = { path: string; mode: string; type: "blob"; sha: string | null };

/**
 * Write the given changed files over `baseCommit` and point `review/<identity>` at the commit.
 *
 * Idempotent for the same identity + content (same tree and parent); a branch that already holds
 * other content for the same identity is force-updated to the new commit.
 */
export async function createSiteRevision(database: D1Database, input: ParsedRevisionRequest): Promise<CreateRevisionResult> {
  const site = await revisionSite(database, input.customerId, input.workspaceId);
  if (!site) return { ok: false, status: 404, error: "no_site_repository" };
  const token = await setting("GITHUB_CODE_TOKEN");
  if (!token) return { ok: false, status: 500, error: "github_not_configured" };
  const repo = site.code_repo;
  const refName = `${REVIEW_PREFIX}${input.identity}`;
  const encodedRef = encodeURIComponent(refName);

  const base = await jsonReply<{ tree?: { sha?: string } }>(token, `/repos/${repo}/git/commits/${input.baseCommit}`);
  if (!base.ok) {
    if (base.status === 404) return { ok: false, status: 422, error: "base_commit_not_found" };
    return { ok: false, status: 502, error: "github_failed" };
  }
  const baseTree = base.value.tree?.sha;
  if (!baseTree) return { ok: false, status: 502, error: "github_failed" };

  const entries: GitEntry[] = [];
  for (const file of input.files) {
    if (file.contentBase64 === null) {
      entries.push({ path: file.path, mode: "100644", type: "blob", sha: null });
      continue;
    }
    const blob = await jsonReply<{ sha?: string }>(token, `/repos/${repo}/git/blobs`, {
      method: "POST",
      body: { content: file.contentBase64, encoding: "base64" },
    });
    if (!blob.ok || !blob.value.sha) {
      console.error("[site-revision] blob could not be written", site.id, file.path, blob.ok ? "no sha" : blob.status);
      return { ok: false, status: 502, error: "github_failed" };
    }
    entries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.value.sha });
  }

  let treeSha = baseTree;
  if (entries.length) {
    const tree = await jsonReply<{ sha?: string }>(token, `/repos/${repo}/git/trees`, {
      method: "POST",
      body: { base_tree: baseTree, tree: entries },
    });
    if (!tree.ok || !tree.value.sha) {
      console.error("[site-revision] tree could not be written", site.id, tree.ok ? "no sha" : tree.status);
      return { ok: false, status: 502, error: "github_failed" };
    }
    treeSha = tree.value.sha;
  }

  let existingSha: string | null = null;
  const existing = await jsonReply<{ object?: { sha?: string } }>(token, `/repos/${repo}/git/ref/heads/${encodedRef}`);
  if (existing.ok) {
    existingSha = existing.value.object?.sha ?? null;
    if (existingSha) {
      const commit = await jsonReply<{ tree?: { sha?: string }; parents?: { sha?: string }[] }>(
        token,
        `/repos/${repo}/git/commits/${existingSha}`,
      );
      if (commit.ok) {
        const sameTree = commit.value.tree?.sha === treeSha;
        const sameParent = commit.value.parents?.[0]?.sha?.toLowerCase() === input.baseCommit;
        if (sameTree && sameParent) return { ok: true, ref: refName, commit: existingSha };
      } else if (commit.status !== 404) {
        console.error("[site-revision] existing review commit could not be read", site.id, commit.status);
        return { ok: false, status: 502, error: "github_failed" };
      }
    }
  } else if (existing.status !== 404) {
    console.error("[site-revision] review ref could not be read", site.id, existing.status);
    return { ok: false, status: 502, error: "github_failed" };
  }

  const committed = await jsonReply<{ sha?: string }>(token, `/repos/${repo}/git/commits`, {
    method: "POST",
    body: {
      message: `Workspace revision ${input.identity}\n\nBase ${input.baseCommit}.`,
      tree: treeSha,
      parents: [input.baseCommit],
    },
  });
  if (!committed.ok || !committed.value.sha) {
    console.error("[site-revision] commit could not be written", site.id, committed.ok ? "no sha" : committed.status);
    return { ok: false, status: 502, error: "github_failed" };
  }
  const commitSha = committed.value.sha;

  if (existingSha) {
    const updated = await github(token, `/repos/${repo}/git/refs/heads/${encodedRef}`, {
      method: "PATCH",
      body: { sha: commitSha, force: true },
    }).catch(() => null);
    if (!updated || !updated.ok) {
      console.error("[site-revision] review ref could not be updated", site.id, updated?.status ?? "network");
      return { ok: false, status: 502, error: "github_failed" };
    }
    return { ok: true, ref: refName, commit: commitSha };
  }

  let created: Response | null = null;
  try {
    created = await github(token, `/repos/${repo}/git/refs`, {
      method: "POST",
      body: { ref: `refs/heads/${refName}`, sha: commitSha },
    });
  } catch (error) {
    console.error("[site-revision] review ref creation failed", site.id, error instanceof Error ? error.message : "unknown");
    return { ok: false, status: 502, error: "github_failed" };
  }
  if (created.ok) return { ok: true, ref: refName, commit: commitSha };

  if (created.status === 422) {
    /* Another request created the branch between the read and the create. If it holds this same
       revision, it is the same answer; otherwise this write is the newer content and wins. */
    const racedRef = await jsonReply<{ object?: { sha?: string } }>(token, `/repos/${repo}/git/ref/heads/${encodedRef}`);
    const racedSha = racedRef.ok ? racedRef.value.object?.sha ?? null : null;
    if (racedSha) {
      const racedCommit = await jsonReply<{ tree?: { sha?: string }; parents?: { sha?: string }[] }>(
        token,
        `/repos/${repo}/git/commits/${racedSha}`,
      );
      if (racedCommit.ok && racedCommit.value.tree?.sha === treeSha && racedCommit.value.parents?.[0]?.sha?.toLowerCase() === input.baseCommit) {
        return { ok: true, ref: refName, commit: racedSha };
      }
      const forced = await github(token, `/repos/${repo}/git/refs/heads/${encodedRef}`, {
        method: "PATCH",
        body: { sha: commitSha, force: true },
      }).catch(() => null);
      if (forced?.ok) return { ok: true, ref: refName, commit: commitSha };
    }
  }
  console.error("[site-revision] review ref could not be created", site.id, created.status);
  return { ok: false, status: 502, error: "github_failed" };
}

function objectOf(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Identities whose review was published or discarded, grouped by the site repository they belong to. */
async function disposedIdentities(database: D1Database): Promise<Map<string, Set<string>>> {
  const byRepo = new Map<string, Set<string>>();
  const add = (repo: string, identity: unknown): void => {
    if (typeof identity !== "string" || !identity.trim() || !repo.trim()) return;
    const set = byRepo.get(repo.trim()) ?? new Set<string>();
    set.add(identity.trim());
    byRepo.set(repo.trim(), set);
  };
  const proposals = await database
    .prepare(
      `SELECT TRIM(s.code_repo) AS repo, p.preview_json AS preview_json, p.staged_revision AS staged_revision
         FROM code_proposals p
         JOIN sites s ON s.id = p.site_id
        WHERE p.status IN ('released', 'withdrawn')
          AND s.code_repo IS NOT NULL AND TRIM(s.code_repo) != ''`,
    )
    .all<{ repo: string; preview_json: string | null; staged_revision: string | null }>();
  for (const row of proposals.results ?? []) {
    add(row.repo, row.staged_revision);
    const stored = objectOf(row.preview_json);
    const revision = stored?.revision;
    if (revision && typeof revision === "object" && !Array.isArray(revision)) {
      add(row.repo, (revision as Record<string, unknown>).identity);
    }
  }
  const reviews = await database
    .prepare(
      `SELECT TRIM(s.code_repo) AS repo, r.source_json AS source_json
         FROM site_reviews r
         JOIN sites s ON s.id = r.site_id
        WHERE r.status IN ('published', 'superseded')
          AND s.code_repo IS NOT NULL AND TRIM(s.code_repo) != ''`,
    )
    .all<{ repo: string; source_json: string | null }>();
  for (const row of reviews.results ?? []) {
    add(row.repo, objectOf(row.source_json)?.identity);
  }
  return byRepo;
}

/**
 * Delete `review/<identity>` branches that no preview needs any more.
 *
 * A branch goes when its identity was published or discarded (a terminal code proposal or site
 * review record) or when its commit is more than 14 days old. Runs from the Worker's scheduled
 * sweep; failures are logged and counted, never thrown at the cron.
 */
export async function sweepReviewBranches(
  database: D1Database,
  options: { now?: number; token?: string } = {},
): Promise<ReviewSweepResult> {
  const now = options.now ?? Date.now();
  const token = options.token ?? (await setting("GITHUB_CODE_TOKEN")) ?? "";
  const result: ReviewSweepResult = { repos: 0, branches: 0, deleted: 0, failed: 0 };
  if (!token) return result;

  let repos: string[] = [];
  try {
    const rows = await database
      .prepare(
        "SELECT DISTINCT TRIM(code_repo) AS repo FROM sites WHERE code_repo IS NOT NULL AND TRIM(code_repo) != ''",
      )
      .all<{ repo: string }>();
    repos = (rows.results ?? []).map((row) => row.repo).filter(Boolean);
  } catch (error) {
    console.error("[site-revision] repositories could not be listed for cleanup", error instanceof Error ? error.message : error);
    return result;
  }
  let disposed: Map<string, Set<string>>;
  try {
    disposed = await disposedIdentities(database);
  } catch (error) {
    console.error("[site-revision] disposed review identities could not be read", error instanceof Error ? error.message : error);
    disposed = new Map();
  }

  for (const repo of repos) {
    result.repos++;
    try {
      const listed = await github(token, `/repos/${repo}/git/matching-refs/heads/review`);
      if (!listed.ok) {
        result.failed++;
        console.error("[site-revision] review refs could not be listed", repo, listed.status);
        continue;
      }
      const body = (await listed.json().catch(() => [])) as unknown;
      const entries = Array.isArray(body) ? (body as Array<{ ref?: unknown; object?: { sha?: unknown } }>) : [];
      for (const entry of entries) {
        const name = typeof entry.ref === "string" ? entry.ref : "";
        if (!name.startsWith("refs/heads/review/")) continue;
        const identity = name.slice("refs/heads/review/".length);
        if (!identity) continue;
        result.branches++;
        let remove = disposed.get(repo)?.has(identity) ?? false;
        if (!remove) {
          const sha = typeof entry.object?.sha === "string" ? entry.object.sha : "";
          if (sha) {
            const commit = await jsonReply<{ committer?: { date?: unknown }; author?: { date?: unknown } }>(
              token,
              `/repos/${repo}/git/commits/${sha}`,
            );
            if (commit.ok) {
              const commitBody = commit.value;
              const date =
                typeof commitBody.committer?.date === "string"
                  ? commitBody.committer.date
                  : typeof commitBody.author?.date === "string"
                    ? commitBody.author.date
                    : "";
              const at = Date.parse(date);
              if (Number.isFinite(at) && at < now - REVIEW_MAX_AGE_MS) remove = true;
            } else {
              console.error("[site-revision] review branch commit could not be read", repo, identity, commit.status);
            }
          }
        }
        if (!remove) continue;
        const removed = await github(token, `/repos/${repo}/git/refs/heads/${encodeURIComponent(`review/${identity}`)}`, {
          method: "DELETE",
        }).catch(() => null);
        if (removed?.ok) result.deleted++;
        else {
          result.failed++;
          console.error("[site-revision] review branch could not be deleted", repo, identity, removed?.status ?? "network");
        }
      }
    } catch (error) {
      result.failed++;
      console.error("[site-revision] sweep failed for repository", repo, error instanceof Error ? error.message : error);
    }
  }
  return result;
}
