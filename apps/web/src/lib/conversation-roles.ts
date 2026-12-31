/**
 * Who the owner is talking to on each conversation surface, in one place, so every entry point
 * says the same thing. See docs/OWNER-COMMUNICATION.md.
 *
 * These lines describe what the code does today; they promise nothing a route does not enforce:
 * - the assistant (chat_messages, one thread per website) prepares changes: content as drafts the
 *   owner publishes (Content or Wix), code as a proposal the owner approves on its change page. It
 *   never publishes. What the owner tells it about the business is saved to the record directly;
 *   that is not a website change;
 * - the Marketing conversation (marketing_messages) records the owner's messages and confirmed
 *   knowledge for the marketing team; it changes nothing on the website;
 * - Leads shows visitors' messages and whether their notification email went out; nothing on the
 *   dashboard replies to a visitor.
 */
export type ConversationRole = "assistant" | "marketing" | "leads";

export const CONVERSATION_ROLES: Record<ConversationRole, { who: string; does: string }> = {
  assistant: {
    who: "Your assistant",
    does: "Prepares changes to your website and answers questions about it. Nothing goes live until you publish or approve it.",
  },
  marketing: {
    who: "Your marketing team",
    does: "Questions and notes for your marketing team. Nothing here changes your website.",
  },
  leads: {
    who: "Your visitors",
    does: "Messages from your website’s visitors. Nothing here replies to them; answer them yourself.",
  },
};

/** The assistant's subtitle: which website it is about, then what it may do. */
export function assistantScope(siteName: string | null | undefined): string {
  return siteName ? `About ${siteName} · changes wait for you` : "Changes wait for you";
}
