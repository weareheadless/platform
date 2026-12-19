"use server";

/**
 * The assistant, from anywhere in the dashboard.
 *
 * The conversation is the site's own (chat_messages) — the same one the Website tab shows beside
 * the site — so asking from Today, SEO or Settings continues the thread rather than starting a
 * second assistant. The customer's newest ready site is the conversation's site.
 *
 * Two calls, not one: reading is what opening the panel does, and asking is a whole turn. Both
 * are behind `requireAccess`, and neither trusts a site id from the browser.
 */
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { enqueueSiteJob } from "@/lib/site-jobs";
import { readSite } from "@/lib/sites";
import { answerIfUnanswered, readMessages, saveOwnerMessage, siteIsWorking } from "@/lib/webmaster";

/** The conversation as the panel needs it: the messages, whether a turn is running, and what
 * the assistant still does not know about the business. */
async function conversation(customerId: string) {
  const database = await db();
  const site = await readSite(database, customerId);
  if (!site || site.status !== "ready") return null;
  const [messages, profile] = await Promise.all([readMessages(database, site.id), readProfile(database, customerId)]);
  return {
    siteId: site.id,
    siteName: site.name ?? site.id,
    messages,
    working: siteIsWorking(site, messages),
    gaps: recordGaps(profile),
  };
}

export async function readAssistantAction(customerId: string) {
  await requireAccess(customerId);
  return conversation(customerId);
}

export async function askAssistantAction(customerId: string, text: string) {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  if (!site || site.status !== "ready") return null;
  const body = text.trim().slice(0, 4000);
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
  return conversation(customerId);
}
