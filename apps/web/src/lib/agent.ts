/**
 * One assistant, one conversation.
 *
 * The owner meets the assistant before their site exists and keeps talking to the same one
 * afterwards. Three things make that true rather than a claim:
 *
 * - **The record is the memory.** The business record written by the intake is carried into every
 *   later prompt, so nothing is asked twice and a correction outlives the conversation that made
 *   it — instead of the assistant re-deriving the business from a brief it was handed once.
 * - **The conversation carries over.** When the site is made, the intake's messages are written
 *   into the site's own chat, so the thread continues rather than starting again with "your site
 *   is online".
 * - **The assistant keeps the record while it works.** A fact the owner corrects in chat is
 *   written back through `record_update`, so the next turn, the SEO lane and Editorial all read
 *   the same words.
 *
 * Everything here is pure, so the rules above are pinned by tests rather than by a prompt.
 */
import type { BusinessProfile, IntakeMessage, ProfilePatch } from "./profile";
import { gapSentence, recordGaps } from "./record";

/** One message of a conversation being carried from the intake into a site's chat. */
export type CarriedMessage = { role: "user" | "assistant"; body: string; created_at: string };

/**
 * The brief is the longest part of the memory and is read on every turn: this much of it is
 * enough to carry the business, and the rest stays in the record where the build reads it whole.
 */
const MEMORY_BRIEF_CHARS = 1_200;

/** How much of the intake conversation is carried into the site's chat. */
const CARRY_MESSAGES = 40;
const CARRY_CHARS = 24_000;

/**
 * What the assistant knows about the business, as the owner said it.
 *
 * Read into the system prompt of every turn, so the memory is the record rather than the
 * transcript: a conversation can grow without the prompt growing with it.
 */
export function recordMemory(profile: BusinessProfile | null): string {
  const gaps = recordGaps(profile);
  const lines: string[] = [];
  if (profile) {
    if (profile.name) lines.push(`Business: ${profile.name}`);
    if (profile.brief) lines.push(`The business, in the owner's words: ${profile.brief.trim().slice(0, MEMORY_BRIEF_CHARS)}`);
    if (profile.market) lines.push(`Where: ${profile.market}`);
    if (profile.audience) lines.push(`Who it is for: ${profile.audience}`);
    if (profile.brand_voice) lines.push(`How it should sound: ${profile.brand_voice}`);
    if (profile.services.length) lines.push(`What they offer: ${profile.services.join("; ")}`);
    if (profile.topics.length) lines.push(`What customers ask: ${profile.topics.join("; ")}`);
    if (profile.goals.length) lines.push(`What the site should do: ${profile.goals.join("; ")}`);
    if (profile.facts.length) lines.push(`Facts the owner gave (the only ones you may use): ${profile.facts.join("; ")}`);
    if (profile.language) lines.push(`The language the owner writes in: ${profile.language}`);
  }
  // A gap is not a fact about the business: it is something the owner has not told us yet. It is
  // asked for only when the work at hand needs it — never as a closing question, which is what
  // turned every turn into an interrogation while the request itself went unanswered.
  const missing = gaps.length
    ? `\n\nYou do not yet know ${gapSentence(gaps)}. Ask for one of these only when the answer is needed to do what the owner just asked, one short question at a time, in the owner's language; save each answer with record_update as soon as they give it. Never close a turn with a question for the record, and never ask for something the request does not need: an incomplete record is normal, unanswered work is not.`
    : "";
  // Facts are optional for the owner but not for a writer: nothing may be stated that is not
  // here, so an empty list is an invitation, never a question the chat keeps asking.
  const noFacts = profile && !profile.facts.length
    ? "\n\nNo facts are on record yet — hours, delivery, prices, anything they want said as it is. If the owner mentions one, save it with record_update; a writer may only state what is in the record."
    : "";
  if (!lines.length) {
    return missing
      ? `\n\nYou have no business record for this owner yet: what you know about the business is only what is in this conversation.${missing}${noFacts}`
      : "";
  }
  return `

What this business is, from the owner's first conversation. This is your memory, not a summary you may rewrite:
${lines.join("\n")}

These are the owner's own words: never contradict them, and never add a fact they did not give. When they correct one ("we're closed on Mondays now"), write it back with record_update before you answer, so every later turn, the writing and the SEO lane work from the corrected record. Say what you saved, in their words — never invent a reason the system needed it.${missing}${noFacts}`;
}

/**
 * The intake conversation, in the shape the site's chat stores.
 *
 * The end of the conversation is what matters, so the oldest messages are dropped when there are
 * too many — never a message's ending: a cut sentence is the one thing a chat must not show.
 */
export function carriedConversation(messages: IntakeMessage[]): CarriedMessage[] {
  const mapped: CarriedMessage[] = messages
    .filter((message) => message.body.trim())
    .map((message) => ({
      role: message.role === "owner" ? "user" : "assistant",
      body: message.body.trim(),
      created_at: message.created_at,
    }));
  const kept: CarriedMessage[] = [];
  let chars = 0;
  for (let index = mapped.length - 1; index >= 0; index -= 1) {
    const message = mapped[index]!;
    if (kept.length >= CARRY_MESSAGES || chars + message.body.length > CARRY_CHARS) break;
    kept.unshift(message);
    chars += message.body.length;
  }
  return kept;
}

/** The words a correction to the record is answered with, when it is not about the site. */
export const RECORD_TOOL = {
  type: "function",
  function: {
    name: "record_update",
    description:
      "Correct the business record: the facts you, the writing and the SEO lane work from. Use it the moment the owner corrects or adds something about the business itself — its name, who it is for, where it works, how it should sound, what it offers, or a fact such as opening hours. Send only the fields that changed; a list is sent complete, keeping every entry the owner has not changed. Never use it to store a request about the site, and never write a value the owner did not give.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "The business name, as the owner writes it" },
        audience: { type: "string", description: "Who it is for, in the owner's words" },
        market: { type: "string", description: "The town or area they work in, or 'online'" },
        brand_voice: { type: "string", description: "How it should sound, in the owner's words" },
        services: { type: "array", items: { type: "string" }, description: "The complete list of what people can buy or book" },
        topics: { type: "array", items: { type: "string" }, description: "The complete list of questions customers ask" },
        goals: { type: "array", items: { type: "string" }, description: "The complete list of what the site should do for them" },
        facts: { type: "array", items: { type: "string" }, description: "The complete list of short facts the owner gave (opening hours, 'we don't deliver')" },
      },
    },
  },
};

const TEXT_FIELDS = ["name", "audience", "market", "brand_voice"] as const;
const LIST_FIELDS = ["services", "topics", "goals", "facts"] as const;

/**
 * What one record_update call may change.
 *
 * A field the owner did not mention is left out, so it stays as it was — the tool never rewrites
 * the whole record from a message about one thing. An empty string is refused rather than saved
 * as a cleared value: "say nothing" and "clear this" are different corrections, and only the
 * second one, said plainly, should empty a field.
 */
export function recordPatch(args: Record<string, unknown>): { patch: ProfilePatch; changes: string[] } | { error: string } {
  const patch: ProfilePatch = {};
  const changes: string[] = [];
  for (const field of TEXT_FIELDS) {
    if (!(field in args)) continue;
    const value = args[field];
    if (value === null) {
      patch[field] = null;
      changes.push(field);
      continue;
    }
    if (typeof value !== "string") return { error: `${field} must be text` };
    const text = value.replace(/\s+/g, " ").trim();
    if (!text) return { error: `${field} was empty; leave it out to keep it as it is` };
    patch[field] = text;
    changes.push(field);
  }
  for (const field of LIST_FIELDS) {
    if (!(field in args)) continue;
    const value = args[field];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      return { error: `${field} must be a list of short statements` };
    }
    patch[field] = (value as string[]).map((entry) => entry.replace(/\s+/g, " ").trim()).filter(Boolean);
    changes.push(field);
  }
  if (!changes.length) return { error: "nothing was given; send only the fields the owner changed" };
  return { patch, changes };
}
