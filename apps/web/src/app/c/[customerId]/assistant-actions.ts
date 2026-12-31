"use server";

/**
 * The assistant, from anywhere in the dashboard.
 *
 * The conversation is the selected website's own (chat_messages), the same one the Website tab
 * shows beside that site, so asking from Today, Marketing or Settings continues that site's thread.
 *
 * Two calls, not one: reading is what opening the panel does, and asking is a whole turn. Both
 * are behind `requireAccess`. The site id the browser sends is a request: `resolveAssistantSite`
 * honours it only for this customer's own ready website, and refuses rather than choosing a
 * sibling. Nothing here publishes; a turn's drafts and proposals wait for the owner.
 */
import { resolveAssistantSite, type AssistantSiteChoice } from "@/lib/assistant-site";
import { requireAccess } from "@/lib/auth";
import type { D1Database } from "@/lib/d1";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { recordGaps, type RecordGap } from "@/lib/record";
import { enqueueSiteJob } from "@/lib/site-jobs";
import type { SiteRow } from "@/lib/sites";
import { answerIfUnanswered, readMessages, saveOwnerMessage, siteIsWorking } from "@/lib/webmaster";

export type AssistantView =
  | {
      kind: "conversation";
      /** The site the browser asked about (null: none selected); the panel drops a view for another. */
      requested: string | null;
      siteId: string;
      siteName: string;
      messages: Awaited<ReturnType<typeof readMessages>>;
      working: boolean;
      gaps: RecordGap[];
    }
  | {
      kind: "choose";
      requested: string | null;
      reason: "none" | "choose" | "unknown" | "not_ready";
      sites: AssistantSiteChoice[];
      gaps: RecordGap[];
    };

function requestedOf(siteId: unknown): string | null {
  return typeof siteId === "string" ? siteId : null;
}

/** The conversation as the panel needs it: the messages, whether a turn is running, and what
 * the assistant still does not know about the business. */
async function conversation(database: D1Database, customerId: string, site: SiteRow, requested: string | null): Promise<AssistantView> {
  const [messages, profile] = await Promise.all([readMessages(database, site.id), readProfile(database, customerId)]);
  return {
    kind: "conversation",
    requested,
    siteId: site.id,
    siteName: site.name ?? site.id,
    messages,
    working: siteIsWorking(site, messages),
    gaps: recordGaps(profile),
  };
}

async function refusal(database: D1Database, customerId: string, requested: string | null,
  resolved: Extract<Awaited<ReturnType<typeof resolveAssistantSite>>, { ok: false }>): Promise<AssistantView> {
  const profile = await readProfile(database, customerId);
  return { kind: "choose", requested, reason: resolved.reason, sites: resolved.sites, gaps: recordGaps(profile) };
}

export async function readAssistantAction(customerId: string, siteId: string | null = null): Promise<AssistantView> {
  await requireAccess(customerId);
  const database = await db();
  const requested = requestedOf(siteId);
  const resolved = await resolveAssistantSite(database, customerId, siteId);
  if (!resolved.ok) return refusal(database, customerId, requested, resolved);
  return conversation(database, customerId, resolved.site, requested);
}

export async function askAssistantAction(customerId: string, siteId: string | null, text: string): Promise<AssistantView> {
  const session = await requireAccess(customerId);
  const database = await db();
  const requested = requestedOf(siteId);
  const resolved = await resolveAssistantSite(database, customerId, siteId);
  // No site, a sibling's id, a foreign id or a site that is not ready: nothing is stored or queued.
  if (!resolved.ok) return refusal(database, customerId, requested, resolved);
  const site = resolved.site;
  const body = typeof text === "string" ? text.trim() : "";
  if (body.length > 4000) throw new Error("Shorten your message to 4000 characters or fewer.");
  if (body) {
    // Store the words, then hand the turn to the queue and answer this call at once. A chat turn
    // runs model rounds for up to four minutes; holding the panel's request for it left the send
    // button greyed and the conversation looking stuck. The panel reads the conversation while
    // the turn runs and shows the reply when it lands.
    const messageId = await saveOwnerMessage(database, site.id, body, session.sub);
    try {
      await enqueueSiteJob({ kind: "chat-turn", siteId: site.id, author: session.sub, messageId });
    } catch (error) {
      console.error("[assistant] could not queue the turn", error);
      await answerIfUnanswered(database, site.id, "Sorry, something went wrong on my side and I couldn't start. Nothing was changed on your site. Try again in a moment.");
    }
  }
  return conversation(database, customerId, site, requested);
}
