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

/** A failed read must be distinguishable from a genuinely empty inbox. */
async function readSubmissionPreviews(site: SiteRow, failures?: HubRun[]) {
  const found = new Map<string, SubmissionPreview>();
  if (!canReadSubmissions(site)) return null;
  try {
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    if (failures) {
      await Promise.all(failures.map(async ({ ref }) => {
        const result = await siteApi<{ item?: unknown }>(site.id, key, `/_emdash/api/content/submissions/${encodeURIComponent(ref)}`).catch(() => null);
        const parsed = parseSubmission(result?.item);
        if (parsed?.id === ref) found.set(ref, parsed.preview);
      }));
      return found;
    }
    const page = await siteApi<{ items?: unknown[] }>(site.id, key, "/_emdash/api/content/submissions?limit=30");
    if (!Array.isArray(page.items)) return null;
    for (const item of page.items) {
      const parsed = parseSubmission(item);
      if (parsed) found.set(parsed.id, parsed.preview);
    }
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
  const stored = await readSubmissionPreviews(site, failedOnly ? hubRows : undefined);
  const previews = stored ?? new Map<string, SubmissionPreview>();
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
    messages.push({ ref, ...preview, status: "received", error: null, preview: true });
  }

  // Newest first; a message whose time was never recorded sorts last rather than breaking the
  // comparison.
  const arrival = (message: FeedMessage): number => {
    const parsed = Date.parse(message.at ?? "");
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  messages.sort((a, b) => arrival(b) - arrival(a));
  return { messages, available: stored !== null };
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
