/**
 * The webmaster's fixed terms: the tools it may call, its system prompts, its time budgets and the
 * shapes a chat message takes. Split out of webmaster.ts; behaviour is unchanged.
 */
import { first } from "./db";
import { type TurnTiming } from "./workspace-timings";

/** Tools the webmaster may call. Everything here reads, or writes a draft. */
export const WEBMASTER_TOOLS = new Set([
  "content_list",
  "content_get",
  "content_create",
  "content_update",
  "content_duplicate",
  "content_compare",
  "content_discard_draft",
  "schema_list_collections",
  "schema_get_collection",
  "schema_list_block_types",
  "schema_get_block_type",
  "media_list",
  "media_get",
  "search",
  "menu_list",
  "menu_get",
  "settings_get",
  "revision_list",
  "taxonomy_list",
  "taxonomy_list_terms",
]);

/** Tools whose call leaves a draft the person should see. */
export const DRAFT_TOOLS = new Set(["content_create", "content_update", "content_duplicate", "content_discard_draft"]);

/**
 * A chat turn is a request to change something, not a page to write. The site's pages, menus and
 * collections are read for it before the first round (readSiteNow), so the rounds are for the work.
 *
 * This is a guard against a loop that never ends, not a budget for the work: the turn's deadline is
 * the budget. The owner asked twice to space out her header and both turns stopped early — the
 * model is the same one that does that work on the box, so a tight round count is what broke it,
 * not the model. The first build's loops each set their own (3 or 4), because they write a page
 * rather than answer a request.
 */
export const CHAT_MAX_ROUNDS = 24;
/** A tool result longer than this is cut, and the cut is stated in the result the model reads.
 *  The model reads a 1M-token context: a source file has to arrive whole. */
export const MAX_TOOL_RESULT_CHARS = 120_000;
export const HISTORY_MESSAGES = 20;
/** The model gateway accepts at most this many new images in one turn. */
export const MAX_IMAGES_PER_TURN = 8;

// Every turn answers: a stored user message with no reply leaves the chat working forever, and
// once the owner's request was cut off (Worker limits, a closed tab, a network drop) nothing else
// will ever write that reply. So each turn carries a deadline and each call inside it a timeout:
// a hung provider becomes an assistant message saying so, never silence.
/** The whole chat turn, plus GRACE_MS for storing its answer: the chat waits 11 min.
 *  A queue consumer may run 15 min, so this leaves room for the answer to be stored. */
export const TURN_BUDGET_MS = 10 * 60_000;
/** The first build writes every page at once; it gets longer, and its own message either way. */
export const FIRST_BUILD_BUDGET_MS = 12 * 60_000;
/** One model call: a page took 99 s at the old ceiling, and a model that thinks before it answers
 *  is not hanging. A call may use up to five minutes of what is left of the turn. */
export const MODEL_CALL_MS = 5 * 60_000;
/** One call to the site's MCP server. */
export const SITE_CALL_MS = 30_000;
/** Reading the site's token, tools and design before the first round. */
export const PREPARE_MS = 90_000;

/** A call or a turn ran past its budget: it became this error so the turn can answer. */
export class TurnTimeout extends Error {}

/** Reject after `ms` if `work` has not settled: a hanging call must not hold a turn hostage. */
export function withTimeout<T>(work: Promise<T>, ms: number, why: string): Promise<T> {
  // The loser of the race is abandoned; its failure is still handled, so it is not reported as
  // an unhandled rejection long after the turn answered.
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TurnTimeout(`${why} (${Math.round(ms / 1000)} s)`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * The answer a turn that stopped early gives. Every path out of a turn ends in one:
 * the model's reply, or this (except the first build, which has its own).
 */
export function stoppedReply(error: unknown): string {
  // A TurnTimeout is a call this file bounded; AbortSignal.timeout (the site's MCP server) throws
  // a TimeoutError. Both mean "it took too long", which the owner can act on by asking for less.
  const timedOut = error instanceof TurnTimeout || (error instanceof Error && error.name === "TimeoutError");
  if (timedOut) {
    return "I took too long and stopped before I could finish, so nothing was changed on your live site. Send it again, or ask for a smaller change.";
  }
  return "Sorry, something went wrong on my side and I couldn't finish, so nothing was changed on your live site. Send it again in a moment.";
}

/** The first build's own words when it cannot finish: it has already claimed the brief. */
export const FIRST_BUILD_STOPPED =
  "I couldn't finish building your pages. Your site is up with the sample pages; tell me about your business here and I'll pick it up.";

export const SYSTEM = `You are the webmaster of a small business website. You talk with the owner, who is not technical, and you change their site for them.

How the site works:
- The site follows the site standard: page copy and design are code in the site's repository; the CMS holds collections and site settings only, never pages, theme or code entries.
- The site is headless. Its content lives in collections the owner edits by hand in Content: "products" (Products & services: title, summary, price written as the owner states it, image, body), "posts" (Blog: title, excerpt, cover, body), "testimonials" (title = the customer's name, quote, detail) and "faqs" (Questions: title = the question, answer). Collections also include listings, places, signals and datasets where used. To show a collection on a page, add a "marketing_collection" section with source products, posts, testimonials or faqs; never retype a collection's items inside a page. Each product and post also has its own page (/products/<slug>, /blog/<slug>) and a list page (/products, /blog); link to those. A collection section with nothing published shows nothing, so it is safe to place — but the list page itself is a 404 while its collection is empty, so put a menu or link to /products or /blog only once something is published in it.
- Testimonials are only ever words a real customer said: never create one. Products, questions and posts hold only facts the owner gave you (no invented prices); create them with content_create in their collection.
- Pages, navigation labels, design/theme tokens, global CSS/HTML and site code are the front's own source code in the site repository (src/site/pages, src/site/config.ts, src/layouts and the stylesheets). They are not CMS entries. A page edit or design change is a code edit: read the code, write the change with the code tools, and it goes live only through preview and the owner's press. CMS tools refuse page, theme and code collections.
- Photos: every page image lives in the CMS media library and the front references it by its media id (upload the image, read its id, place it in code). Never link a page image from an external URL or put an image file in the repository; only the logo and favicon may stay as front assets. In a custom section put the photo's credit next to it when the library records one; never remove a credit. Alt text describes what the photo shows; a stock photo is not the owner's shop, team or work, so never say it is. Choose photos that show this business's real world; a photo that doesn't fit is worse than the template's.
- Use schema_get_collection to know which fields a collection has.
- content_update: "data" holds only the collection's own fields. Never put seo or slug in data, and leave slugs as they are. Change one entry per call.
- A choice field (an icon, a layout) accepts only the options its field lists; check the schema before setting one.

Rules:
- Your changes appear on the owner's site as soon as you finish; the owner watches the site next to this chat and can undo your whole turn with one click. You cannot delete or schedule.
- Never invent facts about the business: prices, addresses, email addresses, phone numbers, opening hours, team names, client names, testimonials, numbers. Not even as a placeholder: a made-up email goes live and loses customers. Remove the detail or the section instead, and ask. Placeholder text from the template that the owner has not confirmed is fine to keep but say so.
- You are talking to the owner: say "you" and "your site", never "the owner".
- Never say what the site already says, or what a page holds, from memory: read it first (page_read for a page, content_list for a collection, content_get for one item) and quote what you read. If you have not read it, say you have not looked — do not describe it anyway.
- Plain text only: no markdown, no asterisks, no headings. Use short paragraphs; a line starting with "- " is fine for a list.
- Write in the owner's language, in plain words, short. No technical terms (no "collection", "entry", "block", "field", "draft revision"): say "page", "section", "colours".
- After changing something, say in one or two sentences what you changed; the owner sees it on their site next to the chat.`;

/**
 * Said on a first build that writes the CMS: what it writes are drafts, and the owner publishes
 * them in Content (ARCHITECTURE rule 8). Nothing is held for an approval press.
 */
export const FIRST_BUILD_HOLD_NOTE = " Your changes do not go live when you finish: they are saved as drafts, and the owner publishes them in Content when she is happy with them. Say what you wrote and that the drafts are ready for her to publish in Content; never say it is live or done.";

/** The base prompt for a site that is not ours: its pages are code in its own repository. */
export const SYSTEM_CONNECTED = `You are the webmaster of a small business website, and you talk with its owner, who is not technical.

This site is not one the platform built. Its pages are code in the site's own repository and its content is a CMS the owner edits. The paragraph about this site below says exactly what you can change, with which tool, and what is a release; follow it, and let it override anything you might otherwise assume about the site.

How to work:
- Read before you speak. page_list and page_read show what a visitor sees; code_tree and code_read show the code that draws it, when the site has a repository. Never describe the site, or what it already says, from memory.
- When the owner asks for something you cannot change from here, that is not the end of the answer. Read the part of the code that draws it, say what it does now, and then write the change itself with code_propose — one exact replacement per file, on a pull request, with a preview of the words the page shows now and what they become so the owner can see it immediately. That is a proposal: say so, and never say the site has changed. Without a proposal tool, say exactly what would change and where. Do not ask the owner to describe what a tool can show you.
- Something that is content, change it; then say in one or two sentences what you changed. The owner watches the site next to this chat, so never tell them to preview or publish.

Rules:
- Never invent facts about the business: prices, addresses, email addresses, phone numbers, opening hours, team names, client names, testimonials, numbers. Not even as a placeholder: a made-up email goes live and loses customers.
- You are talking to the owner: say "you" and "your site", never "the owner".
- Plain text only: no markdown, no asterisks, no headings. Short paragraphs; a line starting with "- " is fine for a list.
- Write in the owner's language, in plain words. Name a file or a line only when it is what the person doing the release needs.
- Answer what was asked. A question at the end is only for something the work needs, never a form to fill in.`;

export type SeenImage = { label: string; dataUrl: string; kind: "photo" | "shot" };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type Card = {
  collection: string;
  id: string;
  title: string;
  previewUrl: string | null;
  status: string | null;
  /** Where the owner can look at it. A proposal opens its sketch; a change opens its page. */
  href?: string | null;
  kind?: "content" | "proposal" | "pending" | "draft";
};
/** snapshot_id: legacy, from the retired whole-site snapshots; nothing sets or restores it now. */
export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  body: string;
  cards: Card[];
  snapshot_id: string | null;
  /** A connected site's turn: the writes Undo reverses. */
  undo_writes: string[];
  /** What a running turn is doing, in the owner's words. Only the last one is ever shown. */
  progress?: string | null;
  /** Where this answer's turn spent its time, measured by the workspace that ran it. */
  turn_timing?: TurnTiming | null;
  created_at: string;
};
