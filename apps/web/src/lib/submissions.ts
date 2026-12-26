import { siteApi, type SigningJwk } from "@platform/sites";

import type { D1Database } from "./d1";
import { all } from "./db";
import { requireSetting } from "./env";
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
  line: string;
  form: string;
  page: string;
  at: string | null;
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

type SubmissionPreview = { from: string; line: string; form: string; page: string; at: string | null };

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
      line: firstLine(message) || "No message left.",
      form: typeof data.form === "string" ? data.form : "",
      page: typeof data.page === "string" ? data.page : "",
      at: typeof row.createdAt === "string" ? row.createdAt : null,
    },
  };
}

/** The site's stored submissions, newest first. A read that fails is an empty map, never a throw. */
async function readSubmissionPreviews(site: SiteRow): Promise<Map<string, SubmissionPreview>> {
  const found = new Map<string, SubmissionPreview>();
  // A connected site's forms are the provider's, not ours; there is no submissions API to read.
  if (site.status !== "ready" || site.provider !== "emdash") return found;
  try {
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    const page = await siteApi<{ items?: unknown[] }>(site.id, key, "/_emdash/api/content/submissions?limit=30");
    for (const item of page.items ?? []) {
      const parsed = parseSubmission(item);
      if (parsed) found.set(parsed.id, parsed.preview);
    }
  } catch {
    // The hub rows still say a message arrived; only its words are missing.
  }
  return found;
}

/** One row per message, hub status and site text joined on the submission id. */
export async function readFeedMessages(database: D1Database, site: SiteRow): Promise<FeedMessage[]> {
  const hubRows = await all<HubRun>(
    database
      .prepare(
        `SELECT ref, status, error, created_at AS createdAt FROM hub_runs
          WHERE site_id = ?1 AND ability = 'mail.deliver' ORDER BY created_at DESC LIMIT 30`,
      )
      .bind(site.id),
  );
  const previews = await readSubmissionPreviews(site);
  const seen = new Set<string>();
  const messages: FeedMessage[] = [];

  for (const row of hubRows) {
    seen.add(row.ref);
    const preview = previews.get(row.ref);
    messages.push({
      ref: row.ref,
      from: preview?.from ?? "A visitor",
      line: preview?.line ?? "A message arrived through your website's form.",
      form: preview?.form ?? "",
      page: preview?.page ?? "",
      at: row.createdAt,
      status: row.status,
      error: row.error,
      preview: Boolean(preview),
    });
  }

  // A submission with no hub row: the message is on the site but the notification never ran.
  for (const [ref, preview] of previews) {
    if (seen.has(ref)) continue;
    messages.push({ ref, ...preview, status: "received", error: null, preview: true });
  }

  messages.sort((a, b) => Date.parse(b.at ?? "") - Date.parse(a.at ?? ""));
  return messages;
}
