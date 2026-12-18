/**
 * One owner press = one publish grant for one tenant and one commit.
 *
 * A grant is single use, lasts at most ten minutes, and names the exact commit the owner approved.
 * The dashboard records the press here, hands the signed-for wire shape to the sandbox through the
 * coordinator, and records what came back (commit, time, result, published URL). The sandbox's
 * gateway gates Wix `manage.wix.com`, the Wix source-upload S3 host and git push on the grant;
 * without a live grant it attaches no publish credential and refuses every publish route.
 */
import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import { setting } from "./env";
import { readSiteAgent } from "./site-agent-api";

export const PUBLISH_GRANT_MAX_TTL_MS = 10 * 60_000;
export const PUBLISH_GRANT_DEFAULT_TTL_MS = PUBLISH_GRANT_MAX_TTL_MS;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export type PublishGrantStatus = "issued" | "consumed" | "succeeded" | "failed" | "expired";

export type PublishGrant = {
  id: string;
  tenant: string;
  siteId: string;
  proposalId: string | null;
  reviewId: string | null;
  releaseId: string | null;
  commit: string;
  dryRun: boolean;
  expiresAt: string;
  status: PublishGrantStatus;
  consumedAt: string | null;
  createdAt: string;
  createdBy: string | null;
  resultDetail?: string | null;
  resultUrl?: string | null;
  resultCommit?: string | null;
  previewId?: string | null;
  previewUrl?: string | null;
  finishedAt?: string | null;
};

/** The exact non-secret wire contract the sandbox receives. */
export type PublishGrantWire = {
  id: string;
  tenant: string;
  commit: string;
  expiresAt: string;
  dryRun: boolean;
};

export type IssuePublishGrantInput = {
  tenant: string;
  siteId: string;
  commit: string;
  proposalId?: string | null;
  reviewId?: string | null;
  releaseId?: string | null;
  createdBy?: string | null;
  dryRun?: boolean;
  ttlMs?: number;
  nowMs?: number;
};

type Row = {
  id: string;
  customer_id: string;
  site_id: string;
  proposal_id: string | null;
  review_id: string | null;
  release_id: string | null;
  commit_sha: string;
  dry_run: number;
  status: PublishGrantStatus;
  expires_at: string;
  consumed_at: string | null;
  created_by: string | null;
  created_at: string;
  result_detail?: string | null;
  result_url?: string | null;
  result_commit?: string | null;
  result_preview_id?: string | null;
  result_preview_url?: string | null;
  finished_at?: string | null;
};

function show(row: Row): PublishGrant {
  return {
    id: row.id,
    tenant: row.customer_id,
    siteId: row.site_id,
    proposalId: row.proposal_id,
    reviewId: row.review_id,
    releaseId: row.release_id,
    commit: row.commit_sha,
    dryRun: row.dry_run === 1,
    expiresAt: row.expires_at,
    status: row.status,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    resultDetail: row.result_detail ?? null,
    resultUrl: row.result_url ?? null,
    resultCommit: row.result_commit ?? null,
    previewId: row.result_preview_id ?? null,
    previewUrl: row.result_preview_url ?? null,
    finishedAt: row.finished_at ?? null,
  };
}

export function publishGrantWire(grant: PublishGrant): PublishGrantWire {
  return { id: grant.id, tenant: grant.tenant, commit: grant.commit, expiresAt: grant.expiresAt, dryRun: grant.dryRun };
}

/** Validate the wire shape the sandbox/coordinator accept. */
export function parsePublishGrantWire(raw: unknown, nowMs: number = Date.now()): { ok: true; value: PublishGrantWire } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "invalid_grant" };
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const tenant = typeof record.tenant === "string" ? record.tenant.trim() : "";
  const commit = typeof record.commit === "string" ? record.commit.trim() : "";
  const expiresAt = typeof record.expiresAt === "string" ? record.expiresAt.trim() : "";
  const dryRun = record.dryRun === true;
  if (!id || id.length > 128) return { ok: false, error: "invalid_grant_id" };
  if (!tenant || tenant.length > 128) return { ok: false, error: "invalid_tenant" };
  if (!COMMIT.test(commit)) return { ok: false, error: "invalid_commit" };
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return { ok: false, error: "expired_grant" };
  if (expiresMs - nowMs > PUBLISH_GRANT_MAX_TTL_MS + 30_000) return { ok: false, error: "grant_too_long" };
  return { ok: true, value: { id, tenant, commit, expiresAt: new Date(expiresMs).toISOString(), dryRun } };
}

/** Record a new grant. TTL is clamped to ten minutes; commit must be a full sha. */
export async function issuePublishGrant(database: D1Database, input: IssuePublishGrantInput): Promise<PublishGrant> {
  const commit = input.commit.trim();
  if (!COMMIT.test(commit)) throw new Error("a publish grant names one full commit sha");
  if (!input.tenant.trim()) throw new Error("a publish grant belongs to one tenant");
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = Math.max(1_000, Math.min(PUBLISH_GRANT_MAX_TTL_MS, input.ttlMs ?? PUBLISH_GRANT_DEFAULT_TTL_MS));
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  const id = crypto.randomUUID();
  await database
    .prepare(
      `INSERT INTO publish_grants
         (id, customer_id, site_id, proposal_id, review_id, release_id, commit_sha, dry_run, status, expires_at, created_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'issued', ?9, ?10, ?11)`,
    )
    .bind(
      id,
      input.tenant,
      input.siteId,
      input.proposalId ?? null,
      input.reviewId ?? null,
      input.releaseId ?? null,
      commit,
      input.dryRun ? 1 : 0,
      expiresAt,
      input.createdBy ?? null,
      createdAt,
    )
    .run();
  return {
    id,
    tenant: input.tenant,
    siteId: input.siteId,
    proposalId: input.proposalId ?? null,
    reviewId: input.reviewId ?? null,
    releaseId: input.releaseId ?? null,
    commit,
    dryRun: Boolean(input.dryRun),
    expiresAt,
    status: "issued",
    consumedAt: null,
    createdAt,
    createdBy: input.createdBy ?? null,
  };
}

export async function readPublishGrant(database: D1Database, id: string): Promise<PublishGrant | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM publish_grants WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

/** Record one grant's terminal result from the container publish. */
export async function recordPublishGrantResult(
  database: D1Database,
  input: {
    id: string;
    ok: boolean;
    detail?: string | null;
    url?: string | null;
    commit?: string | null;
    consumedAt?: string | null;
    finishedAt?: string | null;
    previewId?: string | null;
    previewUrl?: string | null;
  },
): Promise<PublishGrant | null> {
  const existing = await readPublishGrant(database, input.id);
  if (!existing) return null;
  const stamp = input.finishedAt ?? nowIso();
  const status: PublishGrantStatus = input.ok ? "succeeded" : "failed";
  await database
    .prepare(
      `UPDATE publish_grants
          SET status = ?2, consumed_at = COALESCE(consumed_at, ?3), result_state = ?4,
              result_detail = ?5, result_url = ?6, result_commit = ?7, finished_at = ?8,
              result_preview_id = COALESCE(?9, result_preview_id),
              result_preview_url = COALESCE(?10, result_preview_url)
        WHERE id = ?1`,
    )
    .bind(
      input.id,
      status,
      input.consumedAt ?? (input.ok ? stamp : existing.consumedAt),
      status,
      input.detail?.slice(0, 600) ?? null,
      input.url ?? null,
      input.commit ?? existing.commit,
      stamp,
      input.previewId ?? null,
      input.previewUrl ?? null,
    )
    .run();
  return readPublishGrant(database, input.id);
}

export const PUBLISH_RESULT_GRACE_MS = 30 * 60_000;
export const PUBLISH_RESULT_MISSING_DETAIL = "no result";
/** A failure after the commit reached main: the source is restored, but the live result is unknown. */
export const PUBLISH_RESULT_PUSHED_ROLLBACK_DETAIL =
  "The rollback commit was pushed, so the source restored, not live: the container never reported the result.";

type StaleRelease = {
  id: string;
  repo: string;
  sha: string | null;
  kind: string | null;
  state: string;
  review_id: string | null;
};

/** Whether the release's commit is what main now points at (the container pushed it). */
async function pushedToMain(release: Pick<StaleRelease, "repo" | "sha">): Promise<boolean | null> {
  if (!release.sha || !release.repo) return null;
  const token = await setting("GITHUB_CODE_TOKEN");
  if (!token) return null;
  try {
    const response = await fetch(`https://api.github.com/repos/${release.repo}/git/ref/heads/main`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "WeAreHeadless/1.0",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { object?: { sha?: string } };
    const head = body.object?.sha ?? "";
    return head ? head === release.sha : null;
  } catch {
    return null;
  }
}

/** Find the grant that was issued for one release (a release has at most one live publish grant). */
export async function grantForRelease(database: D1Database, releaseId: string): Promise<PublishGrant | null> {
  const row = await first<Row>(
    database
      .prepare("SELECT * FROM publish_grants WHERE release_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(releaseId),
  );
  return row ? show(row) : null;
}

/**
 * The dashboard's minute sweep: a grant whose expiry is more than thirty minutes past and that
 * has no reported result is failed, and any release row still running for it is settled the same
 * way. If the commit already reached main, the sentence says the source restored, not live rather
 * than pretending nothing happened. The linked publish operation and claimed review are settled
 * too, so the site is not left busy forever.
 */
export async function sweepStalePublishGrants(
  database: D1Database,
  nowMs: number = Date.now(),
): Promise<{ grants: number; releases: number }> {
  const cutoff = new Date(nowMs - PUBLISH_RESULT_GRACE_MS).toISOString();
  const now = new Date(nowMs).toISOString();
  const rows = await all<Row>(
    database
      .prepare(
        "SELECT * FROM publish_grants WHERE status IN ('issued','consumed') AND finished_at IS NULL AND expires_at <= ?1",
      )
      .bind(cutoff),
  );
  let grants = 0;
  let releases = 0;
  for (const row of rows) {
    let detail = PUBLISH_RESULT_MISSING_DETAIL;
    let release: StaleRelease | null = null;
    if (row.release_id) {
      release =
        (await first<StaleRelease>(
          database
            .prepare("SELECT id, repo, sha, kind, state, review_id FROM site_releases WHERE id = ?1")
            .bind(row.release_id),
        )) ?? null;
      if (release && release.state !== "succeeded" && release.state !== "failed") {
        const pushed = await pushedToMain(release);
        if (pushed === true) {
          detail =
            release.kind === "rollback"
              ? PUBLISH_RESULT_PUSHED_ROLLBACK_DETAIL
              : "The release commit was pushed, but the live result was not confirmed: no result.";
        }
      }
    }
    const changed = await database
      .prepare(
        `UPDATE publish_grants
            SET status = 'failed', result_state = 'failed', result_detail = ?3, finished_at = ?4
          WHERE id = ?1 AND status IN ('issued','consumed') AND finished_at IS NULL AND expires_at <= ?2`,
      )
      .bind(row.id, cutoff, detail, now)
      .run();
    if ((changed.meta?.changes ?? 0) > 0) grants += 1;
    if (release) {
      const releaseChanged = await database
        .prepare(
          `UPDATE site_releases
              SET state = 'failed', detail = ?2, finished_at = ?3
            WHERE id = ?1 AND state IN ('dispatched','running')`,
        )
        .bind(release.id, detail, now)
        .run();
      const changedReleases = releaseChanged.meta?.changes ?? 0;
      releases += changedReleases;
      if (changedReleases > 0) {
        const operation = await first<{ id: string }>(
          database.prepare("SELECT id FROM publish_operations WHERE release_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(release.id),
        );
        if (operation) {
          await database
            .prepare("UPDATE publish_operations SET status = 'failed', error = ?2, finished_at = COALESCE(finished_at, ?3) WHERE id = ?1 AND status IN ('queued','running')")
            .bind(operation.id, detail, now)
            .run();
        }
        if (release.review_id) {
          await database
            .prepare("UPDATE site_reviews SET status = 'failed', finished_at = COALESCE(finished_at, ?2), error = ?3 WHERE id = ?1 AND status = 'publishing'")
            .bind(release.review_id, now, detail)
            .run();
        }
      }
    }
  }
  return { grants, releases };
}

/**
 * Whether this site publishes through its tenant workspace container (Wix-hosted workspace).
 *
 * The switch is the tenant's active sealed Wix CLI API key, the hosting credential the container
 * publish uses: a Wix site with a workspace and that credential publishes in the container; a
 * legacy Wix site without one keeps the repository workflow until the cut-over removes it.
 */
export async function isWixWorkspaceSite(
  database: D1Database,
  site: { id: string; provider: string; customer_id: string },
): Promise<boolean> {
  if (site.provider !== "wix") return false;
  try {
    const agent = await readSiteAgent(database, site.id);
    if (!agent) return false;
    const credential = await first<{ customer_id: string }>(
      database
        .prepare(
          "SELECT customer_id FROM tenant_credentials WHERE customer_id = ?1 AND provider = 'wix' AND kind = 'cli_api_key' AND status = 'active' AND secret_sealed != ''",
        )
        .bind(site.customer_id),
    );
    return Boolean(credential);
  } catch {
    return false;
  }
}

/** The tenant's non-secret Wix app id, from the site connection config. */
export async function readWixAppId(database: D1Database, siteId: string): Promise<string> {
  const row = await first<{ config_json: string | null }>(
    database.prepare("SELECT config_json FROM site_connections WHERE site_id = ?1").bind(siteId),
  );
  if (!row?.config_json) return "";
  try {
    const parsed = JSON.parse(row.config_json) as Record<string, unknown>;
    return typeof parsed.appId === "string" ? parsed.appId.trim() : "";
  } catch {
    return "";
  }
}

/** A site's hosting, with the provider-derived default for callers holding an older row shape. */
export function siteHosting(site: { provider: string; hosting?: string | null }): "platform" | "wix" | "worker" {
  // Rows written before migration 0059 (or fixtures that omit hosting) keep their provider meaning.
  if (site.provider === "wix" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "wix";
  if (site.provider === "worker" && (site.hosting === null || site.hosting === undefined || site.hosting === "platform")) return "worker";
  if (site.hosting === "platform" || site.hosting === "wix" || site.hosting === "worker") return site.hosting;
  return site.provider === "wix" ? "wix" : "platform";
}

/**
 * Whether this platform site publishes through its tenant workspace container.
 *
 * A platform site has no publish credential of its own: the container builds the granted commit,
 * packs the front and uploads the artifact to the dashboard, which holds the sites credential and
 * installs it on that site only. It needs its workspace row; a platform site without one cannot
 * release or roll back and is refused before any write or dispatch.
 */
export async function isPlatformWorkspaceSite(
  database: D1Database,
  site: { id: string; provider: string; hosting?: string | null },
): Promise<boolean> {
  if (siteHosting(site) !== "platform") return false;
  try {
    return Boolean(await readSiteAgent(database, site.id));
  } catch {
    return false;
  }
}

/** The non-secret identifiers a worker-hosted site publishes with, from its connection config. */
export type WorkerSiteConfig = {
  workerScript: string;
  cloudflareAccountId: string;
  d1DatabaseId: string;
};

export const WORKER_SCRIPT_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const CLOUDFLARE_ACCOUNT_RE = /^[0-9a-f]{32}$/i;
export const D1_DATABASE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read the worker-hosting identifiers from `site_connections.config_json` (non-secret only). */
export async function readWorkerSiteConfig(database: D1Database, siteId: string): Promise<WorkerSiteConfig> {
  const row = await first<{ config_json: string | null }>(
    database.prepare("SELECT config_json FROM site_connections WHERE site_id = ?1").bind(siteId),
  );
  if (!row?.config_json) return { workerScript: "", cloudflareAccountId: "", d1DatabaseId: "" };
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(row.config_json) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { workerScript: "", cloudflareAccountId: "", d1DatabaseId: "" };
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return { workerScript: "", cloudflareAccountId: "", d1DatabaseId: "" };
  }
  const pick = (key: string): string => (typeof parsed[key] === "string" ? (parsed[key] as string).trim() : "");
  return {
    workerScript: pick("workerScript"),
    cloudflareAccountId: pick("cloudflareAccountId") || pick("cloudflareAccountID"),
    d1DatabaseId: pick("d1DatabaseId") || pick("d1DatabaseID"),
  };
}

/** The refusal sentence when a worker site's publish identifiers are incomplete or malformed. */
export function workerConfigProblem(config: WorkerSiteConfig): string | null {
  if (!WORKER_SCRIPT_RE.test(config.workerScript)) {
    return "The site's Worker script name is not configured, so the gateway cannot confine the publish. Add workerScript to the site connection config.";
  }
  if (!CLOUDFLARE_ACCOUNT_RE.test(config.cloudflareAccountId)) {
    return "The site's Cloudflare account id is not configured, so the gateway cannot confine the publish. Add cloudflareAccountId to the site connection config.";
  }
  if (config.d1DatabaseId && !D1_DATABASE_ID_RE.test(config.d1DatabaseId)) {
    return "The site's D1 database id is not valid. Check d1DatabaseId in the site connection config.";
  }
  return null;
}

/** Whether this worker site publishes through its tenant workspace container. */
export async function isWorkerWorkspaceSite(
  database: D1Database,
  site: { id: string; provider: string; hosting?: string | null },
): Promise<boolean> {
  if (siteHosting(site) !== "worker") return false;
  try {
    return Boolean(await readSiteAgent(database, site.id));
  } catch {
    return false;
  }
}

/** One switch for every site that publishes in its tenant container (platform, Wix or worker). */
export async function isContainerPublishSite(
  database: D1Database,
  site: { id: string; provider: string; customer_id: string; hosting?: string | null },
): Promise<boolean> {
  const hosting = siteHosting(site);
  if (hosting === "wix") return isWixWorkspaceSite(database, site);
  if (hosting === "worker") return isWorkerWorkspaceSite(database, site);
  return isPlatformWorkspaceSite(database, site);
}
