/**
 * The owner's durable actions on an Editorial post, from the platform feed.
 *
 * Editorial is reached exactly the way content jobs reach it today: the Worker reads
 * `EDITORIAL_URL` and `EDITORIAL_TOKEN` with `setting()` and calls its `/v1/posts/...` routes
 * with the app bearer token. No new public endpoint and no second scheduler.
 *
 * Three things are deliberate:
 * - One action press is one row in `editorial_actions` with a stable command id. A duplicate
 *   press or a retried request finds the row and never repeats the external call.
 * - A call whose answer was lost becomes `uncertain` and is settled only by reading the post
 *   back; it is never replayed. A definite refusal is `failed` with a code the card explains.
 * - Native Editorial approval calls Editorial's `/approve` route and reads the post back before
 *   and after; the platform never trusts the acknowledgement alone. A content-job approval uses
 *   the existing content-job approval hash and queue dispatch, not a second delivery path.
 *   Published content is still a fact only a receipt or the collector records.
 */
import { setting } from "./env";
import type { D1Database } from "./d1";
import { first, all } from "./db";
import type { Item } from "./content";
import { readContentJobMapping } from "./content-job-mapping";
import { approveContentJobArtifact, dispatchContentJob, type ContentJobSend } from "./content-jobs";
import {
  editorialActionCommandId,
  editorialFeedAction,
  type EditorialActionKind,
  type EditorialApprovalRow,
  type EditorialDismissalRow,
  type EditorialNotice,
  editorialNotice,
} from "./editorial-feed";

const DEFAULT_TIMEOUT_MS = 15_000;
/** A command left `sending` by a dead request is treated as uncertain after this long. */
export const EDITORIAL_SENDING_STALE_MS = 30_000;

export type EditorialSettings = { baseUrl: string; token: string };

export type EditorialPostArtifact = {
  locale: string;
  revision: number | null;
  status: string;
  hash: string;
};

export type EditorialPostSnapshot = {
  id: string;
  tenant: string;
  state: string;
  locales: string[];
  /** Whether brief.policy.publish is set: approving publishes rather than moving to ready. */
  publish: boolean;
  artifacts: Record<string, EditorialPostArtifact>;
  /** Editorial's recorded approval; `hashes` names the exact artifacts it approved. */
  approval: {
    hashes: Record<string, string>;
    approvedAt: string;
    approvedBy: string;
    reference: string;
  };
  error: string;
};

export type EditorialRead =
  | { state: "ok"; post: EditorialPostSnapshot }
  | { state: "not_found" }
  | { state: "auth"; detail?: string }
  | { state: "not_configured" }
  | { state: "unavailable"; detail?: string }
  | { state: "failed"; status: number; detail?: string };

export type EditorialWrite =
  | { state: "ok"; post: EditorialPostSnapshot | null }
  | { state: "not_found" }
  | { state: "auth"; detail?: string }
  | { state: "not_configured" }
  | { state: "refused"; status: number; detail?: string }
  | { state: "uncertain" };

/** The calls the owner actions use. Approval is Editorial's for native posts, existing job path otherwise. */
export interface EditorialActionClient {
  readPost(postId: string): Promise<EditorialRead>;
  retry(postId: string, reason: string): Promise<EditorialWrite>;
  cancel(postId: string, reason: string): Promise<EditorialWrite>;
  approve(postId: string, reference: string): Promise<EditorialWrite>;
}

type Attempt = { state: "response"; status: number; body: unknown } | { state: "timeout" } | { state: "unreachable"; detail: string };

function safe(value: unknown, max = 300): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function isTimeout(error: unknown): boolean {
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : "";
  return name === "TimeoutError" || name === "AbortError";
}

function refusalText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as { error?: unknown; detail?: unknown };
  return safe(typeof record.error === "string" ? record.error : record.detail, 300);
}

function artifactOf(value: unknown, fallbackLocale = ""): EditorialPostArtifact | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const locale = typeof record.locale === "string" && record.locale.trim() ? record.locale.trim().toLowerCase() : fallbackLocale.trim().toLowerCase();
  const hash = typeof record.content_hash === "string"
    ? record.content_hash.trim()
    : typeof record.hash === "string"
      ? record.hash.trim()
      : "";
  const revision = Number(record.revision);
  return {
    locale,
    revision: Number.isFinite(revision) && revision > 0 ? Math.trunc(revision) : null,
    status: typeof record.status === "string" ? record.status : "",
    hash,
  };
}

function snapshotOf(body: unknown): EditorialPostSnapshot | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : "";
  const tenant = typeof record.tenant === "string" ? record.tenant : "";
  const state = typeof record.state === "string" ? record.state : "";
  if (!id || !tenant || !state) return null;
  const artifacts: Record<string, EditorialPostArtifact> = {};
  const rawArtifacts = record.artifacts;
  if (Array.isArray(rawArtifacts)) {
    for (const entry of rawArtifacts) {
      const artifact = artifactOf(entry);
      if (!artifact || !artifact.locale) continue;
      artifacts[artifact.locale.toLowerCase()] = artifact;
    }
  } else if (rawArtifacts && typeof rawArtifacts === "object") {
    for (const [key, entry] of Object.entries(rawArtifacts as Record<string, unknown>)) {
      const artifact = artifactOf(entry, key);
      if (!artifact) continue;
      artifacts[artifact.locale.toLowerCase()] = artifact;
    }
  }
  const brief = record.brief && typeof record.brief === "object" ? (record.brief as Record<string, unknown>) : null;
  const policy = brief?.policy && typeof brief.policy === "object" ? (brief.policy as Record<string, unknown>) : null;
  const locales = Array.isArray(brief?.locales)
    ? brief.locales.filter((value): value is string => typeof value === "string")
    : Object.values(artifacts).map((artifact) => artifact.locale);
  const rawApproval = record.approval && typeof record.approval === "object" ? (record.approval as Record<string, unknown>) : null;
  const approvalHashes: Record<string, string> = {};
  const rawHashes = rawApproval?.hashes && typeof rawApproval.hashes === "object"
    ? (rawApproval.hashes as Record<string, unknown>)
    : null;
  if (rawHashes) {
    for (const [locale, value] of Object.entries(rawHashes)) {
      if (typeof value !== "string" || !value.trim()) continue;
      approvalHashes[locale.trim().toLowerCase()] = value.trim();
    }
  }
  return {
    id,
    tenant,
    state,
    locales,
    publish: policy?.publish === true,
    artifacts,
    approval: {
      hashes: approvalHashes,
      approvedAt: typeof rawApproval?.approved_at === "string" ? rawApproval.approved_at : "",
      approvedBy: typeof rawApproval?.approved_by === "string" ? rawApproval.approved_by : "",
      reference: typeof rawApproval?.reference === "string" ? rawApproval.reference : "",
    },
    error: safe(record.error, 500),
  };
}

export class HttpEditorialActionClient implements EditorialActionClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: {
      settings: () => Promise<EditorialSettings | null>;
      fetch?: typeof fetch;
      timeoutMs?: number;
    },
  ) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async readPost(postId: string): Promise<EditorialRead> {
    const settings = await this.options.settings();
    if (!settings) return { state: "not_configured" };
    if (!postId) return { state: "not_found" };
    const attempt = await this.call(settings, `/v1/posts/${encodeURIComponent(postId)}`, { method: "GET" });
    if (attempt.state !== "response") {
      return { state: "unavailable", detail: attempt.state === "timeout" ? "Editorial timed out." : attempt.detail };
    }
    const { status, body } = attempt;
    if (status === 404) return { state: "not_found" };
    if (status === 401 || status === 403) return { state: "auth", detail: refusalText(body) };
    if (status < 200 || status > 299) return { state: "unavailable", detail: refusalText(body) || `Editorial returned ${status}.` };
    const post = snapshotOf(body);
    if (!post) return { state: "unavailable", detail: "Editorial answered with a post the platform could not read." };
    return { state: "ok", post };
  }

  retry(postId: string, reason: string): Promise<EditorialWrite> {
    return this.write(postId, "retry", { reason });
  }

  cancel(postId: string, reason: string): Promise<EditorialWrite> {
    return this.write(postId, "cancel", { reason });
  }

  approve(postId: string, reference: string): Promise<EditorialWrite> {
    return this.write(postId, "approve", { reference });
  }

  private async write(
    postId: string,
    action: "retry" | "cancel" | "approve",
    body: { reason: string } | { reference: string },
  ): Promise<EditorialWrite> {
    const settings = await this.options.settings();
    if (!settings) return { state: "not_configured" };
    if (!postId) return { state: "not_found" };
    const attempt = await this.call(settings, `/v1/posts/${encodeURIComponent(postId)}/${action}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (attempt.state === "timeout") return { state: "uncertain" };
    if (attempt.state === "unreachable") return { state: "uncertain" };
    const { status, body: responseBody } = attempt;
    if (status === 404) return { state: "not_found" };
    if (status === 401 || status === 403) return { state: "auth", detail: refusalText(responseBody) };
    if (status >= 500) return { state: "uncertain" };
    if (status < 200 || status > 299) return { state: "refused", status, detail: refusalText(responseBody) };
    const post = snapshotOf(responseBody);
    return post ? { state: "ok", post } : { state: "uncertain" };
  }

  private async call(
    settings: EditorialSettings,
    path: string,
    init: { method: "GET" | "POST"; body?: string },
  ): Promise<Attempt> {
    const url = `${settings.baseUrl.replace(/\/$/, "")}${path}`;
    try {
      const response = await this.fetchImpl(url, {
        method: init.method,
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "application/json",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
        body: init.body,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        cache: "no-store",
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      return { state: "response", status: response.status, body };
    } catch (error) {
      if (isTimeout(error)) return { state: "timeout" };
      return { state: "unreachable", detail: safe((error as Error)?.message, 300) || "Editorial could not be reached." };
    }
  }
}

/** Production wiring: the same `EDITORIAL_URL` and `EDITORIAL_TOKEN` content jobs already use. */
export function productionEditorialActionClient(): EditorialActionClient {
  return new HttpEditorialActionClient({
    settings: async () => {
      const baseUrl = (await setting("EDITORIAL_URL"))?.replace(/\/$/, "") ?? "";
      const token = (await setting("EDITORIAL_TOKEN")) ?? "";
      return baseUrl && token ? { baseUrl, token } : null;
    },
  });
}

// --- The durable command --------------------------------------------------------------------

type ActionRow = {
  id: string;
  customer_id: string;
  site_id: string;
  item_id: string;
  action: EditorialActionKind;
  tenant: string;
  post_id: string;
  expected_hash: string | null;
  expected_revision: number | null;
  locale: string;
  reason: string | null;
  actor: string;
  status: "sending" | "succeeded" | "failed" | "uncertain";
  result_code: string | null;
  result_detail: string | null;
  result_state: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

type ItemActionRow = {
  id: string;
  customerId: string;
  customerKey: string;
  kind: string;
  state: string;
  reason: string | null;
  locale: string | null;
  happenedAt: string | null;
  source: string;
  sourceRef: string;
  contentHash: string | null;
  contentRevision: number | null;
  contentPublish: number | null;
  jobPostId: string | null;
  jobId: string | null;
  jobArtifactHash: string | null;
  jobApprovalHash: string | null;
  jobOutcome: string | null;
  jobAssessment: string | null;
  jobReasonCode: string | null;
};

export type ContentJobTarget = {
  jobId: string;
  runId: string;
  artifactHash: string | null;
  approvalHash: string | null;
  outcome: string;
  assessment: string | null;
  reasonCode: string | null;
  delivery: string;
};

export type EditorialActionInput = {
  commandId?: string;
  customerId: string;
  siteId: string;
  itemId: string;
  action: EditorialActionKind;
  reason?: string;
  expectedHash?: string | null;
  expectedRevision?: number | null;
  actor: string;
  nowMs?: number;
};

export type EditorialActionOutcome = {
  ok: boolean;
  code: string;
  status: "succeeded" | "failed" | "uncertain" | "sending";
  itemId: string;
  commandId: string | null;
  resultState?: string | null;
  notice: EditorialNotice;
};

export type EditorialActionDeps = {
  editorial: EditorialActionClient;
  /** The Worker queue, when this call has one (production passes `await contentJobQueue()`). */
  contentJobSend?: ContentJobSend | null;
};

function outcomeOf(row: ActionRow, itemId: string): EditorialActionOutcome {
  const code =
    row.status === "succeeded"
      ? row.result_code ?? "approved"
      : row.status === "uncertain"
        ? "uncertain"
        : row.result_code ?? "editorial_refused";
  return {
    ok: row.status === "succeeded",
    code,
    status: row.status,
    itemId: row.item_id || itemId,
    commandId: row.id,
    resultState: row.result_state,
    notice: editorialNotice(code, row.result_state),
  };
}

function failedOutcome(
  code: string,
  itemId: string,
  commandId: string | null = null,
  status: EditorialActionOutcome["status"] = "failed",
  state: string | null = null,
): EditorialActionOutcome {
  return { ok: false, code, status, itemId, commandId, resultState: state, notice: editorialNotice(code, state) };
}

function iso(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

async function readSiteTenant(database: D1Database, customerId: string, siteId: string): Promise<string | null> {
  const site = await first<{ id: string }>(
    database.prepare("SELECT id FROM sites WHERE id = ?1 AND customer_id = ?2").bind(siteId, customerId),
  );
  if (!site) return null;
  const connection = await first<{ editorialTenant: string | null }>(
    database
      .prepare(
        `SELECT editorial_tenant AS editorialTenant
           FROM site_connections
          WHERE site_id = ?1 AND status != 'revoked'
          LIMIT 1`,
      )
      .bind(siteId),
  );
  const override = connection?.editorialTenant?.trim() ?? "";
  if (override) return override;
  const bindings = await all<{ value: string }>(
    database
      .prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'editorial_tenant' ORDER BY value")
      .bind(customerId),
  );
  if (bindings.length === 0) return "";
  if (bindings.length > 1) return null;
  return bindings[0]!.value.trim();
}

type ResolvedTarget =
  | {
      ok: true;
      item: ItemActionRow;
      itemForAction: Item;
      postId: string;
      tenant: string;
      contentJob?: ContentJobTarget;
    }
  | { ok: false; code: string };

async function resolveTarget(
  database: D1Database,
  customerId: string,
  siteId: string,
  itemId: string,
): Promise<ResolvedTarget> {
  const item = await first<ItemActionRow>(
    database
      .prepare(
        `SELECT i.id, i.customer_id AS customerId, i.customer_key AS customerKey, i.kind, i.state,
                i.reason, i.locale, i.happened_at AS happenedAt, i.source, i.source_ref AS sourceRef,
                i.content_hash AS contentHash, i.content_revision AS contentRevision,
                i.content_publish AS contentPublish,
                r.editorial_post_id AS jobPostId, r.job_id AS jobId,
                r.artifact_hash AS jobArtifactHash, r.approval_hash AS jobApprovalHash,
                r.outcome AS jobOutcome, r.assessment AS jobAssessment, r.reason_code AS jobReasonCode
           FROM items i
           LEFT JOIN content_job_runs r ON (i.source = 'platform:content-job' AND r.id = i.source_ref)
          WHERE i.id = ?1 AND i.customer_id = ?2`,
      )
      .bind(itemId, customerId),
  );
  if (!item) return { ok: false, code: "wrong_customer" };

  // The site must belong to this customer as well. A wrong site is refused before any write.
  const siteTenant = await readSiteTenant(database, customerId, siteId);
  if (siteTenant === null) return { ok: false, code: "wrong_site" };

  let postId = "";
  let tenant = "";
  let contentJob: ContentJobTarget | undefined;
  if (item.source.startsWith("editorial:")) {
    postId = item.sourceRef;
    const prefix = "editorial_tenant:";
    tenant = item.customerKey.startsWith(prefix) ? item.customerKey.slice(prefix.length).trim() : "";
  } else if (item.source === "platform:content-job") {
    if (!item.jobId) return { ok: false, code: "wrong_customer" };
    const job = await first<{ destinationRef: string; delivery: string }>(
      database
        .prepare(
          `SELECT j.destination_ref AS destinationRef, j.delivery
             FROM content_jobs j
            WHERE j.id = ?1 AND j.customer_id = ?2`,
        )
        .bind(item.jobId, customerId),
    );
    if (!job) return { ok: false, code: "wrong_customer" };
    const mapping = await readContentJobMapping(database, customerId, job.destinationRef);
    if (mapping.state !== "ok") return { ok: false, code: "site_not_mapped" };
    postId = item.jobPostId ?? "";
    tenant = mapping.mapping.editorialTenant;
    contentJob = {
      jobId: item.jobId,
      runId: item.sourceRef,
      artifactHash: item.jobArtifactHash,
      approvalHash: item.jobApprovalHash,
      outcome: item.jobOutcome ?? "",
      assessment: item.jobAssessment,
      reasonCode: item.jobReasonCode,
      delivery: job.delivery,
    };
  } else {
    return { ok: false, code: "invalid_action" };
  }
  if (!postId || !tenant) return { ok: false, code: "invalid_action" };
  if (!siteTenant) return { ok: false, code: "site_not_mapped" };
  if (siteTenant !== tenant) return { ok: false, code: "wrong_site" };

  const itemForAction: Item = {
    id: item.id,
    customerId: item.customerId,
    customerName: null,
    laneId: item.kind === "article" ? "articles" : "social",
    kind: item.kind,
    state: item.state,
    title: null,
    body: null,
    mediaUrl: null,
    mediaKind: null,
    linkUrl: null,
    linkStatus: null,
    linkLocation: null,
    actionUrl: null,
    reason: item.reason,
    channel: null,
    locale: item.locale,
    happenedAt: item.happenedAt,
    notes: [],
    source: item.source,
    sourceRef: item.sourceRef,
    contentHash: item.contentHash,
    contentRevision: item.contentRevision,
    contentPublish: item.contentPublish == null ? null : item.contentPublish === 1,
    editorialPostId: item.jobPostId,
    jobApprovalHash: item.jobApprovalHash,
  };
  return { ok: true, item, itemForAction, postId, tenant, ...(contentJob ? { contentJob } : {}) };
}

function targetArtifact(post: EditorialPostSnapshot, locale: string | null, strict = false): EditorialPostArtifact | null {
  const keys = Object.keys(post.artifacts);
  if (!keys.length) return null;
  const wanted = (locale ?? post.locales[0] ?? "").trim().toLowerCase();
  if (wanted && post.artifacts[wanted]) return post.artifacts[wanted]!;
  if (strict && wanted) return null;
  const firstLocale = post.locales[0]?.toLowerCase() ?? "";
  if (firstLocale && post.artifacts[firstLocale]) return post.artifacts[firstLocale]!;
  return post.artifacts[keys.sort()[0]!]!;
}

const ACTIVE_STATES = new Set(["queued", "planning", "researching", "drafting", "verifying", "translating", "correcting", "publishing"]);
const NON_REPLAYABLE_FAILURES = new Set(["approval_hash_mismatch", "approval_not_applied", "approved_publish_failed"]);

async function updateSendingOrUncertain(
  database: D1Database,
  rowId: string,
  fields: {
    status: "succeeded" | "failed" | "uncertain";
    code: string | null;
    detail?: string | null;
    state?: string | null;
    finished: boolean;
    nowMs: number;
  },
): Promise<void> {
  const now = iso(fields.nowMs);
  await database
    .prepare(
      `UPDATE editorial_actions
          SET status = ?2, result_code = ?3, result_detail = ?4, result_state = ?5,
              updated_at = ?6, finished_at = CASE WHEN ?7 = 1 THEN ?6 ELSE finished_at END
        WHERE id = ?1 AND status IN ('sending','uncertain')`,
    )
    .bind(
      rowId,
      fields.status,
      fields.code,
      fields.detail ? fields.detail.slice(0, 500) : null,
      fields.state ?? null,
      now,
      fields.finished ? 1 : 0,
    )
    .run();
}

async function settleRow(
  database: D1Database,
  row: ActionRow,
  status: "succeeded" | "failed",
  code: string,
  detail: string | null,
  state: string | null,
  nowMs: number,
  itemId: string,
): Promise<EditorialActionOutcome> {
  await updateSendingOrUncertain(database, row.id, { status, code, detail, state, finished: true, nowMs });
  const stored = await readAction(database, row.id);
  return stored ? outcomeOf(stored, itemId) : failedOutcome(code, itemId, row.id);
}

async function markUncertain(database: D1Database, row: ActionRow, detail: string | null, nowMs: number): Promise<void> {
  await updateSendingOrUncertain(database, row.id, {
    status: "uncertain",
    code: "uncertain",
    detail,
    state: null,
    finished: false,
    nowMs,
  });
}

async function readAction(database: D1Database, id: string): Promise<ActionRow | null> {
  return first<ActionRow>(database.prepare("SELECT * FROM editorial_actions WHERE id = ?1").bind(id));
}

async function finishRead(database: D1Database, row: ActionRow, itemId: string, nowMs: number): Promise<EditorialActionOutcome> {
  const fresh = await readAction(database, row.id);
  return fresh ? outcomeOf(fresh, itemId) : failedOutcome("editorial_refused", itemId, row.id);
}

async function reconcileFromReadback(
  database: D1Database,
  row: ActionRow,
  deps: EditorialActionDeps,
  nowMs: number,
): Promise<EditorialActionOutcome> {
  if (row.action === "approve" && row.expected_hash) {
    const item = await first<{ source: string }>(
      database.prepare("SELECT source FROM items WHERE id = ?1").bind(row.item_id),
    );
    if (item?.source === "platform:content-job") {
      // A content-job approval is settled through its own run and queue, never through Editorial.
      return finishRead(database, row, row.item_id, nowMs);
    }
  }
  const read = await deps.editorial.readPost(row.post_id);
  if (read.state !== "ok") {
    // No usable readback: leave the command waiting. An uncertain write is never replayed,
    // even when the read itself failed for authentication or availability.
    return finishRead(database, row, row.item_id, nowMs);
  }
  const post = read.post;
  if (post.tenant !== row.tenant) {
    return settleRow(database, row, "failed", "wrong_site", null, null, nowMs, row.item_id);
  }

  if (row.action === "approve") {
    return settleReadbackApproval(database, row, post, nowMs);
  }

  if (row.action === "retry") {
    if (post.state === "cancelled" || post.state === "published" || post.state === "ready" || post.state === "awaiting_approval") {
      return settleRow(database, row, "failed", "not_held", null, post.state, nowMs, row.item_id);
    }
    if (post.state !== "held" && post.state !== "failed") {
      return settleRow(database, row, "succeeded", "retry_sent", null, post.state, nowMs, row.item_id);
    }
    return finishRead(database, row, row.item_id, nowMs);
  }

  // cancel: Editorial cancels only non-terminal posts. A held or failed post is already terminal,
  // so the owner's dismissal is the platform's own record; cancelled is the Editor's own state.
  if (post.state === "cancelled") {
    return settleRow(database, row, "succeeded", "cancelled", null, post.state, nowMs, row.item_id);
  }
  if (post.state === "published") {
    return settleRow(database, row, "failed", "already_published", null, post.state, nowMs, row.item_id);
  }
  if (post.state === "held" || post.state === "failed") {
    return recordOwnerDismissal(database, row, post.state, nowMs);
  }
  return finishRead(database, row, row.item_id, nowMs);
}

type ApprovalRow = {
  id: string;
  actionId: string;
  artifactHash: string;
  artifactRevision: number | null;
  locale: string;
};

async function readApprovalForCommand(database: D1Database, row: ActionRow): Promise<ApprovalRow | null> {
  const byAction = await first<ApprovalRow>(
    database
      .prepare(
        `SELECT id, action_id AS actionId, artifact_hash AS artifactHash,
                artifact_revision AS artifactRevision, locale
           FROM editorial_approvals WHERE action_id = ?1 LIMIT 1`,
      )
      .bind(row.id),
  );
  if (byAction) return byAction;
  if (!row.expected_hash) return null;
  return first<ApprovalRow>(
    database
      .prepare(
        `SELECT id, action_id AS actionId, artifact_hash AS artifactHash,
                artifact_revision AS artifactRevision, locale
           FROM editorial_approvals
          WHERE tenant = ?1 AND post_id = ?2 AND artifact_hash = ?3
            AND (?4 = '' OR locale = ?4)
          ORDER BY CASE WHEN locale = ?4 THEN 0 ELSE 1 END
          LIMIT 1`,
      )
      .bind(row.tenant, row.post_id, row.expected_hash, row.locale),
  );
}

type ApprovalVerdict = "match" | "mismatch" | "missing";

function approvalVerdict(post: EditorialPostSnapshot, row: ActionRow): ApprovalVerdict {
  const expected = (row.expected_hash ?? "").trim();
  if (!expected) return "missing";
  const artifact = targetArtifact(post, row.locale || null, false);
  const locale = (row.locale || artifact?.locale || "").trim().toLowerCase();
  if (!locale) return Object.keys(post.approval.hashes).length > 0 ? "mismatch" : "missing";
  const recorded = post.approval.hashes[locale];
  if (recorded) return recorded === expected ? "match" : "mismatch";
  return Object.keys(post.approval.hashes).length > 0 ? "mismatch" : "missing";
}

async function insertApprovalRecord(
  database: D1Database,
  row: ActionRow,
  hash: string,
  revision: number | null,
  locale: string,
  nowMs: number,
): Promise<ApprovalRow | null> {
  const now = iso(nowMs);
  await database
    .prepare(
      `INSERT INTO editorial_approvals
         (id, action_id, customer_id, site_id, tenant, post_id, artifact_hash, artifact_revision, locale, actor, approved_at)
       VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT(tenant, post_id, locale, artifact_hash) DO NOTHING`,
    )
    .bind(
      row.id,
      row.customer_id,
      row.site_id,
      row.tenant,
      row.post_id,
      hash,
      revision,
      locale.trim().toLowerCase(),
      row.actor,
      now,
    )
    .run();
  return readApprovalForCommand(database, row);
}

async function recordOwnerDismissal(
  database: D1Database,
  row: ActionRow,
  state: string,
  nowMs: number,
): Promise<EditorialActionOutcome> {
  // Held and failed are terminal in Editorial: its /cancel is a no-op. The owner's dismissal is
  // the platform's own durable record, with its reason on this same command row.
  return settleRow(database, row, "succeeded", "dismissed_by_owner", null, state, nowMs, row.item_id);
}

async function settleReadbackApproval(
  database: D1Database,
  row: ActionRow,
  post: EditorialPostSnapshot,
  nowMs: number,
): Promise<EditorialActionOutcome> {
  const verdict = approvalVerdict(post, row);
  if (verdict === "mismatch") {
    // Editorial recorded a different artifact hash than the owner saw. Never call approve again.
    return settleRow(database, row, "failed", "approval_hash_mismatch", null, post.state, nowMs, row.item_id);
  }
  if (verdict === "missing") {
    if (post.state === "awaiting_approval") {
      if (row.status === "sending") await markUncertain(database, row, "approval is not visible on readback yet", nowMs);
      return finishRead(database, row, row.item_id, nowMs);
    }
    return settleRow(database, row, "failed", "approval_not_applied", null, post.state, nowMs, row.item_id);
  }
  const artifact = targetArtifact(post, row.locale || null, true);
  const locale = (artifact?.locale || row.locale || "").trim().toLowerCase() || artifact?.locale || "";
  const approval = await insertApprovalRecord(
    database,
    row,
    row.expected_hash ?? "",
    row.expected_revision ?? artifact?.revision ?? null,
    locale,
    nowMs,
  );
  if (post.state === "awaiting_approval") {
    return settleRow(database, row, "failed", "approval_not_applied", null, post.state, nowMs, row.item_id);
  }
  if (post.state === "failed") {
    return settleRow(database, row, "failed", "approved_publish_failed", post.error || null, post.state, nowMs, row.item_id);
  }
  const code = approval && approval.actionId !== row.id ? "already_approved" : "approved";
  return settleRow(database, row, "succeeded", code, null, post.state, nowMs, row.item_id);
}

async function executeContentJobApproval(
  database: D1Database,
  row: ActionRow,
  item: ItemActionRow,
  deps: EditorialActionDeps,
  nowMs: number,
): Promise<EditorialActionOutcome> {
  const expected = (row.expected_hash ?? "").trim();
  if (!expected) {
    return settleRow(database, row, "failed", "no_artifact_version", null, item.jobOutcome ?? null, nowMs, row.item_id);
  }
  if (!item.jobId) {
    return settleRow(database, row, "failed", "invalid_action", null, item.jobOutcome ?? null, nowMs, row.item_id);
  }
  const readRun = () =>
    first<{ artifactHash: string | null; approvalHash: string | null; outcome: string; assessment: string | null; reasonCode: string | null }>(
      database
        .prepare(
          `SELECT artifact_hash AS artifactHash, approval_hash AS approvalHash, outcome,
                  assessment, reason_code AS reasonCode
             FROM content_job_runs
            WHERE id = ?1 AND job_id = ?2`,
        )
        .bind(item.sourceRef, item.jobId),
    );
  let run = await readRun();
  if (!run) {
    return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
  }
  if (run.artifactHash !== expected) {
    return settleRow(database, row, "failed", "stale_artifact", null, run.outcome, nowMs, row.item_id);
  }
  if (run.approvalHash === expected && run.outcome !== "held") {
    const approval = await insertApprovalRecord(
      database,
      row,
      expected,
      row.expected_revision ?? item.contentRevision ?? null,
      row.locale,
      nowMs,
    );
    const code = approval && approval.actionId !== row.id ? "already_approved" : "approved";
    return settleRow(database, row, "succeeded", code, null, "approved_delivery", nowMs, row.item_id);
  }

  // Exactly the Jobs page's "Approve and deliver": record the platform's approval hash on the
  // execution, then hand that same execution to the existing content-job queue.
  const approved = await approveContentJobArtifact(database, row.customer_id, item.jobId, item.sourceRef, row.actor, nowMs);
  if ("error" in approved) {
    run = await readRun();
    if (run && run.artifactHash !== expected) {
      return settleRow(database, row, "failed", "stale_artifact", null, run.outcome, nowMs, row.item_id);
    }
    if (approved.error === "no_artifact") {
      return settleRow(database, row, "failed", "no_artifact_version", null, run?.outcome ?? null, nowMs, row.item_id);
    }
    if (approved.error === "job_not_found" || approved.error === "run_not_found") {
      return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
    }
    if (approved.error === "run_not_approvable" && run?.approvalHash === expected && run.outcome !== "held") {
      const approval = await insertApprovalRecord(
        database,
        row,
        expected,
        row.expected_revision ?? item.contentRevision ?? null,
        row.locale,
        nowMs,
      );
      const code = approval && approval.actionId !== row.id ? "already_approved" : "approved";
      return settleRow(database, row, "succeeded", code, null, "approved_delivery", nowMs, row.item_id);
    }
    return settleRow(database, row, "failed", "not_awaiting_approval", null, run?.outcome ?? null, nowMs, row.item_id);
  }

  const dispatched = await dispatchContentJob(database, approved.run, approved.leaseOwner, deps.contentJobSend ?? null, nowMs);
  const approval = await insertApprovalRecord(
    database,
    row,
    expected,
    row.expected_revision ?? item.contentRevision ?? null,
    row.locale,
    nowMs,
  );
  if (dispatched !== "queued") {
    return settleRow(database, row, "failed", "delivery_queue_unavailable", null, "queue_unavailable", nowMs, row.item_id);
  }
  const code = approval && approval.actionId !== row.id ? "already_approved" : "approved";
  return settleRow(database, row, "succeeded", code, null, "approved_delivery", nowMs, row.item_id);
}

async function executeFresh(
  database: D1Database,
  row: ActionRow,
  item: ItemActionRow,
  deps: EditorialActionDeps,
  nowMs: number,
): Promise<EditorialActionOutcome> {
  if (row.action === "approve" && item.source === "platform:content-job") {
    return executeContentJobApproval(database, row, item, deps, nowMs);
  }
  const read = await deps.editorial.readPost(row.post_id);
  if (read.state === "not_configured") {
    return settleRow(database, row, "failed", "editorial_not_configured", null, null, nowMs, row.item_id);
  }
  if (read.state === "not_found") {
    return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
  }
  if (read.state === "auth") {
    return settleRow(database, row, "failed", "editorial_auth", read.detail ?? null, null, nowMs, row.item_id);
  }
  if (read.state === "unavailable") {
    return settleRow(database, row, "failed", "editorial_unavailable", read.detail ?? null, null, nowMs, row.item_id);
  }
  if (read.state === "failed") {
    return settleRow(database, row, "failed", "editorial_unavailable", read.detail ?? null, null, nowMs, row.item_id);
  }
  const post = read.post;
  if (post.tenant !== row.tenant) {
    return settleRow(database, row, "failed", "wrong_site", null, null, nowMs, row.item_id);
  }

  if (row.action === "approve") {
    const artifact = targetArtifact(post, item.locale, true);
    if (!artifact || !artifact.hash) {
      return settleRow(database, row, "failed", "no_artifact_version", null, post.state, nowMs, row.item_id);
    }
    const expected = row.expected_hash ?? "";
    if (!expected || artifact.hash !== expected) {
      return settleRow(database, row, "failed", "stale_artifact", null, post.state, nowMs, row.item_id);
    }
    if (row.expected_revision != null && artifact.revision != null && row.expected_revision !== artifact.revision) {
      return settleRow(database, row, "failed", "stale_artifact", null, post.state, nowMs, row.item_id);
    }
    if (post.state === "ready" || post.state === "publishing" || post.state === "published" || post.state === "failed") {
      const verdict = approvalVerdict(post, row);
      if (verdict === "match") return settleReadbackApproval(database, row, post, nowMs);
      if (verdict === "mismatch") {
        return settleRow(database, row, "failed", "approval_hash_mismatch", null, post.state, nowMs, row.item_id);
      }
      if (post.state === "failed") {
        return settleRow(database, row, "failed", "not_awaiting_approval", null, post.state, nowMs, row.item_id);
      }
      return settleRow(
        database,
        row,
        "failed",
        post.state === "published" ? "already_published_approve" : "not_awaiting_approval",
        null,
        post.state,
        nowMs,
        row.item_id,
      );
    }
    if (post.state !== "awaiting_approval") {
      return settleRow(database, row, "failed", "not_awaiting_approval", null, post.state, nowMs, row.item_id);
    }

    // Editorial's approve route takes no expected hash: the pre-read above is the version gate.
    const write = await deps.editorial.approve(row.post_id, `platform-feed:${row.id}`);
    if (write.state === "uncertain") {
      await markUncertain(database, row, "approval response was lost", nowMs);
      const fresh = await readAction(database, row.id);
      return fresh ? reconcileFromReadback(database, fresh, deps, nowMs) : failedOutcome("uncertain", row.item_id, row.id, "uncertain");
    }
    if (write.state === "not_found") return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
    if (write.state === "auth") return settleRow(database, row, "failed", "editorial_auth", write.detail ?? null, null, nowMs, row.item_id);
    if (write.state === "not_configured") return settleRow(database, row, "failed", "editorial_not_configured", null, null, nowMs, row.item_id);
    if (write.state === "refused") {
      return settleRow(
        database,
        row,
        "failed",
        write.status === 409 || /not awaiting/i.test(write.detail ?? "") ? "not_awaiting_approval" : "editorial_refused",
        write.detail ?? null,
        post.state,
        nowMs,
        row.item_id,
      );
    }

    // Read the post again after the acknowledgement, before claiming any state.
    const after = await deps.editorial.readPost(row.post_id);
    if (after.state !== "ok") {
      await markUncertain(database, row, after.state === "unavailable" ? after.detail ?? null : `readback ${after.state}`, nowMs);
      const fresh = await readAction(database, row.id);
      return fresh ? reconcileFromReadback(database, fresh, deps, nowMs) : failedOutcome("uncertain", row.item_id, row.id, "uncertain");
    }
    if (after.post.tenant !== row.tenant) {
      return settleRow(database, row, "failed", "wrong_site", null, null, nowMs, row.item_id);
    }
    return settleReadbackApproval(database, row, after.post, nowMs);
  }

  if (row.action === "retry") {
    if (ACTIVE_STATES.has(post.state)) {
      return settleRow(database, row, "succeeded", "already_checking", null, post.state, nowMs, row.item_id);
    }
    if (post.state !== "held" && post.state !== "failed") {
      return settleRow(database, row, "failed", "not_held", null, post.state, nowMs, row.item_id);
    }
    const write = await deps.editorial.retry(row.post_id, row.reason ?? "");
    if (write.state === "uncertain") {
      await markUncertain(database, row, "retry response was lost", nowMs);
      const fresh = await readAction(database, row.id);
      return fresh ? reconcileFromReadback(database, fresh, deps, nowMs) : failedOutcome("uncertain", row.item_id, row.id, "uncertain");
    }
    if (write.state === "ok") {
      const state = write.post?.state ?? "queued";
      if (state === "queued" || ACTIVE_STATES.has(state) || state === "ready" || state === "awaiting_approval") {
        return settleRow(database, row, "succeeded", "retry_sent", null, state, nowMs, row.item_id);
      }
      return settleRow(database, row, "failed", "not_held", null, state, nowMs, row.item_id);
    }
    if (write.state === "not_found") return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
    if (write.state === "auth") return settleRow(database, row, "failed", "editorial_auth", write.detail ?? null, null, nowMs, row.item_id);
    if (write.state === "not_configured") return settleRow(database, row, "failed", "editorial_not_configured", null, null, nowMs, row.item_id);
    return settleRow(database, row, "failed", "not_held", write.detail ?? null, post.state, nowMs, row.item_id);
  }

  // cancel: /cancel moves non-terminal posts; terminal held/failed posts get the platform's
  // own owner-dismissal record, and cancelled is already done.
  if (post.state === "cancelled") {
    return settleRow(database, row, "succeeded", "already_cancelled", null, post.state, nowMs, row.item_id);
  }
  if (post.state === "published") {
    return settleRow(database, row, "failed", "already_published", null, post.state, nowMs, row.item_id);
  }
  if (post.state === "held" || post.state === "failed") {
    return recordOwnerDismissal(database, row, post.state, nowMs);
  }
  const write = await deps.editorial.cancel(row.post_id, row.reason ?? "");
  if (write.state === "uncertain") {
    await markUncertain(database, row, "cancel response was lost", nowMs);
    const fresh = await readAction(database, row.id);
    return fresh ? reconcileFromReadback(database, fresh, deps, nowMs) : failedOutcome("uncertain", row.item_id, row.id, "uncertain");
  }
  if (write.state === "ok") {
    const state = write.post?.state ?? "";
    if (state === "cancelled") return settleRow(database, row, "succeeded", "cancelled", null, state, nowMs, row.item_id);
    if (state === "published") return settleRow(database, row, "failed", "already_published", null, state, nowMs, row.item_id);
    if (state === "held" || state === "failed") return recordOwnerDismissal(database, row, state, nowMs);
    return settleRow(database, row, "failed", "not_cancelled", null, state || null, nowMs, row.item_id);
  }
  if (write.state === "not_found") return settleRow(database, row, "failed", "post_not_found", null, null, nowMs, row.item_id);
  if (write.state === "auth") return settleRow(database, row, "failed", "editorial_auth", write.detail ?? null, null, nowMs, row.item_id);
  if (write.state === "not_configured") return settleRow(database, row, "failed", "editorial_not_configured", null, null, nowMs, row.item_id);
  return settleRow(database, row, "failed", "editorial_refused", write.detail ?? null, post.state, nowMs, row.item_id);
}

/**
 * Perform (or find) one owner action. Pure of HTTP-route concerns so tests drive the real
 * migrations and a fake Editorial client without a browser.
 */
export async function performEditorialAction(
  database: D1Database,
  input: EditorialActionInput,
  deps: EditorialActionDeps,
): Promise<EditorialActionOutcome> {
  const nowMs = input.nowMs ?? Date.now();
  const action = input.action;
  if (action !== "retry" && action !== "cancel" && action !== "approve") {
    return failedOutcome("invalid_action", input.itemId);
  }
  const resolved = await resolveTarget(database, input.customerId, input.siteId, input.itemId);
  if (!resolved.ok) return failedOutcome(resolved.code, input.itemId);

  const reason = (input.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (action === "cancel" && !reason) return failedOutcome("reason_required", input.itemId);

  const available = editorialFeedAction(resolved.itemForAction);
  if (!available) return failedOutcome("invalid_action", input.itemId);
  if (!available.actions.includes(action)) {
    if (action === "approve" && available.reason === "awaiting_approval" && !available.contentHash) {
      return failedOutcome("no_artifact_version", input.itemId);
    }
    return failedOutcome("invalid_action", input.itemId);
  }

  const itemHash = resolved.item.contentHash?.trim() || "";
  const expectedHash = input.expectedHash?.trim() ?? "";
  if (action === "approve") {
    if (!itemHash) return failedOutcome("no_artifact_version", input.itemId);
    if (!expectedHash || expectedHash !== itemHash) return failedOutcome("stale_artifact", input.itemId);
    if (
      input.expectedRevision != null &&
      resolved.item.contentRevision != null &&
      input.expectedRevision !== resolved.item.contentRevision
    ) {
      return failedOutcome("stale_artifact", input.itemId);
    }
  }

  const locale = (resolved.item.locale ?? "").trim().toLowerCase();
  const expectedCommandId = editorialActionCommandId({
    customerId: input.customerId,
    siteId: input.siteId,
    itemId: input.itemId,
    postId: resolved.postId,
    action,
    contentHash: resolved.item.contentHash,
    contentRevision: resolved.item.contentRevision,
    locale,
    stamp: resolved.item.happenedAt,
  });
  const suppliedCommandId = input.commandId?.trim() ?? "";
  if (suppliedCommandId && suppliedCommandId !== expectedCommandId) {
    return failedOutcome("command_mismatch", input.itemId, suppliedCommandId);
  }
  const commandId = expectedCommandId;
  const now = iso(nowMs);
  const inserted = await database
    .prepare(
      `INSERT INTO editorial_actions
         (id, customer_id, site_id, item_id, action, tenant, post_id, expected_hash, expected_revision,
          locale, reason, actor, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'sending', ?13, ?13)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      commandId,
      input.customerId,
      input.siteId,
      input.itemId,
      action,
      resolved.tenant,
      resolved.postId,
      action === "approve" ? expectedHash : null,
      action === "approve" ? (input.expectedRevision ?? resolved.item.contentRevision ?? null) : null,
      locale,
      reason || null,
      input.actor,
      now,
    )
    .run();

  const row = await readAction(database, commandId);
  if (!row) return failedOutcome("editorial_refused", input.itemId, commandId);
  if (row.customer_id !== input.customerId || row.site_id !== input.siteId || row.item_id !== input.itemId) {
    return failedOutcome("command_mismatch", input.itemId, commandId);
  }
  if (row.action !== action || row.post_id !== resolved.postId || row.tenant !== resolved.tenant) {
    return failedOutcome("command_mismatch", input.itemId, commandId);
  }
  if (row.locale !== locale) {
    return failedOutcome("command_mismatch", input.itemId, commandId);
  }
  if (action === "approve" && row.expected_hash !== expectedHash) {
    return failedOutcome("stale_artifact", input.itemId, commandId);
  }

  if ((inserted.meta?.changes ?? 0) === 0) {
    if (row.status === "succeeded") return outcomeOf(row, input.itemId);
    if (row.status === "failed") {
      if (row.result_code && NON_REPLAYABLE_FAILURES.has(row.result_code)) {
        // Editorial already recorded an approval or approved a different hash. Never call it again.
        return outcomeOf(row, input.itemId);
      }
      // A failed command is a definite refusal or an attempted call that never reached Editorial.
      // Pressing the same action again may use the same durable id: reset this row and check the
      // live post again before any write, so a fixed connection or a moved post can succeed
      // without ever creating a second command or a second effect.
      const reset = await database
        .prepare(
          `UPDATE editorial_actions
              SET status = 'sending', result_code = NULL, result_detail = NULL, result_state = NULL,
                  reason = COALESCE(?2, reason), updated_at = ?3, finished_at = NULL
            WHERE id = ?1 AND status = 'failed'`,
        )
        .bind(commandId, reason || null, now)
        .run();
      if ((reset.meta?.changes ?? 0) === 0) return outcomeOf(row, input.itemId);
      const reopened = await readAction(database, commandId);
      if (!reopened) return failedOutcome("editorial_refused", input.itemId, commandId);
      return executeFresh(database, reopened, resolved.item, deps, nowMs);
    }
    if (row.status === "uncertain") return reconcileFromReadback(database, row, deps, nowMs);
    // `sending` while another request is still working: do not replay. A stale abandoned row is
    // read back instead.
    const updatedMs = Date.parse(row.updated_at);
    if (Number.isFinite(updatedMs) && nowMs - updatedMs < EDITORIAL_SENDING_STALE_MS) {
      return {
        ok: false,
        code: "in_progress",
        status: "sending",
        itemId: input.itemId,
        commandId,
        notice: editorialNotice("in_progress"),
      };
    }
    await markUncertain(database, row, "command was left sending", nowMs);
    const abandoned = await readAction(database, commandId);
    return abandoned
      ? reconcileFromReadback(database, abandoned, deps, nowMs)
      : failedOutcome("uncertain", input.itemId, commandId, "uncertain");
  }

  return executeFresh(database, row, resolved.item, deps, nowMs);
}

/** The approval records a feed page reads to show an article already approved and its read-back state. */
export async function readEditorialApprovals(database: D1Database, customerId: string): Promise<EditorialApprovalRow[]> {
  const rows = await all<{
    postId: string;
    artifactHash: string;
    artifactRevision: number | null;
    locale: string;
    approvedAt: string;
    resultState: string | null;
  }>(
    database
      .prepare(
        `SELECT ap.post_id AS postId, ap.artifact_hash AS artifactHash,
                ap.artifact_revision AS artifactRevision, ap.locale, ap.approved_at AS approvedAt,
                act.result_state AS resultState
           FROM editorial_approvals ap
           LEFT JOIN editorial_actions act ON act.id = ap.action_id
          WHERE ap.customer_id = ?1
          ORDER BY ap.approved_at DESC, ap.rowid DESC`,
      )
      .bind(customerId),
  );
  return rows.map((row) => ({
    postId: row.postId,
    artifactHash: row.artifactHash,
    artifactRevision: row.artifactRevision,
    locale: row.locale,
    approvedAt: row.approvedAt,
    resultState: row.resultState,
  }));
}

/** The owner's recorded drops: Editorial cancellations and platform-held dismissals. */
export async function readEditorialDismissals(database: D1Database, customerId: string): Promise<EditorialDismissalRow[]> {
  const rows = await all<{
    itemId: string;
    postId: string;
    reason: string | null;
    resultCode: string;
    resultState: string | null;
    at: string;
  }>(
    database
      .prepare(
        `SELECT item_id AS itemId, post_id AS postId, reason, result_code AS resultCode,
                result_state AS resultState, updated_at AS at
           FROM editorial_actions
          WHERE customer_id = ?1 AND action = 'cancel' AND status = 'succeeded'
            AND result_code IN ('cancelled', 'already_cancelled', 'dismissed_by_owner')
          ORDER BY updated_at DESC, rowid DESC`,
      )
      .bind(customerId),
  );
  return rows.map((row) => ({
    itemId: row.itemId,
    postId: row.postId,
    reason: row.reason ?? "",
    resultCode: row.resultCode,
    resultState: row.resultState,
    at: row.at,
  }));
}

/** Used by tests and the action wrapper: the platform's own approval row for one post/hash. */
export async function readEditorialApproval(
  database: D1Database,
  tenant: string,
  postId: string,
  artifactHash: string,
  locale?: string,
): Promise<{ actionId: string; actor: string; approvedAt: string; locale: string } | null> {
  const row = await first<{ actionId: string; actor: string; approvedAt: string; locale: string }>(
    database
      .prepare(
        `SELECT action_id AS actionId, actor, approved_at AS approvedAt, locale
           FROM editorial_approvals
          WHERE tenant = ?1 AND post_id = ?2 AND artifact_hash = ?3
            AND (?4 = '' OR locale = ?4)
          LIMIT 1`,
      )
      .bind(tenant, postId, artifactHash, (locale ?? "").trim().toLowerCase()),
  );
  return row ?? null;
}
