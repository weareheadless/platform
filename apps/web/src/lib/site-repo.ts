/**
 * A platform site's own repository and workspace row.
 *
 * Every site = one repo + one container. A platform site's front lives in
 * `weareheadless/<siteId>-site` (private), created from the platform repository's `front/` source:
 * the template is the commit the site's installed front was built from when that provenance is
 * known in the platform repository, otherwise the current default branch's `front/`. Creation is
 * idempotent: an existing repository with `main` is left alone; an empty repository is populated
 * once. The workspace row is minted once and reused; its bearer is sealed by `saveSiteAgent` and
 * never returned by this module.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cloudflare, r2BindingStore, siteFront } from "@platform/sites";

import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { requireSetting, setting } from "./env";
import { readSiteAgent, saveSiteAgent } from "./site-agent-api";

const API = "https://api.github.com";
const GRAPHQL = "https://api.github.com/graphql";
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const TREE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FRONT_VERSION = /^[0-9a-f]{12}$/;
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;
const DEFAULT_OWNER = "weareheadless";
const DEFAULT_REF = "main";
const DEFAULT_WORKSPACE_BASE_URL = "https://workspace.weareheadless.com/v1/workspace";

export class SiteRepoError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "SiteRepoError";
  }
}

type RepoTarget = { id: string; customer_id: string; name?: string | null; provider?: string; hosting?: string | null; code_repo?: string | null };

type TemplateTreeEntry = { path: string; mode: string; type: string; sha: string };

export type FrontTemplate = {
  basis: "installed-front" | "default";
  platformRepo: string;
  /** The platform-repository commit whose `front/` subtree is copied. */
  commit: string;
  tree: string;
  frontTree: string;
  entries: TemplateTreeEntry[];
};

export type RepoCreateResult = {
  repository: string;
  created: boolean;
  populated: boolean;
  templateBasis: FrontTemplate["basis"];
  templateCommit: string;
};

export type WorkspaceRowResult = {
  workspaceId: string;
  created: boolean;
  baseUrl: string;
};

export type PlatformWorkspaceResult = {
  siteId: string;
  repository: string;
  repoCreated: boolean;
  repoPopulated: boolean;
  templateBasis: FrontTemplate["basis"];
  templateCommit: string;
  workspaceId: string;
  workspaceCreated: boolean;
};

function hostingOf(site: Pick<RepoTarget, "provider" | "hosting">): string {
  if (site.provider === "wix" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "wix";
  if (site.provider === "worker" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "worker";
  if (site.hosting === "platform" || site.hosting === "wix" || site.hosting === "worker") return site.hosting;
  return site.provider === "wix" ? "wix" : "platform";
}

export function siteRepoName(siteId: string, owner = DEFAULT_OWNER): string {
  if (!SITE_ID.test(siteId)) throw new SiteRepoError("invalid_site_id");
  if (!/^[A-Za-z0-9_.-]+$/.test(owner)) throw new SiteRepoError("invalid_repo_owner");
  return `${owner}/${siteId}-site`;
}

async function github(token: string, path: string, init: { method?: string; body?: unknown; accept?: string } = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: init.accept ?? "application/vnd.github+json",
      "user-agent": "WeAreHeadless/1.0",
      "x-github-api-version": "2022-11-28",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(30_000),
  });
}

async function jsonOf<T>(response: Response, code: string): Promise<T> {
  if (!response.ok) throw new SiteRepoError(code);
  try {
    return (await response.json()) as T;
  } catch {
    throw new SiteRepoError(code);
  }
}

/**
 * The source revision an existing site's installed front came from, when the dashboard can read it
 * and it names the platform repository. Best effort: no Worker, no bucket or no provenance means
 * `null`, and the caller uses the current default front.
 */
async function installedFrontSource(platformRepo: string, siteId: string): Promise<{ sha: string; tree: string } | null> {
  if (!siteId || !SITE_ID.test(siteId)) return null;
  try {
    const { env } = await getCloudflareContext({ async: true });
    const releases = (env as unknown as { SITE_RELEASES?: Parameters<typeof r2BindingStore>[0] }).SITE_RELEASES;
    if (!releases) return null;
    const cf = cloudflare({
      accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"),
      apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN"),
    });
    const version = await siteFront(cf, siteId);
    if (!version || !FRONT_VERSION.test(version)) return null;
    const bytes = await r2BindingStore(releases).get(`fronts/${version}/manifest.json`);
    if (!bytes) return null;
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as { source?: { repo?: unknown; sha?: unknown; tree?: unknown } };
    const source = manifest.source;
    if (!source || source.repo !== platformRepo) return null;
    if (typeof source.sha !== "string" || !COMMIT.test(source.sha)) return null;
    if (typeof source.tree !== "string" || !TREE.test(source.tree)) return null;
    return { sha: source.sha, tree: source.tree };
  } catch {
    return null;
  }
}

async function platformCommitTree(token: string, platformRepo: string, sha: string): Promise<string> {
  const response = await github(token, `/repos/${platformRepo}/git/commits/${sha}`);
  const body = await jsonOf<{ tree?: { sha?: string } }>(response, "platform_commit_unreadable");
  const tree = body.tree?.sha ?? "";
  if (!TREE.test(tree)) throw new SiteRepoError("platform_commit_unreadable");
  return tree;
}

/**
 * Resolve the platform repository's `front/` template tree.
 *
 * If the site's installed front names the platform repository at a commit it still has, that
 * commit is the template; otherwise the current default branch head is. The front subtree is
 * copied as the new repository's root.
 */
export async function resolveFrontTemplate(platformRepo: string, siteId?: string): Promise<FrontTemplate> {
  if (!REPO.test(platformRepo)) throw new SiteRepoError("platform_repo_not_configured");
  const token = await requireSetting("GITHUB_CODE_TOKEN");
  let basis: FrontTemplate["basis"] = "default";
  let commit = "";
  let tree = "";
  let frontTree = "";

  const readFrontTree = async (rootTree: string): Promise<string | null> => {
    const listed = await github(token, `/repos/${platformRepo}/git/trees/${rootTree}`);
    if (!listed.ok) return null;
    const body = (await listed.json().catch(() => null)) as { tree?: Array<{ path?: string; type?: string; sha?: string }> } | null;
    const front = body?.tree?.find((entry) => entry.path === "front" && entry.type === "tree");
    return front && typeof front.sha === "string" && TREE.test(front.sha) ? front.sha : null;
  };

  if (siteId) {
    const installed = await installedFrontSource(platformRepo, siteId);
    if (installed) {
      try {
        const commitTree = await platformCommitTree(token, platformRepo, installed.sha);
        if (commitTree === installed.tree) {
          const found = await readFrontTree(installed.tree);
          if (found) {
            basis = "installed-front";
            commit = installed.sha;
            tree = installed.tree;
            frontTree = found;
          }
        }
      } catch {
        // A commit the platform repository no longer has is not a template: fall back to default.
      }
    }
  }

  if (!frontTree) {
    const ref = ((await setting("GITHUB_PLATFORM_REF")) ?? "").trim() || DEFAULT_REF;
    const refResponse = await github(token, `/repos/${platformRepo}/git/ref/heads/${encodeURIComponent(ref)}`);
    const refBody = await jsonOf<{ object?: { sha?: string } }>(refResponse, "platform_ref_unreadable");
    const sha = refBody.object?.sha ?? "";
    if (!COMMIT.test(sha)) throw new SiteRepoError("platform_ref_unreadable");
    const commitTree = await platformCommitTree(token, platformRepo, sha);
    const found = await readFrontTree(commitTree);
    if (!found) throw new SiteRepoError("front_template_missing");
    commit = sha;
    tree = commitTree;
    frontTree = found;
  }

  const listed = await github(token, `/repos/${platformRepo}/git/trees/${frontTree}?recursive=1`);
  const body = await jsonOf<{ truncated?: boolean; tree?: Array<{ path?: string; mode?: string; type?: string; sha?: string }> }>(
    listed,
    "front_template_unreadable",
  );
  if (body.truncated === true) throw new SiteRepoError("front_template_too_large");
  const entries: TemplateTreeEntry[] = [];
  for (const entry of body.tree ?? []) {
    if (!entry.path || entry.type !== "blob" || typeof entry.sha !== "string") continue;
    if (!entry.mode || !["100644", "100755", "120000"].includes(entry.mode)) {
      throw new SiteRepoError("front_template_unsupported_entry");
    }
    if (entry.path.startsWith("/") || entry.path.split("/").includes("..")) throw new SiteRepoError("front_template_unreadable");
    entries.push({ path: entry.path.replace(/^front\//, ""), mode: entry.mode, type: "blob", sha: entry.sha });
  }
  if (!entries.some((entry) => entry.path === "package.json")) throw new SiteRepoError("front_template_missing");
  return { basis, platformRepo, commit, tree, frontTree, entries };
}

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function splitRepo(repository: string): { owner: string; name: string } {
  const [owner, name] = repository.split("/");
  if (!owner || !name) throw new SiteRepoError("invalid_repository");
  return { owner, name };
}

/** Create a private empty repository when it does not exist; an existing one is returned as-is. */
async function ensureEmptyRepo(token: string, repository: string, description: string): Promise<{ created: boolean }> {
  const { owner, name } = splitRepo(repository);
  const existing = await github(token, `/repos/${repository}`);
  if (existing.ok) return { created: false };
  if (existing.status !== 404) throw new SiteRepoError("repo_unreadable");
  const body = { name, private: true, auto_init: false, description };
  let response = await github(token, `/orgs/${owner}/repos`, { method: "POST", body });
  if (response.status === 404) {
    response = await github(token, "/user/repos", { method: "POST", body });
  }
  if (response.status === 422) {
    // Raced with another creator: an existing repository is the same outcome.
    const again = await github(token, `/repos/${repository}`);
    if (again.ok) return { created: false };
    throw new SiteRepoError("repo_create_refused");
  }
  if (!response.ok) throw new SiteRepoError("repo_create_refused");
  return { created: true };
}

/** Read one template blob from the platform repository as base64 for a commit addition. */
async function readTemplateBlob(
  token: string,
  template: FrontTemplate,
  entry: TemplateTreeEntry,
): Promise<{ path: string; contents: string }> {
  const source = await github(token, `/repos/${template.platformRepo}/git/blobs/${entry.sha}`, {
    accept: "application/vnd.github.raw",
  });
  if (!source.ok) throw new SiteRepoError("template_blob_unreadable");
  const bytes = new Uint8Array(await source.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { path: entry.path, contents: btoa(binary) };
}

/**
 * GitHub's Git Data API refuses blobs, trees and refs on a repository with no commits ("Git
 * Repository is empty", 409), and one-by-one blob creation hits GitHub's secondary rate limit
 * for a front of hundreds of files. A one-file Contents API commit gives the repository its first
 * commit and main branch; `populateRepo` then writes the whole template in one GraphQL commit.
 */
async function initializeEmptyRepo(token: string, repository: string): Promise<string> {
  const response = await github(token, `/repos/${repository}/contents/.wh-initialize`, {
    method: "PUT",
    body: {
      message: "Initialize site front repository",
      content: btoa("initializing\n"),
      branch: "main",
    },
  });
  const body = await jsonOf<{ commit?: { sha?: string } }>(response, "repo_init_refused");
  const sha = body.commit?.sha ?? "";
  if (!COMMIT.test(sha)) throw new SiteRepoError("repo_init_refused");
  return sha;
}

const CREATE_COMMIT_ON_BRANCH = `mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}`;

async function populateRepo(token: string, targetRepo: string, template: FrontTemplate, headOid: string): Promise<void> {
  const additions = await mapLimit(template.entries, 8, (entry) => readTemplateBlob(token, template, entry));
  const message = `Initialize site front from ${template.platformRepo}@${template.commit.slice(0, 12)}`;
  const response = await fetch(GRAPHQL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "WeAreHeadless/1.0",
    },
    body: JSON.stringify({
      query: CREATE_COMMIT_ON_BRANCH,
      variables: {
        input: {
          branch: { repositoryNameWithOwner: targetRepo, branchName: "main" },
          expectedHeadOid: headOid,
          message: { headline: message },
          fileChanges: {
            additions,
            deletions: [{ path: ".wh-initialize" }],
          },
        },
      },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new SiteRepoError("commit_create_refused");
  const body = (await response.json().catch(() => null)) as {
    data?: { createCommitOnBranch?: { commit?: { oid?: string } } };
    errors?: unknown;
  } | null;
  const oid = body?.data?.createCommitOnBranch?.commit?.oid ?? "";
  if (!COMMIT.test(oid) || (Array.isArray(body?.errors) && body.errors.length > 0)) {
    throw new SiteRepoError("commit_create_refused");
  }
  // Keep the repository's default branch aligned with the ref the container clones. Best effort:
  // a failure here does not change the source that was written.
  await github(token, `/repos/${targetRepo}`, { method: "PATCH", body: { default_branch: "main" } }).catch(() => undefined);
}

/** The repository a platform site's code lives in, under the configured owner. */
export async function siteRepository(siteId: string): Promise<string> {
  const owner = ((await setting("SITE_REPO_OWNER")) ?? "").trim() || DEFAULT_OWNER;
  return siteRepoName(siteId, owner);
}

/**
 * Archive a deleted site's platform repository, `owner/<siteId>-site`, with the token that made
 * it. Only that name is touched: a repository the site merely pointed at is not the platform's.
 * Answers `archived`, or `absent` when there is no such repository.
 */
export async function archiveSiteRepo(siteId: string): Promise<"archived" | "absent"> {
  const repository = await siteRepository(siteId);
  const token = await requireSetting("GITHUB_CODE_TOKEN");
  const answer = await github(token, `/repos/${repository}`, { method: "PATCH", body: { archived: true } });
  if (answer.status === 404) return "absent";
  if (!answer.ok) throw new SiteRepoError(`repo_archive_refused_${answer.status}`);
  return "archived";
}

/**
 * Ensure `owner/<siteId>-site` exists with the front template in its `main` branch. Idempotent:
 * an existing non-empty repository is not rewritten; an existing empty repository is populated.
 */
export async function ensureSiteRepo(site: Pick<RepoTarget, "id" | "name">): Promise<RepoCreateResult> {
  const repository = await siteRepository(site.id);
  const platformRepo = ((await setting("GITHUB_PLATFORM_REPO")) ?? "").trim();
  if (!platformRepo) throw new SiteRepoError("platform_repo_not_configured");
  const token = await requireSetting("GITHUB_CODE_TOKEN");

  const { created } = await ensureEmptyRepo(
    token,
    repository,
    `Front source for the ${site.name?.trim() || site.id} site`,
  );

  const ref = await github(token, `/repos/${repository}/git/ref/heads/main`);
  if (ref.ok) {
    const existing = (await ref.json().catch(() => null)) as { object?: { sha?: string } } | null;
    if (existing?.object?.sha) {
      return {
        repository,
        created,
        populated: false,
        templateBasis: "default",
        templateCommit: "",
      };
    }
  } else if (ref.status !== 404 && ref.status !== 409) {
    // GitHub answers 409 ("Git Repository is empty") for a freshly created repo's ref.
    throw new SiteRepoError("repo_unreadable");
  }

  const headOid = await initializeEmptyRepo(token, repository);
  const template = await resolveFrontTemplate(platformRepo, site.id);
  await populateRepo(token, repository, template, headOid);
  return {
    repository,
    created,
    populated: true,
    templateBasis: template.basis,
    templateCommit: template.commit,
  };
}

/** Mint and seal the site's workspace bearer once; an existing row is kept untouched. */
export async function ensureSiteWorkspace(database: D1Database, site: Pick<RepoTarget, "id">): Promise<WorkspaceRowResult> {
  const existing = await readSiteAgent(database, site.id).catch(() => null);
  const configured = ((await setting("WORKSPACE_BASE_URL")) ?? "").trim();
  const baseUrl = configured || DEFAULT_WORKSPACE_BASE_URL;
  if (!/^https?:\/\//.test(baseUrl)) throw new SiteRepoError("workspace_base_url_invalid");
  if (existing) {
    return { workspaceId: existing.workspaceId?.trim() || site.id, created: false, baseUrl: existing.baseUrl };
  }
  // A row that exists but cannot be opened is still a row: never rotate a bearer the workspace
  // may already know; the owner or an operator repairs it through the site-agent route.
  const row = await first<{ workspace_id: string | null; base_url: string }>(
    database.prepare("SELECT workspace_id, base_url FROM site_agents WHERE site_id = ?1").bind(site.id),
  );
  if (row) {
    return { workspaceId: row.workspace_id?.trim() || site.id, created: false, baseUrl: row.base_url.replace(/\/+$/, "") };
  }
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  await saveSiteAgent(database, {
    siteId: site.id,
    workspaceId: site.id,
    baseUrl,
    token,
  });
  return { workspaceId: site.id, created: true, baseUrl };
}

/** Ensure the repository and workspace row, and record the repository on the site. */
export async function ensurePlatformWorkspace(database: D1Database, site: RepoTarget): Promise<PlatformWorkspaceResult> {
  if (hostingOf(site) !== "platform") throw new SiteRepoError("not_a_platform_site");
  const repo = await ensureSiteRepo(site);
  await database
    .prepare("UPDATE sites SET code_repo = ?2, updated_at = ?3 WHERE id = ?1")
    .bind(site.id, repo.repository, nowIso())
    .run();
  const workspace = await ensureSiteWorkspace(database, site);
  return {
    siteId: site.id,
    repository: repo.repository,
    repoCreated: repo.created,
    repoPopulated: repo.populated,
    templateBasis: repo.templateBasis,
    templateCommit: repo.templateCommit,
    workspaceId: workspace.workspaceId,
    workspaceCreated: workspace.created,
  };
}

/** Read the site row fields these operations need. */
export async function readWorkspaceSite(database: D1Database, siteId: string): Promise<RepoTarget | null> {
  return first<RepoTarget>(
    database
      .prepare("SELECT id, customer_id, name, provider, hosting, code_repo FROM sites WHERE id = ?1")
      .bind(siteId),
  );
}
