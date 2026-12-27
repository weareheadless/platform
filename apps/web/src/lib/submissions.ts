import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all } from "./db";
import { requireSetting } from "./env";
import { bookingRequest } from "./hub/ics";
import type { SiteRow } from "./sites";

/**
 * The messages a visitor sent through the site's own forms, as the owner's feed shows them.
 *
 * Two records meet here. `hub_runs` is ours: one owner-delivery row per message,
 * so it is the durable proof that a message arrived and whether we delivered it. The site's
 * own `submissions` collection holds the words. The feed reads both: the hub row gives the
 * status and the timestamp even when the site is unreachable, and the site read fills in the
 * sender and the first line. Neither is trusted to invent the other.
 */

export type FeedMessage = {
  /** The submission's id on the site; the hub row's ref. */
  ref: string;
  from: string;
  /** The visitor's address, when the stored submission carried one. */
  email: string | null;
  line: string;
  /** The whole message as the visitor wrote it (empty when only the hub row is known). */
  message: string;
  form: string;
  page: string;
  /** When the message arrived; the notification time when the site's own text could not be read. */
  at: string | null;
  /** The requested appointment slot, when the submission was a booking. */
  booking: { date: string; time: string | null } | null;
  status: "sent" | "failed" | "queued" | "received";
  error: string | null;
  /** Whether the site's own text was read (false when only the hub row is known). */
  preview: boolean;
};

type HubRun = {
  ref: string;
  status: "queued" | "sent" | "failed";
  error: string | null;
  createdAt: string;
};

type SubmissionPreview = {
  from: string;
  email: string | null;
  line: string;
  message: string;
  form: string;
  page: string;
  at: string | null;
  booking: { date: string; time: string | null } | null;
};

/** A site's stored `fields`, which may be a JSON string or an object, as text. */
function parseFields(raw: unknown): Record<string, string> {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, field]) => [key, String(field)]));
}

function firstLine(text: string, max = 160): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? text.trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function parseSubmission(raw: unknown): { id: string; preview: SubmissionPreview } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id : null;
  const data = (row.data ?? row) as Record<string, unknown>;
  if (!id) return null;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  const email = typeof data.email === "string" ? data.email.trim() : "";
  const message = typeof data.message === "string" ? data.message : "";
  return {
    id,
    preview: {
      from: name || email || "A visitor",
      email: email || null,
      line: firstLine(message) || "No message left.",
      message: message.trim(),
      form: typeof data.form === "string" ? data.form : "",
      page: typeof data.page === "string" ? data.page : "",
      at: typeof row.createdAt === "string" ? row.createdAt : null,
      booking: bookingRequest(parseFields(data.fields)),
    },
  };
}

/** A connected site's forms are the provider's, not ours; only a ready emdash site has a submissions API. */
export function canReadSubmissions(site: SiteRow): boolean {
  return site.status === "ready" && site.provider === "emdash";
}

/** The site's own list page size. Older access asks for the same bound, never more. */
const SUBMISSION_LIMIT = 30;

/**
 * How long an engine cursor may be. It is opaque: the page never decodes it, opens a path from it
 * or repeats it anywhere but the submissions list's own `cursor` parameter, so this bound and a
 * printable-ASCII check are all the validation it gets.
 */
const CURSOR_MAX = 512;

/** Whether a query value is a cursor the list route could have issued. */
export function isBoundedCursor(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= CURSOR_MAX && /^[\x21-\x7e]+$/.test(value);
}

type SubmissionPage = {
  previews: Map<string, SubmissionPreview>;
  /** The ids in the order the site returned them; `nextCursor` continues from the last one. */
  refs: string[];
  nextCursor: string | null;
};

/**
 * One page of the site's stored messages. The provider's list route is the only caller of the
 * cursor, and it is asked for exactly the page size the recent view already uses.
 */
async function readSubmissionPage(site: SiteRow, cursor?: string): Promise<SubmissionPage | null> {
  if (!canReadSubmissions(site)) return null;
  try {
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    const query = new URLSearchParams({ limit: String(SUBMISSION_LIMIT) });
    if (cursor !== undefined) query.set("cursor", cursor);
    const page = await siteApi<{ items?: unknown[]; nextCursor?: unknown }>(site.id, key, `/_emdash/api/content/submissions?${query.toString()}`);
    if (!Array.isArray(page.items)) return null;
    const previews = new Map<string, SubmissionPreview>();
    const refs: string[] = [];
    for (const item of page.items) {
      const parsed = parseSubmission(item);
      if (!parsed || previews.has(parsed.id)) continue;
      previews.set(parsed.id, parsed.preview);
      refs.push(parsed.id);
    }
    return { previews, refs, nextCursor: isBoundedCursor(page.nextCursor) ? page.nextCursor : null };
  } catch {
    return null;
  }
}

/** A failed read must be distinguishable from a genuinely empty inbox. */
async function readSubmissionPreviews(site: SiteRow, failures: HubRun[]) {
  const found = new Map<string, SubmissionPreview>();
  if (!canReadSubmissions(site)) return null;
  try {
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    await Promise.all(failures.map(async ({ ref }) => {
      const result = await siteApi<{ item?: unknown }>(site.id, key, `/_emdash/api/content/submissions/${encodeURIComponent(ref)}`).catch(() => null);
      const parsed = parseSubmission(result?.item);
      if (parsed?.id === ref) found.set(ref, parsed.preview);
    }));
  } catch {
    return null;
  }
  return found;
}

/**
 * How many hub rows the feed joins against. The site read is also bounded to 30, so a stored
 * message outside this window cannot be called a missing notification: the hub row may simply
 * be older than the window, not absent.
 */
const HUB_WINDOW = 30;

/**
 * The owner-notification status of exactly the named refs, at any age.
 *
 * Older pages get their rows from the site, and each returned ref is checked on its own rather
 * than against a time window: a ref with no row here has no row at all, so "received without a
 * notification" is a fact about that submission, not an inference from its age. Only the owner's
 * delivery counts; the visitor's acknowledgement is a different ability.
 */
async function readHubStatuses(database: D1Database, site: SiteRow, refs: string[]): Promise<Map<string, HubRun["status"]>> {
  if (!refs.length) return new Map();
  const rows = await all<{ ref: string; status: HubRun["status"] }>(
    database
      .prepare(
        `SELECT ref, status FROM hub_runs
          WHERE site_id = ?1 AND ability = 'mail.deliver'
            AND ref IN (SELECT value FROM json_each(?2))`,
      )
      .bind(site.id, JSON.stringify(refs)),
  );
  return new Map(rows.map((row) => [row.ref, row.status]));
}

/** One row per message, hub status and site text joined on the submission id. */
export async function readFeedMessages(database: D1Database, site: SiteRow): Promise<FeedMessage[]> {
  return (await readInbox(database, site)).messages;
}

export const FAILURE_PAGE = 10;

export async function readInbox(database: D1Database, site: SiteRow, failurePage?: number) {
  const failedOnly = failurePage !== undefined;
  const query = failedOnly
    ? `AND status = 'failed' ORDER BY created_at DESC, id DESC LIMIT ${FAILURE_PAGE} OFFSET ?2`
    : `ORDER BY created_at DESC, id DESC LIMIT ${HUB_WINDOW}`;
  const hubRows = await all<HubRun>(
    database
      .prepare(
        `SELECT ref, status, NULL AS error, created_at AS createdAt FROM hub_runs
          WHERE site_id = ?1 AND ability = 'mail.deliver' ${query}`,
      )
      .bind(site.id, ...(failedOnly ? [(failurePage - 1) * FAILURE_PAGE] : [])),
  );
  const firstPage = failedOnly ? null : await readSubmissionPage(site);
  const stored = failedOnly ? await readSubmissionPreviews(site, hubRows) : firstPage?.previews ?? null;
  const previews = stored ?? new Map<string, SubmissionPreview>();
  // The site's returned refs are checked by id, so a row whose hub row is older than the feed's
  // newest 30 still reports its real status instead of looking unnotified.
  const statuses = stored ? await readHubStatuses(database, site, [...stored.keys()]) : new Map<string, HubRun["status"]>();
  const seen = new Set<string>();
  const messages: FeedMessage[] = [];
  // A full window means older rows exist; only arrivals at or after its oldest row are provably
  // inside the join.
  const windowStart = hubRows.length >= HUB_WINDOW ? Date.parse(hubRows[hubRows.length - 1]!.createdAt) : null;

  for (const row of hubRows) {
    seen.add(row.ref);
    const preview = previews.get(row.ref);
    messages.push({
      ref: row.ref,
      from: preview?.from ?? "A visitor",
      email: preview?.email ?? null,
      line: preview?.line ?? "A message arrived through your website's form.",
      message: preview?.message ?? "",
      form: preview?.form ?? "",
      page: preview?.page ?? "",
      at: preview?.at ?? row.createdAt,
      booking: preview?.booking ?? null,
      status: row.status,
      error: row.error,
      preview: Boolean(preview),
    });
  }

  // A submission with no hub row: the message is on the site but the notification never ran.
  // Outside a full window an older message is left out rather than labelled missing.
  for (const [ref, preview] of previews) {
    if (seen.has(ref)) continue;
    if (windowStart !== null) {
      const arrived = preview.at ? Date.parse(preview.at) : NaN;
      if (Number.isNaN(arrived) || arrived <= windowStart) continue;
    }
    messages.push({ ref, ...preview, status: statuses.get(ref) ?? "received", error: null, preview: true });
  }

  // Newest first; a message whose time was never recorded sorts last rather than breaking the
  // comparison.
  const arrival = (message: FeedMessage): number => {
    const parsed = Date.parse(message.at ?? "");
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  messages.sort((a, b) => arrival(b) - arrival(a));
  return { messages, available: stored !== null, nextCursor: firstPage?.nextCursor ?? null };
}

/**
 * A further page of the site's stored messages, reached only through the list's own cursor.
 *
 * The rows are the site's: a hub row with no stored message is not shown here, because an older
 * page is a look further back through the inbox, not a second copy of the failure list. Each
 * returned ref gets its owner-notification status from its own hub row, looked up by id at any
 * age; a missing row therefore means no notification was ever recorded for that message.
 */
export async function readOlderInbox(database: D1Database, site: SiteRow, cursor: unknown) {
  if (!isBoundedCursor(cursor)) return { messages: [] as FeedMessage[], available: false, nextCursor: null };
  const page = await readSubmissionPage(site, cursor);
  if (!page) return { messages: [] as FeedMessage[], available: false, nextCursor: null };
  const statuses = await readHubStatuses(database, site, page.refs);
  const messages: FeedMessage[] = page.refs.map((ref) => ({
    ref,
    ...page.previews.get(ref)!,
    status: statuses.get(ref) ?? "received",
    error: null,
    preview: true,
  }));
  return { messages, available: true, nextCursor: page.nextCursor };
}

/**
 * The site's owner notifications that could not be emailed, however old.
 *
 * The feed reads the newest 30 rows, so a message whose delivery failed long ago would fall out
 * of that window; this count is what keeps it visible until it is fixed. Only the owner's
 * notification counts: an acknowledgement to the visitor is a different ability and is not the
 * owner's mail. The raw delivery error is never returned: it is ours, not the owner's.
 */
export async function readFailedOwnerNotifications(database: D1Database, site: SiteRow): Promise<number> {
  const row = await all<{ count: number }>(
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM hub_runs
          WHERE site_id = ?1 AND ability = 'mail.deliver' AND status = 'failed'`,
      )
      .bind(site.id),
  );
  return Number(row[0]?.count ?? 0);
}
