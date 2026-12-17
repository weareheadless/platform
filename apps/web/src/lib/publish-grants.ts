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
import { first, nowIso } from "./db";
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
              result_detail = ?5, result_url = ?6, result_commit = ?7, finished_at = ?8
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
    )
    .run();
  return readPublishGrant(database, input.id);
}

/**
 * Whether this site publishes through its tenant workspace container (Wix-hosted workspace).
 *
 * The switch is the tenant's sealed Wix CLI session, the hosting credential the container publish
 * uses: a Wix site with a workspace and that credential publishes in the container; a legacy Wix
 * site without one keeps the repository workflow until the cut-over removes it.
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
          "SELECT customer_id FROM tenant_credentials WHERE customer_id = ?1 AND provider = 'wix' AND kind = 'cli_session' AND status = 'active' AND secret_sealed != ''",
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
