/**
 * Who answers a question asked in Ask, and how an unsent question moves between them.
 *
 * Ask offers one choice of responder, and each says only what its code does today:
 * - **website**: the selected website's site-agent thread (chat_messages). Changes wait for the owner.
 * - **marketing**: an owner message recorded in the Marketing conversation (marketing_messages) for
 *   the confirmed website. Only the designated marketing owner may record it. Nothing answers it
 *   automatically: team replies are not connected.
 * - **visitors**: the website's Leads inbox, opened as a page. Nothing is sent from there.
 *
 * Moving text never sends it. Text travels in memory (component state and a window event), never in
 * a URL, so a question the owner has not sent is not written to history, logs or a referrer.
 */
export type Responder = "website" | "marketing" | "visitors";

export const RESPONDERS: Record<Responder, { label: string; line: string }> = {
  website: {
    label: "Website agent",
    line: "Prepares changes to this website and answers questions about it. Nothing goes live until you publish or approve it.",
  },
  marketing: {
    label: "Marketing team",
    line: "Records your message in the Marketing conversation for this website. Nothing replies automatically; team replies are not connected yet.",
  },
  visitors: {
    label: "Visitor messages",
    line: "Messages your website’s visitors sent. Open them in Leads; nothing is sent from there.",
  },
};

export const RESPONDER_ORDER: Responder[] = ["website", "marketing", "visitors"];

/** The longest message either thread stores; a longer draft is refused, never cut silently. */
export const HANDOFF_MAX = 4000;

/** The exact words that would be recorded, or why they cannot be. */
export function handoffText(raw: unknown): { ok: true; body: string } | { ok: false; reason: "empty" | "too_long" } {
  const body = typeof raw === "string" ? raw.trim() : "";
  if (!body) return { ok: false, reason: "empty" };
  if (body.length > HANDOFF_MAX) return { ok: false, reason: "too_long" };
  return { ok: true, body };
}

/**
 * A website-change request written from a Marketing finding, for the owner to read and edit in Ask.
 * It quotes the team's own words; the owner decides whether to send it.
 */
export function websiteChangeDraft(finding: { title: string; observation?: string | null; change?: string | null }): string {
  const lines = [`From the marketing review, “${finding.title.trim()}”.`];
  if (finding.observation?.trim()) lines.push(`The team observed: ${finding.observation.trim()}`);
  if (finding.change?.trim()) lines.push(`What the team would do: ${finding.change.trim()}`);
  lines.push("Prepare the website change this needs as a draft for me to review. Don’t publish anything.");
  return lines.join("\n");
}

/** What the `assistant:open` event may carry. `siteId` pins a draft to the website it was written for. */
export type AssistantOpenDetail = { ask?: string; siteId?: string };

export const ASSISTANT_OPEN = "assistant:open";

export function readOpenDetail(detail: unknown): { ask: string | null; siteId: string | null } {
  const value = (detail ?? {}) as { ask?: unknown; siteId?: unknown };
  const ask = typeof value.ask === "string" && value.ask.trim() ? value.ask : null;
  const siteId = typeof value.siteId === "string" && value.siteId ? value.siteId : null;
  return { ask, siteId };
}

/**
 * Whether a draft may fill the composer for the conversation on screen. A draft pinned to one
 * website never lands in another website's thread; an unpinned one (the record prompt) may.
 */
export function draftFits(draftSite: string | null, conversationSite: string | null): boolean {
  return conversationSite !== null && (draftSite === null || draftSite === conversationSite);
}
