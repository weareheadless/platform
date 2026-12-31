/**
 * Moving text never sends it. Text travels in memory (component state and a window event), never in
 * a URL, so a question the owner has not sent is not written to history, logs or a referrer.
 */
export const HANDOFF_MAX = 4000;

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
export type WebsiteSource = { source: string; designation: string; requestId: string };
export type AssistantOpenDetail = { ask?: string; siteId?: string } & Partial<WebsiteSource>;

export const ASSISTANT_OPEN = "assistant:open";

export function readOpenDetail(detail: unknown): { ask: string | null; siteId: string | null; transfer?: WebsiteSource } {
  const value = (detail ?? {}) as AssistantOpenDetail;
  const ask = typeof value.ask === "string" && value.ask.trim() ? value.ask : null;
  const siteId = typeof value.siteId === "string" && value.siteId ? value.siteId : null;
  const { source, designation, requestId } = value;
  if (source !== undefined || designation !== undefined || requestId !== undefined) {
    if (!ask || !siteId || typeof source !== "string" || !source || typeof designation !== "string" ||
        !designation || typeof requestId !== "string" || !requestId) return { ask: null, siteId: null };
    return { ask, siteId, transfer: { source, designation, requestId } };
  }
  return { ask, siteId };
}

/**
 * Whether a draft may fill the composer for the conversation on screen. A draft pinned to one
 * website never lands in another website's thread; an unpinned one (the record prompt) may.
 */
export function draftFits(draftSite: string | null, conversationSite: string | null): boolean {
  return conversationSite !== null && (draftSite === null || draftSite === conversationSite);
}
