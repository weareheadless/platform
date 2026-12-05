import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type { ContentItemDraft, ItemState } from "@platform/contracts/content";

/**
 * The newsletter drafts, as content: the subject a reader will see and whether anybody sent it.
 *
 * The composer's store knows a draft exists in HubSpot; only HubSpot knows its subject and
 * whether it went out. When the collector is given the composer's env file it asks HubSpot,
 * read-only (GET one email). Without it, the item still says a draft exists and is unsent.
 */

type DraftRow = { newsletter_id: string; hubspot_email_id: string | null; status: string; last_error: string | null; created_at: string };
type UsageRow = { newsletter_id: string; kind: string; item_id: string };
export type HubspotEmail = { name?: string; subject?: string; state?: string; isPublished?: boolean; publishDate?: string };

/** A week's drafts go stale after this: an unsent issue older than this was not sent. */
export const SEND_WINDOW_DAYS = 7;
const SENT_STATES = new Set(["PUBLISHED", "SENT", "PROCESSING", "SCHEDULED", "PRE_PROCESSING"]);

export function newsletterState(row: DraftRow, email: HubspotEmail | null, now = Date.now()): ItemState | null {
  if (row.status === "DISCARDED") return null;
  if (row.status === "FAILED") return "failed";
  if (email && (email.isPublished || SENT_STATES.has(email.state ?? ""))) return "published";
  const age = now - Date.parse(row.created_at);
  return age > SEND_WINDOW_DAYS * 86_400_000 ? "unsent" : "needs_you";
}

export function newsletterItem(
  row: DraftRow,
  email: HubspotEmail | null,
  usage: UsageRow[],
  portal: string,
  now = Date.now(),
): ContentItemDraft | null {
  const state = newsletterState(row, email, now);
  if (!state) return null;
  const notes = usage
    .filter((entry) => entry.newsletter_id === row.newsletter_id && entry.kind === "listing")
    .map((entry) => `Listing featured: ${entry.item_id}`);
  const option = row.newsletter_id.match(/-([a-z])$/)?.[1];
  const sentAt = email?.publishDate && state === "published" ? email.publishDate : null;

  return {
    sourceRef: row.newsletter_id,
    lane: "newsletter",
    kind: "newsletter",
    customerKey: { system: "hubspot_portal", value: portal || "unknown" },
    state,
    title: email?.subject ?? email?.name ?? row.newsletter_id,
    body: email?.name ?? null,
    actionUrl: row.hubspot_email_id && portal ? `https://app.hubspot.com/email/${portal}/edit/${row.hubspot_email_id}/content` : null,
    reason:
      state === "needs_you"
        ? `Composed in HubSpot and not sent.${option ? ` This is option ${option.toUpperCase()} of this week's drafts: pick one and send it.` : ""}`
        : state === "unsent"
          ? "This week's draft was never sent."
          : state === "failed"
            ? row.last_error ?? "The composer recorded a failure."
            : null,
    channel: "email",
    happenedAt: new Date(Date.parse(sentAt ?? row.created_at)).toISOString(),
    notes,
  };
}

function hubspotToken(envFile: string): { token: string; base: string } | null {
  if (!envFile) return null;
  try {
    const lines = readFileSync(envFile, "utf8").split("\n");
    const get = (name: string) => lines.find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
    const token = get("HUBSPOT_ACCESS_TOKEN");
    return token ? { token, base: "https://api.hubapi.com" } : null;
  } catch {
    return null;
  }
}

async function fetchEmail(auth: { token: string; base: string }, id: string): Promise<HubspotEmail | null> {
  try {
    const response = await fetch(`${auth.base}/marketing/v3/emails/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${auth.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as HubspotEmail;
    return { name: body.name, subject: body.subject, state: body.state, isPublished: body.isPublished, publishDate: body.publishDate };
  } catch {
    return null;
  }
}

export async function readNewsletterContent(path: string, portal: string, envFile: string, since: Date): Promise<ContentItemDraft[]> {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    return [];
  }
  let rows: DraftRow[];
  let usage: UsageRow[];
  try {
    const exists = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='hubspot_newsletter_drafts'").get();
    if (!exists) return [];
    rows = database
      .prepare("SELECT newsletter_id, hubspot_email_id, status, last_error, created_at FROM hubspot_newsletter_drafts WHERE created_at >= ?")
      .all(since.toISOString()) as unknown as DraftRow[];
    const hasUsage = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='hubspot_newsletter_usage'").get();
    usage = hasUsage
      ? (database.prepare("SELECT newsletter_id, kind, item_id FROM hubspot_newsletter_usage").all() as unknown as UsageRow[])
      : [];
  } finally {
    database.close();
  }

  const auth = hubspotToken(envFile);
  const items: ContentItemDraft[] = [];
  for (const row of rows) {
    const email = auth && row.hubspot_email_id ? await fetchEmail(auth, row.hubspot_email_id) : null;
    const item = newsletterItem(row, email, usage, portal);
    if (item) items.push(item);
  }
  return items;
}
