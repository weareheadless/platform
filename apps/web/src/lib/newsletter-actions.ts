/**
 * The owner's durable pick between a week's newsletter drafts.
 *
 * This is the same durable-command pattern as `editorial-actions.ts`: one row in
 * `newsletter_actions` with a stable id for the exact drafts the owner saw, a double press finds
 * that row and never creates a second effect, and a wrong customer or site is refused before any
 * row exists. The external call is not made from the Worker: the VPS collector pulls pending
 * commands over the existing authenticated ingest lane, applies them in HubSpot with the
 * composer's own token, and posts the readback. The platform never sends or publishes an email.
 */
import { z } from "zod";

import type { D1Database } from "./d1";
import { all, first } from "./db";
import type { Item } from "./content";
import { newsletterGroupKey, newsletterNotice, newsletterPickCommandId, type NewsletterNotice, type NewsletterPickRow, type NewsletterPickStatus } from "./newsletter-feed";

/** A command claimed by a collector that died is reclaimable after this lease. */
export const NEWSLETTER_ACTION_LEASE_MS = 2 * 60_000;

export type NewsletterActionResult = z.infer<typeof NewsletterActionResult>;
export const NewsletterActionResult = z.object({
  id: z.string().min(1).max(200),
  status: z.enum(["succeeded", "failed", "uncertain"]),
  code: z.string().min(1).max(100),
  detail: z.string().max(1000).nullish(),
  state: z.string().max(100).nullish(),
  resultUpdatedAt: z.string().max(100).nullish(),
  appliedListId: z.string().max(200).nullish(),
  otherArchivedAt: z.string().max(100).nullish(),
});

export type NewsletterPickInput = {
  commandId?: string;
  customerId: string;
  siteId: string;
  groupKey: string;
  itemId: string;
  expectedChosenExternalId?: string | null;
  expectedChosenUpdatedAt?: string | null;
  expectedOtherItemId?: string | null;
  expectedOtherExternalId?: string | null;
  expectedOtherUpdatedAt?: string | null;
  actor: string;
  nowMs?: number;
};

export type NewsletterPickOutcome = {
  ok: boolean;
  code: string;
  status: NewsletterPickStatus;
  itemId: string;
  groupKey: string;
  commandId: string | null;
  resultState?: string | null;
  notice: NewsletterNotice;
};

type ResolvedItem = {
  id: string;
  customerId: string;
  customerKey: string;
  kind: string;
  state: string;
  title: string | null;
  body: string | null;
  actionUrl: string | null;
  reason: string | null;
  happenedAt: string | null;
  source: string;
  sourceRef: string;
  externalId: string | null;
  externalUpdatedAt: string | null;
  groupKey: string | null;
  previewText: string | null;
  publishedAt: string | null;
};

type RowShape = {
  id: string;
  customer_id: string;
  site_id: string;
  item_id: string;
  group_key: string;
  action: "pick";
  portal: string;
  chosen_external_id: string;
  chosen_expected_updated_at: string;
  other_item_id: string;
  other_external_id: string;
  other_expected_updated_at: string;
  actor: string;
  status: NewsletterPickStatus;
  result_code: string | null;
  result_detail: string | null;
  result_state: string | null;
  result_updated_at: string | null;
  applied_list_id: string | null;
  other_archived_at: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

function iso(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function showPick(row: RowShape): NewsletterPickRow {
  return {
    id: row.id,
    customerId: row.customer_id,
    siteId: row.site_id,
    itemId: row.item_id,
    groupKey: row.group_key,
    action: row.action,
    portal: row.portal,
    chosenExternalId: row.chosen_external_id,
    chosenExpectedUpdatedAt: row.chosen_expected_updated_at,
    otherItemId: row.other_item_id,
    otherExternalId: row.other_external_id,
    otherExpectedUpdatedAt: row.other_expected_updated_at,
    actor: row.actor,
    status: row.status,
    resultCode: row.result_code,
    resultDetail: row.result_detail,
    resultState: row.result_state,
    resultUpdatedAt: row.result_updated_at,
    appliedListId: row.applied_list_id,
    otherArchivedAt: row.other_archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

function failedOutcome(
  code: string,
  input: { itemId: string; groupKey?: string; commandId?: string | null },
  status: NewsletterPickStatus = "failed",
  state: string | null = null,
): NewsletterPickOutcome {
  return {
    ok: false,
    code,
    status,
    itemId: input.itemId,
    groupKey: input.groupKey ?? "",
    commandId: input.commandId ?? null,
    resultState: state,
    notice: newsletterNotice(code, state),
  };
}

function outcomeOf(row: RowShape, itemId: string): NewsletterPickOutcome {
  const code =
    row.status === "succeeded"
      ? row.result_code ?? "picked_ready"
      : row.status === "pending" || row.status === "sending"
        ? "pick_in_progress"
        : row.status === "uncertain"
          ? "uncertain"
          : row.result_code ?? "hubspot_refused";
  return {
    ok: row.status === "succeeded",
    code,
    status: row.status,
    itemId: row.item_id || itemId,
    groupKey: row.group_key,
    commandId: row.id,
    resultState: row.result_state,
    notice: newsletterNotice(code, row.result_state),
  };
}

async function readAction(database: D1Database, id: string): Promise<RowShape | null> {
  return first<RowShape>(database.prepare("SELECT * FROM newsletter_actions WHERE id = ?1").bind(id));
}

async function readNewsletterItem(database: D1Database, id: string): Promise<ResolvedItem | null> {
  return first<ResolvedItem>(
    database
      .prepare(
        `SELECT id, customer_id AS customerId, customer_key AS customerKey, kind, state,
                title, body, action_url AS actionUrl, reason, happened_at AS happenedAt,
                source, source_ref AS sourceRef, external_id AS externalId,
                external_updated_at AS externalUpdatedAt, group_key AS groupKey,
                preview_text AS previewText, published_at AS publishedAt
           FROM items
          WHERE id = ?1`,
      )
      .bind(id),
  );
}

async function readSiblingNewsletterItems(database: D1Database, customerId: string): Promise<ResolvedItem[]> {
  return all<ResolvedItem>(
    database
      .prepare(
        `SELECT id, customer_id AS customerId, customer_key AS customerKey, kind, state,
                title, body, action_url AS actionUrl, reason, happened_at AS happenedAt,
                source, source_ref AS sourceRef, external_id AS externalId,
                external_updated_at AS externalUpdatedAt, group_key AS groupKey,
                preview_text AS previewText, published_at AS publishedAt
           FROM items
          WHERE customer_id = ?1 AND kind = 'newsletter'`,
      )
      .bind(customerId),
  );
}

function asItemForGroup(row: ResolvedItem): Item {
  return {
    id: row.id,
    customerId: row.customerId,
    customerName: null,
    laneId: "newsletter",
    kind: row.kind,
    state: row.state,
    title: row.title,
    body: row.body,
    mediaUrl: null,
    mediaKind: null,
    linkUrl: null,
    linkStatus: null,
    linkLocation: null,
    actionUrl: row.actionUrl,
    reason: row.reason,
    channel: null,
    locale: null,
    happenedAt: row.happenedAt,
    notes: [],
    source: row.source,
    sourceRef: row.sourceRef,
    externalId: row.externalId,
    externalUpdatedAt: row.externalUpdatedAt,
    groupKey: row.groupKey,
    previewText: row.previewText,
    publishedAt: row.publishedAt,
  };
}

const NON_REPLAYABLE = new Set([
  "stale_artifact",
  "draft_mismatch",
  "draft_missing",
  "no_subscriber_list",
  "newsletter_not_mapped",
  "hubspot_auth",
  "already_published",
  "already_chosen",
  "invalid_action",
  "wrong_customer",
  "wrong_site",
  "command_mismatch",
]);

/**
 * Perform (or find) one owner pick. Pure of HTTP route concerns so tests drive the real D1
 * migrations and assert that a double press, a stale draft or another customer's item has one
 * answer and no second command.
 */
export async function performNewsletterPick(
  database: D1Database,
  input: NewsletterPickInput,
): Promise<NewsletterPickOutcome> {
  const nowMs = input.nowMs ?? Date.now();
  const now = iso(nowMs);
  const chosen = await readNewsletterItem(database, input.itemId);
  if (!chosen || chosen.customerId !== input.customerId) {
    return failedOutcome("wrong_customer", { itemId: input.itemId, groupKey: input.groupKey });
  }
  const site = await first<{ id: string }>(
    database.prepare("SELECT id FROM sites WHERE id = ?1 AND customer_id = ?2").bind(input.siteId, input.customerId),
  );
  if (!site) return failedOutcome("wrong_site", { itemId: input.itemId, groupKey: input.groupKey });
  if (chosen.kind !== "newsletter") return failedOutcome("invalid_action", { itemId: input.itemId, groupKey: input.groupKey });

  const groupKey = newsletterGroupKey({ groupKey: chosen.groupKey, sourceRef: chosen.sourceRef, id: chosen.id });
  if (input.groupKey && input.groupKey !== groupKey) {
    return failedOutcome("stale_artifact", { itemId: input.itemId, groupKey: input.groupKey });
  }
  if (chosen.state === "published") {
    return failedOutcome("already_published", { itemId: input.itemId, groupKey });
  }
  if (!chosen.externalId || !chosen.externalUpdatedAt) {
    return failedOutcome("invalid_action", { itemId: input.itemId, groupKey });
  }

  const siblings = (await readSiblingNewsletterItems(database, input.customerId)).filter(
    (row) => newsletterGroupKey(asItemForGroup(row)) === groupKey,
  );
  const others = siblings.filter((row) => row.id !== chosen.id);
  if (siblings.length !== 2 || others.length !== 1) {
    return failedOutcome("invalid_action", { itemId: input.itemId, groupKey });
  }
  const other = others[0]!;
  if (!other.externalId || !other.externalUpdatedAt) {
    return failedOutcome("invalid_action", { itemId: input.itemId, groupKey });
  }
  if (chosen.state !== "needs_you" || other.state === "published") {
    return failedOutcome("invalid_action", { itemId: input.itemId, groupKey });
  }

  // Exact-artifact binding: the owner's press names the drafts and updated-at it showed. If the
  // collector has since recorded a different version, refuse before any command row exists.
  const expectedChosenId = input.expectedChosenExternalId?.trim() ?? "";
  const expectedChosenUpdatedAt = input.expectedChosenUpdatedAt?.trim() ?? "";
  const expectedOtherItemId = input.expectedOtherItemId?.trim() ?? "";
  const expectedOtherId = input.expectedOtherExternalId?.trim() ?? "";
  const expectedOtherUpdatedAt = input.expectedOtherUpdatedAt?.trim() ?? "";
  if (
    !expectedChosenId ||
    !expectedChosenUpdatedAt ||
    !expectedOtherItemId ||
    !expectedOtherId ||
    !expectedOtherUpdatedAt
  ) {
    return failedOutcome("stale_artifact", { itemId: input.itemId, groupKey });
  }
  if (
    expectedChosenId !== chosen.externalId ||
    expectedChosenUpdatedAt !== chosen.externalUpdatedAt ||
    expectedOtherItemId !== other.id ||
    expectedOtherId !== other.externalId ||
    expectedOtherUpdatedAt !== other.externalUpdatedAt
  ) {
    return failedOutcome("stale_artifact", { itemId: input.itemId, groupKey });
  }

  const portalPrefix = "hubspot_portal:";
  const portal = chosen.customerKey.startsWith(portalPrefix) ? chosen.customerKey.slice(portalPrefix.length).trim() : "";
  if (!portal) return failedOutcome("newsletter_not_mapped", { itemId: input.itemId, groupKey });

  const commandId = newsletterPickCommandId({
    customerId: input.customerId,
    siteId: input.siteId,
    groupKey,
    chosenItemId: chosen.id,
    chosenExternalId: chosen.externalId,
    chosenUpdatedAt: chosen.externalUpdatedAt,
    otherItemId: other.id,
    otherExternalId: other.externalId,
    otherUpdatedAt: other.externalUpdatedAt,
  });
  const suppliedCommandId = input.commandId?.trim() ?? "";
  if (suppliedCommandId && suppliedCommandId !== commandId) {
    return failedOutcome("command_mismatch", { itemId: input.itemId, groupKey, commandId: suppliedCommandId });
  }

  const existingSuccess = await first<RowShape>(
    database
      .prepare("SELECT * FROM newsletter_actions WHERE customer_id = ?1 AND group_key = ?2 AND status = 'succeeded' ORDER BY created_at DESC LIMIT 1")
      .bind(input.customerId, groupKey),
  );
  if (existingSuccess && existingSuccess.id !== commandId) {
    return failedOutcome("already_chosen", { itemId: input.itemId, groupKey, commandId });
  }

  const inserted = await database
    .prepare(
      `INSERT INTO newsletter_actions
         (id, customer_id, site_id, item_id, group_key, action, portal, chosen_external_id,
          chosen_expected_updated_at, other_item_id, other_external_id, other_expected_updated_at,
          actor, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'pick', ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13, ?13)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      commandId,
      input.customerId,
      input.siteId,
      chosen.id,
      groupKey,
      portal,
      chosen.externalId,
      chosen.externalUpdatedAt,
      other.id,
      other.externalId,
      other.externalUpdatedAt,
      input.actor,
      now,
    )
    .run();

  const row = await readAction(database, commandId);
  if (!row) return failedOutcome("hubspot_refused", { itemId: input.itemId, groupKey, commandId });
  if (
    row.customer_id !== input.customerId ||
    row.site_id !== input.siteId ||
    row.group_key !== groupKey ||
    row.portal !== portal ||
    row.chosen_external_id !== chosen.externalId ||
    row.chosen_expected_updated_at !== chosen.externalUpdatedAt ||
    row.other_item_id !== other.id ||
    row.other_external_id !== other.externalId ||
    row.other_expected_updated_at !== other.externalUpdatedAt
  ) {
    return failedOutcome("command_mismatch", { itemId: input.itemId, groupKey, commandId });
  }

  if ((inserted.meta?.changes ?? 0) === 0) {
    if (row.status === "succeeded") return outcomeOf(row, input.itemId);
    if (row.status === "pending" || row.status === "sending") return outcomeOf(row, input.itemId);
    if (row.status === "failed") {
      if (row.result_code && NON_REPLAYABLE.has(row.result_code)) return outcomeOf(row, input.itemId);
      const reset = await database
        .prepare(
          `UPDATE newsletter_actions
              SET status = 'pending', result_code = NULL, result_detail = NULL, result_state = NULL,
                  result_updated_at = NULL, applied_list_id = NULL, other_archived_at = NULL,
                  updated_at = ?2, finished_at = NULL
            WHERE id = ?1 AND status = 'failed'`,
        )
        .bind(commandId, now)
        .run();
      if ((reset.meta?.changes ?? 0) === 0) return outcomeOf(row, input.itemId);
      return failedOutcome("pick_queued", { itemId: input.itemId, groupKey, commandId }, "pending");
    }
    if (row.status === "uncertain") {
      const reset = await database
        .prepare(
          `UPDATE newsletter_actions
              SET status = 'pending', result_code = NULL, result_detail = NULL, result_state = NULL,
                  updated_at = ?2, finished_at = NULL
            WHERE id = ?1 AND status = 'uncertain'`,
        )
        .bind(commandId, now)
        .run();
      if ((reset.meta?.changes ?? 0) === 0) return outcomeOf(row, input.itemId);
      return failedOutcome("pick_queued", { itemId: input.itemId, groupKey, commandId }, "pending");
    }
  }

  return failedOutcome("pick_queued", { itemId: input.itemId, groupKey, commandId }, "pending");
}

export async function readNewsletterActions(database: D1Database, customerId: string): Promise<NewsletterPickRow[]> {
  const rows = await all<RowShape>(
    database
      .prepare(
        `SELECT * FROM newsletter_actions
          WHERE customer_id = ?1
          ORDER BY created_at DESC, rowid DESC`,
      )
      .bind(customerId),
  );
  return rows.map(showPick);
}

export async function readNewsletterAction(database: D1Database, id: string): Promise<NewsletterPickRow | null> {
  const row = await first<RowShape>(database.prepare("SELECT * FROM newsletter_actions WHERE id = ?1").bind(id));
  return row ? showPick(row) : null;
}

/** Claim pending picks (or a stale sending lease) for the portal this collector is configured for. */
export async function claimNewsletterActions(
  database: D1Database,
  portal: string,
  options: { nowMs?: number; limit?: number } = {},
): Promise<NewsletterPickRow[]> {
  const wanted = portal.trim();
  if (!wanted) return [];
  const nowMs = options.nowMs ?? Date.now();
  const now = iso(nowMs);
  const stale = iso(nowMs - NEWSLETTER_ACTION_LEASE_MS);
  const candidates = await all<RowShape>(
    database
      .prepare(
        `SELECT * FROM newsletter_actions
          WHERE portal = ?1
            AND (status = 'pending' OR status = 'uncertain' OR (status = 'sending' AND updated_at < ?2))
          ORDER BY created_at, rowid
          LIMIT ?3`,
      )
      .bind(wanted, stale, options.limit ?? 20),
  );
  const claimed: NewsletterPickRow[] = [];
  for (const row of candidates) {
    const updated = await database
      .prepare(
        `UPDATE newsletter_actions
            SET status = 'sending', updated_at = ?2
          WHERE id = ?1
            AND (status = 'pending' OR status = 'uncertain' OR (status = 'sending' AND updated_at < ?3))`,
      )
      .bind(row.id, now, stale)
      .run();
    if ((updated.meta?.changes ?? 0) === 0) continue;
    const fresh = await first<RowShape>(database.prepare("SELECT * FROM newsletter_actions WHERE id = ?1").bind(row.id));
    if (fresh) claimed.push(showPick(fresh));
  }
  return claimed;
}

export async function recordNewsletterActionResult(
  database: D1Database,
  result: NewsletterActionResult,
  options: { nowMs?: number } = {},
): Promise<{ ok: boolean; status: NewsletterPickStatus; error?: string; httpStatus?: number }> {
  const now = iso(options.nowMs ?? Date.now());
  const existing = await readAction(database, result.id);
  if (!existing) return { ok: false, status: "failed", error: "unknown_action", httpStatus: 404 };
  const finished = result.status === "succeeded" || result.status === "failed";
  await database
    .prepare(
      `UPDATE newsletter_actions
          SET status = ?2, result_code = ?3, result_detail = ?4, result_state = ?5,
              result_updated_at = ?6, applied_list_id = ?7, other_archived_at = ?8,
              updated_at = ?9, finished_at = CASE WHEN ?10 = 1 THEN ?9 ELSE finished_at END
        WHERE id = ?1 AND status IN ('pending', 'sending', 'uncertain')`,
    )
    .bind(
      result.id,
      result.status,
      result.code,
      result.detail ? result.detail.slice(0, 1000) : null,
      result.state ?? null,
      result.resultUpdatedAt ?? null,
      result.appliedListId ?? null,
      result.otherArchivedAt ?? null,
      now,
      finished ? 1 : 0,
    )
    .run();
  const fresh = await readAction(database, result.id);
  if (!fresh) return { ok: false, status: "failed", error: "unknown_action", httpStatus: 404 };
  // A replay after the effect was already settled keeps the settled answer.
  return { ok: true, status: fresh.status };
}

export type WebsitePickerPortal = { portal: string };

/** Used by tests and the route: one portal value for a named dashboard item. */
export function portalOfCustomerKey(customerKey: string): string {
  const prefix = "hubspot_portal:";
  return customerKey.startsWith(prefix) ? customerKey.slice(prefix.length).trim() : "";
}

