import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type { ContentItemDraft, ItemState } from "@platform/contracts/content";

/**
 * The newsletter drafts, as content: the subject a reader will see and whether anybody sent it.
 *
 * The composer's store knows a draft exists in HubSpot; only HubSpot knows its subject, preview
 * text, updated-at and whether it went out. The collector reads that through the composer's own
 * token path (read-only GET), and a draft is "published" only when HubSpot says PUBLISHED with a
 * publish date. Without the env file, the item still says a draft exists and is not sent.
 */

type DraftRow = { newsletter_id: string; hubspot_email_id: string | null; status: string; last_error: string | null; created_at: string };
type UsageRow = { newsletter_id: string; kind: string; item_id: string };
export type HubspotEmail = {
  id?: string | number;
  name?: string;
  subject?: string;
  state?: string;
  isPublished?: boolean;
  publishDate?: string;
  publishedAt?: string;
  updatedAt?: string;
  previewText?: string;
  archived?: boolean;
  content?: { widgets?: Record<string, { body?: { value?: unknown } }> };
  to?: { contactIds?: unknown; contactLists?: { include?: string[]; exclude?: string[] } | string[] } & Record<string, unknown>;
};

export type HubspotAuth = { token: string; base: string };

export type HubspotResponse = { ok: boolean; status: number; body: unknown };

/** A week's drafts go stale after this: an unsent issue older than this was not sent. */
export const SEND_WINDOW_DAYS = 7;

export function hubspotAuth(envFile: string): HubspotAuth | null {
  if (!envFile) return null;
  try {
    const lines = readFileSync(envFile, "utf8").split("\n");
    const get = (name: string) =>
      lines.find((line) => line.startsWith(`${name}=`))?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
    const token = get("HUBSPOT_ACCESS_TOKEN");
    if (!token) return null;
    const base = (get("HUBSPOT_API_BASE_URL") || "https://api.hubapi.com/marketing/emails/2026-09").replace(/\/+$/, "");
    return { token, base };
  } catch {
    return null;
  }
}

export async function hubspotRequest(
  auth: HubspotAuth,
  method: string,
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<HubspotResponse> {
  const response = await fetchImpl(`${auth.base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${auth.token}`,
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
  }
  return { ok: response.ok, status: response.status, body: parsed };
}

/** "Sent" is HubSpot's own PUBLISHED state with a publish date, never a schedule or a hope. */
export function isSentEmail(email: HubspotEmail | null | undefined): boolean {
  if (!email) return false;
  return email.isPublished !== false && email.state === "PUBLISHED" && Boolean(email.publishedAt || email.publishDate);
}

export function sentDateOf(email: HubspotEmail | null | undefined): string | null {
  if (!isSentEmail(email)) return null;
  return email!.publishedAt || email!.publishDate || null;
}

export function newsletterState(row: DraftRow, email: HubspotEmail | null, now = Date.now()): ItemState | null {
  if (row.status === "DISCARDED") return null;
  if (row.status === "FAILED") return "failed";
  if (isSentEmail(email)) return "published";
  const age = now - Date.parse(row.created_at);
  return age > SEND_WINDOW_DAYS * 86_400_000 ? "unsent" : "needs_you";
}

export function previewTextOf(email: HubspotEmail | null | undefined): string | null {
  if (!email) return null;
  if (typeof email.previewText === "string" && email.previewText.trim()) return email.previewText.trim().slice(0, 1000);
  const widgets = email.content?.widgets;
  const value = widgets?.preview_text?.body?.value;
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 1000) : null;
}

export function newsletterGroupKey(newsletterId: string): string {
  return newsletterId.replace(/-[a-z]$/i, "") || newsletterId;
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
  const sentAt = state === "published" ? sentDateOf(email) : null;
  const externalId = email?.id != null && String(email.id) ? String(email.id) : row.hubspot_email_id;

  return {
    sourceRef: row.newsletter_id,
    lane: "newsletter",
    kind: "newsletter",
    customerKey: { system: "hubspot_portal", value: portal || "unknown" },
    state,
    title: email?.subject ?? email?.name ?? row.newsletter_id,
    body: email?.name ?? null,
    actionUrl: externalId && portal ? `https://app.hubspot.com/email/${portal}/edit/${externalId}/content` : null,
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
    externalId: externalId ?? null,
    externalUpdatedAt: email?.updatedAt ?? null,
    groupKey: newsletterGroupKey(row.newsletter_id),
    previewText: previewTextOf(email),
    publishedAt: sentAt ? new Date(Date.parse(sentAt)).toISOString() : null,
  };
}

type EmailFetch = { kind: "ok"; email: HubspotEmail } | { kind: "missing" } | { kind: "error" };

async function fetchEmail(auth: HubspotAuth, id: string, fetchImpl: typeof fetch = fetch): Promise<EmailFetch> {
  try {
    const response = await hubspotRequest(auth, "GET", `/${encodeURIComponent(id)}`, undefined, fetchImpl);
    if (response.status === 404) return { kind: "missing" };
    if (!response.ok) return { kind: "error" };
    const body = response.body as HubspotEmail;
    return { kind: "ok", email: body };
  } catch {
    return { kind: "error" };
  }
}

export async function readNewsletterContent(
  path: string,
  portal: string,
  envFile: string,
  since: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<ContentItemDraft[]> {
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

  const auth = hubspotAuth(envFile);
  const items: ContentItemDraft[] = [];
  for (const row of rows) {
    let email: HubspotEmail | null = null;
    if (auth && row.hubspot_email_id) {
      const fetched = await fetchEmail(auth, row.hubspot_email_id, fetchImpl);
      // A draft HubSpot no longer returns was archived or removed by hand: leave the platform's
      // last readback in place instead of overwriting its subject with the composer's row id.
      if (fetched.kind === "missing") continue;
      if (fetched.kind === "ok") email = fetched.email;
    }
    const item = newsletterItem(row, email, usage, portal);
    if (item) items.push(item);
  }
  return items;
}
