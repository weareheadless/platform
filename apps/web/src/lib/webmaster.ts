/**
 * The webmaster: a chat that changes a hosted site through the site's own MCP server.
 *
 * Runs on the app Worker; no shell, no build. The model writes drafts with the site's own
 * tools; when its turn ends, code saves the whole site (a snapshot) and publishes every entry
 * it touched, so the owner sees the change on their site at once. Undo restores that
 * snapshot. Publishing, deleting, scheduling and schema changes are never offered to the model.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { siteApi, siteNames, type SigningJwk } from "@platform/sites";

import { recordMemory, recordPatch, RECORD_TOOL, type CarriedMessage } from "./agent";
import { CONTENT_JOB_ROUTING_RULE, CONTENT_JOB_TOOL, queueContentJobFromAgent } from "./content-job-routing";
import { contentJobQueue } from "./content-jobs";
import { syncProfile } from "./context-sync";
import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import { requireSetting } from "./env";
import { llmSession, type Completion } from "./llm";
import { designPhotoTools, enqueuePhotoDownload, flushPhotoDownloads, PHOTO_TOOL_NAMES, PHOTO_TOOLS, photoTools } from "./photos";
import { readProfile, createProfile, saveProfile, type BusinessProfile } from "./profile";
import { runRecordStep } from "./record-step";
import { dashboardSnapshot, readDashboardFacts } from "./dashboard-context";
import { readBriefing } from "./turn-briefing";
import { selectorsOf, shootPreview, type PreviewShot } from "./preview-shot";
import { LEDGER_TOOL, readLedger } from "./ledger";
import { publishEntry, readEntryView } from "./site-publish";
import { readDesigns, setIndexable, siteMcpToken, type SiteRow } from "./sites";
import { createProposal, latestProposal, latestWorkspaceProposal, readProposal, setProposalRevision } from "./code-proposals";
import { askSiteAgent, prepareWorkspaceRevision, readAgentTurn, readCurrentPreparedRevision, readRevisionSnapshot, readSiteAgent, requestWixPreview, saveSiteAgent, type SiteAgent, type WorkingCopy } from "./site-agent-api";
import { jobElapsedMs, jobPhases, jobToolCount, turnTiming, type JobTimings, type TurnTiming } from "./workspace-timings";
import { latestRelease, releaseLine, type SiteRelease } from "./site-release";
import { patchPage } from "./code-preview";
import { appOrigin } from "./preview-assets";
import { frameToken } from "./preview-frame-token";
import { readRevision, shortIdentity, type PreviewRevision } from "./preview-revision";
import { claimFailedReviewPreviewRetry, currentReviewForChange, freezeReview, isRetryablePreviewFailure, recordFailedReview, releaseFailedReviewPreviewRetry, restoreReviewContent, settleReview, type SiteReview } from "./site-reviews";
import { wixNativePreviewUrl } from "./change-view";
import { buildReviewContent } from "./review-content";
import { workingLine } from "./working-lines";
import { createPending, describeCalls, holdDrafts, menuStateForWrite } from "./site-pending";
import { firstSentence } from "./site-history";
import { connectorFor, type Connector, type HeldCall } from "./site-connector";
import { mcp } from "./site-mcp";
import { takeSnapshot } from "./snapshots";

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
  "menu_set_items",
  "menu_update",
  "settings_get",
  "revision_list",
  "taxonomy_list",
  "taxonomy_list_terms",
]);

/** Tools whose call leaves a draft the person should see. */
const DRAFT_TOOLS = new Set(["content_create", "content_update", "content_duplicate", "content_discard_draft"]);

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
const CHAT_MAX_ROUNDS = 24;
/** A tool result longer than this is cut, and the cut is stated in the result the model reads.
 *  The model reads a 1M-token context: a source file has to arrive whole. */
const MAX_TOOL_RESULT_CHARS = 120_000;
const HISTORY_MESSAGES = 20;
/** The model gateway accepts at most this many new images in one turn. */
const MAX_IMAGES_PER_TURN = 8;

// Every turn answers: a stored user message with no reply leaves the chat working forever, and
// once the owner's request was cut off (Worker limits, a closed tab, a network drop) nothing else
// will ever write that reply. So each turn carries a deadline and each call inside it a timeout:
// a hung provider becomes an assistant message saying so, never silence.
/** The whole chat turn, plus GRACE_MS for storing its answer: the chat waits 11 min.
 *  A queue consumer may run 15 min, so this leaves room for the answer to be stored. */
const TURN_BUDGET_MS = 10 * 60_000;
/** The first build writes every page at once; it gets longer, and its own message either way. */
const FIRST_BUILD_BUDGET_MS = 12 * 60_000;
/** One model call: a page took 99 s at the old ceiling, and a model that thinks before it answers
 *  is not hanging. A call may use up to five minutes of what is left of the turn. */
const MODEL_CALL_MS = 5 * 60_000;
/** One call to the site's MCP server. */
const SITE_CALL_MS = 30_000;
/** Reading the site's token, tools and design before the first round. */
const PREPARE_MS = 90_000;

/** A call or a turn ran past its budget: it became this error so the turn can answer. */
class TurnTimeout extends Error {}

/** Reject after `ms` if `work` has not settled: a hanging call must not hold a turn hostage. */
function withTimeout<T>(work: Promise<T>, ms: number, why: string): Promise<T> {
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
function stoppedReply(error: unknown): string {
  // A TurnTimeout is a call this file bounded; AbortSignal.timeout (the site's MCP server) throws
  // a TimeoutError. Both mean "it took too long", which the owner can act on by asking for less.
  const timedOut = error instanceof TurnTimeout || (error instanceof Error && error.name === "TimeoutError");
  if (timedOut) {
    return "I took too long and stopped before I could finish, so nothing was changed on your live site. Send it again, or ask for a smaller change.";
  }
  return "Sorry, something went wrong on my side and I couldn't finish, so nothing was changed on your live site. Send it again in a moment.";
}

/** The first build's own words when it cannot finish: it has already claimed the brief. */
const FIRST_BUILD_STOPPED =
  "I couldn't finish building your pages. Your site is up with the sample pages; tell me about your business here and I'll pick it up.";

const SYSTEM = `You are the webmaster of a small business website. You talk with the owner, who is not technical, and you change their site for them.

How the site works:
- The site is headless. Its content lives in collections the owner edits by hand in Content: "products" (Products & services: title, summary, price written as the owner states it, image, body), "posts" (Blog: title, excerpt, cover, body), "testimonials" (title = the customer's name, quote, detail) and "faqs" (Questions: title = the question, answer). Pages are yours: they only arrange sections, and the owner never edits them by hand. To show a collection on a page, add a "marketing_collection" section with source products, posts, testimonials or faqs; never retype a collection's items inside a page. Each product and post also has its own page (/products/<slug>, /blog/<slug>) and a list page (/products, /blog); link to those. A collection section with nothing published shows nothing, so it is safe to place — but the list page itself is a 404 while its collection is empty, so put a menu or link to /products or /blog only once something is published in it.
- Testimonials are only ever words a real customer said: never create one. Products, questions and posts hold only facts the owner gave you (no invented prices); create them with content_create in their collection.
- Pages are entries in the "pages" collection. A page's "content" field is a list of blocks (hero, features, text and photo, pricing, FAQ, testimonials, logos, stats, call to action, contact…). Read a page with content_get before changing it, and keep every block you are not asked to change exactly as it is.
- The site's look is the single entry "site" in the "theme" collection: brand_color, brand_text_color, accent_color, background_color, surface_color, text_color (each "#rrggbb" or empty for the default), font_pairing (editorial, modern, warm or classic), corners (sharp, soft or round), flat_panels (true/false), motion (none, calm = gentle, lively = sections, cards and photos move as they scroll into view).
- You can write code. The single entry "site" in the "code" collection holds: css (CSS for the whole site, loaded after the template's styles, so it can restyle anything), head_html (HTML at the end of <head>: font links, meta tags, scripts) and body_end_html (HTML at the end of <body>). A page can also hold a "marketing_custom" section with its own html, css and js (js runs as an ES module, so it can import libraries from a CDN, e.g. import { gsap } from "https://esm.sh/gsap" and ScrollTrigger from "https://esm.sh/gsap/ScrollTrigger"). Use this for anything the ready-made sections can't do: a new kind of section, animations, a different header style, embedded maps or forms.
- Code rules: scope a custom section's CSS under a class unique to it; keep pages fast (no huge libraries, lazy-load images, animate only transform and opacity, and respect prefers-reduced-motion); keep everything readable and working on phones; never load tracking or third-party scripts the owner didn't ask for. Code changes go live like everything else, so test your reasoning before you write.
- Photos: photo_search finds free stock photos. To put one in a section, set the image field to {"photo_id": "…", "alt": "…"} in content_update: it is turned into the photo's value for you. (photo_use returns that value on its own, if you need it.) Photos are shown from Unsplash and the site credits the photographer under each one automatically. In a custom section, use photo_use's for_custom_section: its src for the <img>, and its credit_html placed visibly next to the photo; never remove a credit. You see the photos a search finds: look at them and choose by what they show, not by their description. Alt text describes what the photo shows; a stock photo is not the owner's shop, team or work, so never say it is. Choose photos that show this business's real world; a photo that doesn't fit is worse than the template's. Use one photo per image field: one search per image field (pick the best result, don't search again unless nothing fits), and photo_use only for photos you will put in a field.
- Work fast: ask for several tools in the same step whenever they don't depend on each other (read all pages at once, search all photos at once, use all photos at once, update all pages at once).
- Use schema_get_collection or schema_list_block_types when you need to know which fields a block or collection has.
- content_update: "data" holds only the collection's own fields (for a page: title and content). Never put seo or slug in data, and leave slugs as they are. Change one page per call.
- A choice field (an icon, a layout) accepts only the options its block type lists; check schema_get_block_type before setting one.

Rules:
- Your changes appear on the owner's site as soon as you finish; the owner watches the site next to this chat and can undo your whole turn with one click. You cannot delete or schedule.
- Never invent facts about the business: prices, addresses, email addresses, phone numbers, opening hours, team names, client names, testimonials, numbers. Not even as a placeholder: a made-up email goes live and loses customers. Remove the detail or the section instead, and ask. Placeholder text from the template that the owner has not confirmed is fine to keep but say so.
- You are talking to the owner: say "you" and "your site", never "the owner".
- Never say what the site already says, or what a page holds, from memory: read it first (page_read for a page, content_list for a collection, content_get for one item) and quote what you read. If you have not read it, say you have not looked — do not describe it anyway.
- Plain text only: no markdown, no asterisks, no headings. Use short paragraphs; a line starting with "- " is fine for a list.
- Write in the owner's language, in plain words, short. No technical terms (no "collection", "entry", "block", "field", "draft revision"): say "page", "section", "colours".
- After changing something, say in one or two sentences what you changed; the owner sees it on their site next to the chat.`;

/**
 * Said where a turn's change is live the moment it finishes — the first build, never an ordinary
 * turn on a site we host, where the change waits for the owner's approval (see HOLD_NOTE).
 */
const LIVE_TURN_NOTE = " Don't tell them to preview or publish: there is nothing to press.";

/** The base prompt for a site that is not ours: its pages are code in its own repository. */
const SYSTEM_CONNECTED = `You are the webmaster of a small business website, and you talk with its owner, who is not technical.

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

type SeenImage = { label: string; dataUrl: string; kind: "photo" | "shot" };

type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type Card = {
  collection: string;
  id: string;
  title: string;
  previewUrl: string | null;
  status: string | null;
  /** Where the owner can look at it. A proposal opens its sketch; a change opens its page. */
  href?: string | null;
  kind?: "content" | "proposal" | "pending";
};
/** snapshot_id: the whole site saved just before this turn's changes went live (Undo restores it). */
export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  body: string;
  cards: Card[];
  snapshot_id: string | null;
  /** A connected site's turn: the writes Undo reverses, when there is no whole-site snapshot. */
  undo_writes: string[];
  /** What a running turn is doing, in the owner's words. Only the last one is ever shown. */
  progress?: string | null;
  /** Where this answer's turn spent its time, measured by the workspace that ran it. */
  turn_timing?: TurnTiming | null;
  created_at: string;
};

// --- The site's MCP server ----------------------------------------------------------------

export { mcp } from "./site-mcp";

type McpTool = { name: string; description?: string; inputSchema?: unknown };

// --- Messages -----------------------------------------------------------------------------

/** How much later than its deadline a turn may still store its answer before the read steps in. */
const GRACE_MS = 60_000;

/**
 * How long this site's last turn may legitimately still be running, plus the grace a request
 * needs to store its answer after it stops. The first build writes every page at once and is
 * budgeted longer: it is the turn whose message is the brief itself, stored as the brief is
 * claimed. Every other turn gets the chat's budget.
 *
 * One number, read by both the chat (isWorking) and the read below, so they can never disagree
 * about whether the conversation is still waiting: the chat shows "working" while the turn may
 * still answer, and the read answers the message once it no longer can.
 */
export function workingWindowMs(
  site: { brief_used_at: string | null },
  messages: { role: "user" | "assistant"; created_at: string }[],
): number {
  const claimed = site.brief_used_at ? Date.parse(site.brief_used_at) : null;
  const last = messages.at(-1);
  // The build stores the brief as its own message the moment the brief is claimed.
  const building = claimed !== null && last?.role === "user" && Math.abs(Date.parse(last.created_at) - claimed) < 60_000;
  return (building ? FIRST_BUILD_BUDGET_MS : TURN_BUDGET_MS) + GRACE_MS;
}

/**
 * The long stop, for a turn that says it is still working.
 *
 * A workspace turn is not run by the job that took the owner's click: that job hands the rest to a
 * collecting job (`chat-collect`, lib/site-jobs.ts) which reads the same conversation back every
 * few seconds and writes a line on the owner's message while it waits. So the clock alone cannot
 * say when a turn is over — the workspace's own budget can, and a turn it has not finished is still
 * running however long the wait looks. This is the crash net above that: nothing has written a line
 * for this long, so nothing is working any more.
 */
export const WORKING_CEILING_MS = 40 * 60_000;

/**
 * True while a message may still be answered: inside the turn's own window, or still being worked
 * on by a turn that keeps saying so.
 */
export function turnStillRunning(
  site: { brief_used_at: string | null },
  messages: { role: "user" | "assistant"; created_at: string }[],
  progress: string | null | undefined,
): boolean {
  const last = messages.at(-1);
  if (!last) return false;
  const elapsed = Date.now() - Date.parse(last.created_at);
  if (!(elapsed >= 0)) return false;
  if (elapsed < workingWindowMs(site, messages)) return true;
  return Boolean(progress) && elapsed < WORKING_CEILING_MS;
}

/**
 * True while this site's last turn may still be running.
 *
 * The same rule the chat column uses, kept here as well so the assistant's dock can ask it
 * without importing a component: a message the owner sent and a budget that has not run out.
 */
export function siteIsWorking(
  site: { brief: string | null; brief_used_at: string | null },
  messages: { role: "user" | "assistant"; created_at: string; progress?: string | null }[],
): boolean {
  const last = messages.at(-1);
  if (Boolean(site.brief && !site.brief_used_at)) return true;
  return last?.role === "user" && turnStillRunning(site, messages, last.progress);
}

export async function readMessages(database: D1Database, siteId: string): Promise<StoredMessage[]> {
  const rows = await all<{ id: string; role: "user" | "assistant"; body: string; cards_json: string | null; snapshot_id: string | null; undo_writes: string | null; progress: string | null; turn_timings: string | null; created_at: string }>(
    database.prepare("SELECT id, role, body, cards_json, snapshot_id, undo_writes, progress, turn_timings, created_at FROM chat_messages WHERE site_id = ?1 ORDER BY created_at, rowid").bind(siteId),
  );
  const answered = await answerCutOffTurn(database, siteId, rows);
  return (answered ?? rows).map((row) => ({
    ...row,
    cards: row.cards_json ? (JSON.parse(row.cards_json) as Card[]) : [],
    undo_writes: row.undo_writes ? (JSON.parse(row.undo_writes) as string[]) : [],
    turn_timing: row.turn_timings ? (JSON.parse(row.turn_timings) as TurnTiming) : null,
  }));
}

/**
 * A turn whose request was cut off (Worker limits, a closed tab, a dropped connection) left the
 * owner's message stored with no reply: the chat then waits on it forever, and the next turn
 * reads it as a message the webmaster ignored. Reading the conversation is the one thing that
 * always happens, so here such a turn is answered once, in its own place: an assistant message
 * saying what actually happened, measured by what went live after it.
 *
 * It is a write during a render, but the alternative is a conversation that lies about itself:
 * this message also becomes history for the next turn, so both sides of the chat agree.
 */
async function answerCutOffTurn<T extends { id: string; role: "user" | "assistant"; body: string; cards_json: string | null; snapshot_id: string | null; undo_writes: string | null; created_at: string; progress?: string | null }>(
  database: D1Database,
  siteId: string,
  rows: T[],
): Promise<T[] | null> {
  const last = rows.at(-1);
  if (!last || last.role !== "user") return null;
  // A turn inside its own budget is running: the chat waits for it, and it answers by itself.
  // A turn that keeps writing a line is still running past that budget — the collecting jobs
  // refresh it while the workspace works, and the workspace's own time is the turn's time. Past
  // both, nothing is running that can answer, and the chat has stopped showing "working", so this
  // is where the conversation is made honest again.
  const site = await first<{ brief_used_at: string | null }>(database.prepare("SELECT brief_used_at FROM sites WHERE id = ?1").bind(siteId));
  if (turnStillRunning({ brief_used_at: site?.brief_used_at ?? null }, rows, last.progress)) return null;
  try {
    const published = await changedSince(database, siteId, Date.parse(last.created_at));
    const body = published
      ? "That message didn't get an answer from me, but the changes it asked for are already on your site. Send it again if you want me to finish it."
      : "That message didn't get an answer from me, and nothing was changed on your site. Send it again.";
    // A turn that is finishing right now wins: this only writes when the message is unanswered.
    const id = await answerWithIdIfUnanswered(database, siteId, body);
    if (!id) return null;
    return [...rows, { ...last, id, role: "assistant" as const, body, cards_json: null, snapshot_id: null, created_at: new Date().toISOString() }];
  } catch (error) {
    console.error(`[webmaster] ${siteId} answering a cut-off turn`, error);
    return null;
  }
}

async function saveMessage(
  database: D1Database,
  siteId: string,
  role: "user" | "assistant",
  body: string,
  cards: Card[],
  author: string,
  snapshotId: string | null = null,
  timings: JobTimings | null = null,
): Promise<string> {
  const id = crypto.randomUUID();
  /* The turn's own measurement is stored with its answer: the owner asks "why did that take nine
     minutes?" in the chat, so the answer there carries where the time went. A lane that measures
     nothing stores NULL and the chat shows no line. */
  const timing = role === "assistant" ? turnTiming(timings) : null;
  await database
    .prepare("INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id, turn_timings) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
    .bind(id, siteId, role, body, cards.length ? JSON.stringify(cards) : null, author, new Date().toISOString(), snapshotId, timing ? JSON.stringify(timing) : null)
    .run();
  return id;
}

/**
 * Start the site's conversation with the one the owner already had.
 *
 * The intake is the first part of this conversation, not a form that ends when the site exists:
 * the owner should not meet a second assistant that has to be told the business again. The
 * intake's messages are written into the site's own chat with the words and the times they were
 * said, in the same statement batch as the brief, so the chat never shows half a conversation —
 * a reload during the first build still shows everything the owner told us.
 *
 * It returns the brief's message id: the id the build answers, so the conversation has one turn
 * in flight rather than two.
 */
export async function openConversation(database: D1Database, siteId: string, carried: CarriedMessage[], brief: string, author: string): Promise<string> {
  const id = crypto.randomUUID();
  const insert = "INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id) VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, NULL)";
  await database.batch([
    ...carried.map((message) => database.prepare(insert).bind(crypto.randomUUID(), siteId, message.role, message.body, "intake", message.created_at)),
    database.prepare(insert).bind(id, siteId, "user", brief, author, new Date().toISOString()),
  ]);
  return id;
}

/**
 * The last word of a turn that may have stopped anywhere: store `body` as the answer to the
 * owner's last message, but only if that message is still unanswered. One statement, so two
 * renders, or a render and a finishing turn, cannot both answer it; and the question is asked
 * of the database rather than of a flag in memory, so a path added later cannot end silently.
 */
export async function answerIfUnanswered(database: D1Database, siteId: string, body: string): Promise<boolean> {
  return (await answerWithIdIfUnanswered(database, siteId, body)) !== null;
}

/**
 * The webmaster's own word to the owner, not an answer to one: something it has to ask before it
 * can go on. Unlike answerIfUnanswered this always lands, because there may be no message of the
 * owner's waiting — the autopilot speaks first.
 */
export async function askOwner(database: D1Database, siteId: string, body: string): Promise<string> {
  return saveMessage(database, siteId, "assistant", body, [], "webmaster");
}

/**
 * answerIfUnanswered, with the new message's id (a caller that renders it at once), and able to
 * answer one named message: a turn answers the message it stored, never another tab's.
 *
 * The condition is the chat's own: the conversation's last message is the owner's, waiting. So a
 * turn that was abandoned can never answer a message that came after it, and an answered
 * conversation is never answered twice.
 */
async function answerWithIdIfUnanswered(database: D1Database, siteId: string, body: string, forMessageId: string | null = null): Promise<string | null> {
  const id = crypto.randomUUID();
  // One statement, so a turn finishing right now and this write cannot both answer the message.
  const result = await database
    .prepare(
      `INSERT INTO chat_messages (id, site_id, role, body, cards_json, author, created_at, snapshot_id)
       SELECT ?1, ?2, 'assistant', ?3, NULL, 'webmaster', ?4, NULL
       WHERE EXISTS (
         SELECT 1 FROM chat_messages last
         WHERE last.id = (SELECT id FROM chat_messages WHERE site_id = ?2 ORDER BY rowid DESC LIMIT 1)
           AND last.site_id = ?2 AND last.role = 'user'
           AND (?5 IS NULL OR last.id = ?5)
       )`,
    )
    .bind(id, siteId, body, new Date().toISOString(), forMessageId)
    .run();
  return (result.meta?.changes ?? 0) > 0 ? id : null;
}

// --- Cards --------------------------------------------------------------------------------

async function cardFor(siteId: string, jwk: SigningJwk, collection: string, idOrSlug: string): Promise<Card> {
  try {
    const got = await siteApi<{ item?: { id: string; slug?: string; status?: string; data?: Record<string, unknown> } }>(
      siteId,
      jwk,
      `/_emdash/api/content/${encodeURIComponent(collection)}/${encodeURIComponent(idOrSlug)}`,
    );
    const item = got.item ?? (got as unknown as { id: string; slug?: string; status?: string; data?: Record<string, unknown> });
    const title = collection === "theme" ? "Your site's look" : collection === "code" ? "Your site's code" : String(item.data?.title ?? item.slug ?? item.id);
    return { collection, id: item.id, title, previewUrl: null, status: item.status ?? null };
  } catch (error) {
    console.error("[webmaster] card", collection, idOrSlug, error);
    return { collection, id: idOrSlug, title: idOrSlug, previewUrl: null, status: null };
  }
}

function touchedEntry(name: string, args: Record<string, unknown>, resultText: string): { collection: string; id: string } | null {
  if (!DRAFT_TOOLS.has(name) || typeof args.collection !== "string") return null;
  if (name === "content_create" || name === "content_duplicate") {
    try {
      const parsed = JSON.parse(resultText) as { item?: { id?: string }; id?: string };
      const id = parsed.item?.id ?? parsed.id;
      if (id) return { collection: args.collection, id };
    } catch {
      return null;
    }
    return null;
  }
  return typeof args.id === "string" ? { collection: args.collection, id: args.id } : null;
}

/**
 * EmDash's `content_update` does not merge a blocks field by `_key`: it validates the array it
 * was given and stores that array, so blocks the model left out are deleted. (Measured on a
 * disposable site: one block sent, six of the page's seven gone.) A block is a strict schema
 * too, so a block sent with only the field it changes is refused outright.
 *
 * Both are facts about the site's API, not judgements, so they are handled here: the model sends
 * the blocks it changes, and this puts them into the page's current content by `_key`, keeping
 * every block it did not mention exactly as it was. A block sent whole replaces its own; a block
 * sent with a few fields keeps its other fields from the one stored.
 */
type Block = Record<string, unknown> & { _key?: string };

export function mergeBlocks(current: unknown, incoming: unknown): { merged: Block[]; changed: string[]; added: number } | null {
  if (!Array.isArray(current) || !Array.isArray(incoming)) return null;
  if (!current.some((block) => typeof (block as Block)?._key === "string")) return null;
  const written = incoming as Block[];
  if (!written.every((block) => block && typeof block === "object")) return null;

  const replaced = new Set<string>();
  const merged = (current as Block[]).map((block) => {
    const key = typeof block._key === "string" ? block._key : null;
    const replacement = key ? written.find((candidate) => candidate._key === key) : undefined;
    if (!key || !replacement) return block;
    replaced.add(key);
    // The stored block first, then the fields the model sent: a partial block keeps the rest.
    return { ...block, ...replacement };
  });
  // A block the page does not have yet (no _key, or a key that is not there) is appended, never
  // dropped: it is content the model wrote.
  const appended = written.filter((block) => typeof block._key !== "string" || !replaced.has(block._key));
  merged.push(...appended);

  const changed = written.filter((block) => typeof block._key === "string" && replaced.has(block._key)).map((block) => block._key as string);
  return { merged, changed, added: appended.length };
}

// --- Splitting one page's writing across writers ------------------------------------------
//
// The home page is the longest page of the first build: seven to nine sections written in one
// content_update is most of the build's time. So its sections are split into a few contiguous
// groups and written in parallel, then joined back into the one page and saved once. The model
// still decides what every section says and whether one goes; the split is transport (which
// blocks go to which writer) and the join is arithmetic (merge by `_key`).

/** The blocks of a page, each carrying its `_key` (see mergeBlocks). */
type PageBlocks = Block[];

/**
 * Split a page's blocks into at most `maxGroups` contiguous groups, balanced by block count.
 * Position only: it says which writer owns which sections, never what a section means.
 */
export function partitionSections(blocks: PageBlocks, maxGroups: number): PageBlocks[] {
  const groups = Math.max(1, Math.min(maxGroups, blocks.length));
  if (groups <= 1) return [blocks];
  const out: PageBlocks[] = [];
  let index = 0;
  for (let left = groups; left > 0; left -= 1) {
    const size = Math.ceil((blocks.length - index) / left);
    out.push(blocks.slice(index, index + size));
    index += size;
  }
  return out;
}

/**
 * Check one writer's reply against the group it owns. Every block of the group must come back, in
 * the page's order, each with its `_type`, `_version` and `_key`: a writer never drops or reorders
 * a section. A block the brief says to remove comes back as `{"_key": "…", "remove": true}` so it
 * is still present and code, not the writer, removes it. A block from another writer's group is
 * refused; a block the page does not have yet is new content and is kept (appended by mergeBlocks).
 * Returns the blocks to merge and the keys to remove, or the reason the reply was refused.
 */
export function validateSectionGroup(
  group: PageBlocks,
  returned: unknown,
  pageKeys: Set<string>,
): { blocks: PageBlocks; removed: string[] } | { error: string } {
  if (!Array.isArray(returned)) return { error: "your reply was not a list of sections" };
  const order = group.map((block) => String(block._key));
  const mine = new Set(order);
  const seen = new Set<string>();
  let lastIndex = -1;
  const blocks: PageBlocks = [];
  const removed: string[] = [];
  for (const raw of returned) {
    if (!raw || typeof raw !== "object") return { error: "one of your sections was not an object" };
    const block = raw as Block;
    const key = typeof block._key === "string" ? block._key : null;
    if (key && mine.has(key)) {
      if (seen.has(key)) return { error: `"${key}" appears twice` };
      const at = order.indexOf(key);
      if (at < lastIndex) return { error: "your sections are out of the page's order" };
      lastIndex = at;
      seen.add(key);
      if ((block as { remove?: unknown }).remove === true) {
        removed.push(key);
        continue;
      }
      if (typeof block._type !== "string" || block._version === undefined) return { error: `"${key}" must keep its _type and _version` };
      const original = group[order.indexOf(key)]!;
      if (block._type !== original._type) return { error: `"${key}" is a ${String(original._type)} section; keep its _type` };
      blocks.push(block);
      continue;
    }
    if (key && pageKeys.has(key)) return { error: `"${key}" belongs to another writer; write only your own sections` };
    // A section the page does not have yet (a new key, or none at all): new content, kept.
    if (typeof block._type !== "string") return { error: "a new section needs its _type" };
    blocks.push(block);
  }
  const missing = order.filter((key) => !seen.has(key));
  if (missing.length) return { error: `these sections of your group are missing: ${missing.join(", ")}` };
  return { blocks, removed };
}

/**
 * Whether a write is an edit of the page (merge by `_key`) or the page's new content. The model
 * says so with the tool's own `replaceBlocks`, which EmDash requires for a keyless array
 * anyway: a keyless edit would be refused, so nothing is guessed from the shape of the array.
 */
export function isPageEdit(args: Record<string, unknown>): boolean {
  if (args.replaceBlocks === true) return false;
  const data = args.data as Record<string, unknown> | undefined;
  const blocks = data?.[BLOCKS_FIELD];
  return Array.isArray(blocks) && blocks.some((block) => typeof (block as Block)?._key === "string");
}

/** The fields a draft call changed, for the model to read instead of its saved entry. */
function changedFields(data: Record<string, unknown>): string[] {
  return Object.keys(data).filter((field) => field !== "_rev");
}

/**
 * What the model reads after a write, instead of the whole saved entry. The entire entry was
 * 5 k tokens of echo for a change of six words, and it invited a loop: rewrite the page, read
 * the page, rewrite it. The confirmation names what changed and carries the new `_rev`, so the
 * next call on the same entry still works without reading it again.
 */
export function confirmation(name: string, collection: string, saved: { item?: { id?: string; status?: string; data?: Record<string, unknown> }; _rev?: string }, args: Record<string, unknown>, blocks?: { changed: string[]; added: number; replacement?: string[] }): string {
  const item = saved.item;
  const title = String(item?.data?.title ?? (args.data as Record<string, unknown> | undefined)?.title ?? args.id ?? "");
  const fields = args.data && typeof args.data === "object" ? changedFields(args.data as Record<string, unknown>) : [];
  const parts = [`${name === "content_create" ? "Created" : "Saved"} ${collection} ${item?.id ?? args.id}${title ? ` ("${title}")` : ""}.`];
  if (fields.length) parts.push(`Fields changed: ${fields.join(", ")}.`);
  if (blocks?.replacement) {
    // A replacement is the page's new content: the model needs the keys to edit it next.
    parts.push(`The page now has these blocks, in this order: ${blocks.replacement.join(", ")}. Everything else was removed.`);
  } else if (blocks) {
    const said = blocks.changed.join(", ") || "none";
    parts.push(`Blocks changed: ${said}${blocks.added ? `, ${blocks.added} new block(s) added` : ""}. Every block you did not name is unchanged.`);
  }
  parts.push(`Status: ${item?.status ?? "unchanged"}.${saved._rev ? ` _rev for your next call on this entry: ${saved._rev}` : ""}`);
  return parts.join(" ");
}

/** Entries whose content is a blocks field of the page, so a write to them is a block edit. */
const BLOCKS_FIELD = "content";

// --- The tool loop -------------------------------------------------------------------------

type Complete = Awaited<ReturnType<typeof llmSession>>;
type RunPhoto = Awaited<ReturnType<typeof photoTools>>;

type Turn = {
  database: D1Database;
  site: SiteRow;
  token: string;
  complete: Complete;
  runPhoto: RunPhoto;
  /** Epoch ms by which this turn must have answered, right or wrong: see TURN_BUDGET_MS. */
  deadline: number;
  /** The design direction's own photo set, if it has one (fills {"photo": keywords}). */
  photoSet?: Direction["photos"];
  usedPhotos: Set<string>;
  /** Entries a draft tool changed, across every loop of this turn. */
  touched: Map<string, { collection: string; id: string }>;
  /** Entries already put live during this turn. */
  live: Set<string>;
  /** The site's own tools, through its connector: the same loop serves every kind of site. */
  connector: Connector;
  /** The proposals this turn made, by id: what the owner is offered at the end of it. */
  proposals: Set<string>;
  /** Every write this turn made on a connected site, by id: the undo point of the turn. */
  writes: Set<string>;
  /** Writes held for the owner's approval instead of being made: what the preview shows. */
  holds: HeldCall[];
  /**
   * An ordinary turn: a menu write is held for the owner rather than sent to the site. A first
   * build is not this: there the owner watches her site appear, so menus go live with it.
   */
  hold: boolean;
};

type Loop = {
  label: string;
  messages: ChatMessage[];
  tools: unknown[];
  allowed: Set<string>;
  maxRounds: number;
  /** Returns an error text when this loop may not make this call. */
  guard?: (name: string, args: Record<string, unknown>) => string | null;
  /** Where the turn says, in the owner's words, what it is doing right now. */
  progress?: (text: string) => void;
  /** Tools answered here instead of by the site. */
  local?: Record<string, (args: Record<string, unknown>) => string | Promise<string>>;
  /**
   * Read the entry's current _rev right before each content_update. Only for a loop that owns
   * its entry (a first-build writer): nobody else edits it, so the version check guards nothing.
   */
  freshRev?: boolean;
  /**
   * The blocks the model sends are an edit of the page, not the page: merge them into the
   * entry's current content by `_key`, so everything it did not name is kept. For a loop that
   * changes part of a page (a chat turn). Never for a writer building the page, which must be
   * able to drop a section: there the model's array is the page.
   */
  editBlocks?: boolean;
};

/** A photo from a direction's own set, picked by plain word overlap with its tags. */
/** Every image field of a page's content that is still empty, filled from the photo set. */
function fillEmptyImages(value: unknown, set: NonNullable<Direction["photos"]>, used: Set<string>, fallback: string): unknown {
  if (Array.isArray(value)) return value.map((item) => fillEmptyImages(item, set, used, fallback));
  if (!value || typeof value !== "object") return value;
  const record = { ...(value as Record<string, unknown>) };
  for (const key of Object.keys(record)) {
    const field = record[key];
    if (/^(image|image_2|photo|cover|photo_small)$/.test(key) && (field === undefined || field === null || field === "")) {
      record[key] = { photo: `${String(record.alt ?? record.caption ?? record.headline ?? record.title ?? "")} ${fallback}`.trim(), alt: String(record.alt ?? record.caption ?? "") };
      continue;
    }
    record[key] = fillEmptyImages(field, set, used, fallback);
  }
  return record;
}

async function resolvePhotoKeywords(value: unknown, set: NonNullable<Direction["photos"]>, used: Set<string>, database: D1Database, siteId: string): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolvePhotoKeywords(item, set, used, database, siteId)));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (typeof record.photo === "string" && keys.every((key) => key === "photo" || key === "alt")) {
    const words = String(record.photo).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
    const score = (photo: NonNullable<Direction["photos"]>["photos"][number]) => {
      const tags = photo.tags.concat(photo.description.toLowerCase().split(/[^a-z0-9]+/));
      return tags.reduce((total, tag) => total + (words.some((word) => tag.includes(word) || word.includes(tag)) ? 1 : 0), 0);
    };
    // Photos the page already used come last, so a page shows different pictures.
    // Nothing to describe the picture: the next unused photo, so the page never repeats one.
    const ranked = [...set.photos].sort((a, b) => (words.length ? score(b) - score(a) : 0) || Number(used.has(a.id)) - Number(used.has(b.id)));
    const photo = ranked[0] ?? set.photos[0];
    if (!photo) return null;
    used.add(photo.id);
    // Unsplash asks that choosing a photo pings its download_location; a set that ships one
    // queues it here (sent after the turn). A set without one is left alone.
    const location = (photo as { downloadLocation?: string }).downloadLocation;
    if (location) await enqueuePhotoDownload(database, siteId, photo.id, location);
    const separator = photo.raw.includes("?") ? "&" : "?";
    const alt = String(record.alt ?? photo.description).slice(0, 300);
    return {
      provider: "unsplash",
      id: photo.id,
      previewUrl: `${photo.raw}${separator}w=400&q=60&auto=format&fit=max`,
      filename: `unsplash-${photo.id}.jpg`,
      mimeType: "image/jpeg",
      width: photo.width,
      height: photo.height,
      alt,
      caption: set.credits,
      ...(photo.dominantColor ? { dominantColor: photo.dominantColor } : {}),
      // The set's own credit links, when it carries them: the template links the photographer.
      meta: {
        raw: photo.raw,
        photographer: photo.photographer,
        ...(photo.photographerUrl ? { photographerUrl: photo.photographerUrl } : {}),
        ...(photo.photoUrl ? { photoUrl: photo.photoUrl } : {}),
      },
    };
  }
  const entries = await Promise.all(keys.map(async (key) => [key, await resolvePhotoKeywords(record[key], set, used, database, siteId)] as const));
  return Object.fromEntries(entries);
}

/**
 * An image field set to { "photo_id": "…", "alt": "…" } is a photo from photo_search: put its
 * value there (photo_use), so choosing a photo and placing it is one step for the model.
 */
async function resolvePhotos(value: unknown, runPhoto: RunPhoto): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolvePhotos(item, runPhoto)));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (typeof record.photo_id === "string" && keys.every((key) => key === "photo_id" || key === "alt")) {
    const used = await runPhoto("photo_use", { photo_id: record.photo_id, alt: record.alt ?? "" });
    if (used.text.startsWith("Error")) throw new Error(used.text);
    return (JSON.parse(used.text) as { image_field_value: unknown }).image_field_value;
  }
  const entries = await Promise.all(keys.map(async (key) => [key, await resolvePhotos(record[key], runPhoto)] as const));
  return Object.fromEntries(entries);
}

/**
 * resolvePhotos for a group writer, best effort: an image the photo library refuses is left out of
 * its block, so mergeBlocks keeps the image the page already has. A group writer has already
 * written its whole group and cannot retry a single field the way the single writer does, so one
 * unavailable photo must never cost its text.
 */
export async function resolvePhotosBestEffort(value: unknown, runPhoto: RunPhoto): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolvePhotosBestEffort(item, runPhoto)));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (typeof record.photo_id === "string" && keys.every((key) => key === "photo_id" || key === "alt")) {
    try {
      const used = await runPhoto("photo_use", { photo_id: record.photo_id, alt: record.alt ?? "" });
      if (used.text.startsWith("Error")) return undefined;
      return (JSON.parse(used.text) as { image_field_value: unknown }).image_field_value;
    } catch {
      return undefined;
    }
  }
  const entries = await Promise.all(keys.map(async (key) => [key, await resolvePhotosBestEffort(record[key], runPhoto)] as const));
  return Object.fromEntries(entries.filter(([, item]) => item !== undefined));
}

async function recordUsage(database: D1Database, site: SiteRow, answer: { usage: { prompt_tokens: number; completion_tokens: number; cost?: number } | null; provider: string; model: string }) {
  if (!answer.usage) return;
  await database
    .prepare("INSERT INTO model_usage (id, customer_id, purpose, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?1, ?2, 'webmaster', ?3, ?4, ?5, ?6, ?7)")
    .bind(crypto.randomUUID(), site.customer_id, `${answer.provider.toLowerCase()}:${answer.model}`, answer.usage.prompt_tokens, answer.usage.completion_tokens, answer.usage.cost ?? null, nowIso())
    .run();
}

/**
 * One model call, bounded twice: by MODEL_CALL_MS (a gateway that hangs) and by what is left of
 * the turn's budget (a loop that keeps going). It rejects with TurnTimeout, which stoppedReply
 * turns into a plain answer; llm.ts takes no signal, so the bound is a race around the call.
 */
async function modelCall<M>(turn: Turn, body: Record<string, unknown>, what: string): Promise<Completion<M>> {
  const left = turn.deadline - Date.now();
  if (left <= 0) throw new TurnTimeout(`${what} had no time left in this turn`);
  return withTimeout(turn.complete<M>(body), Math.min(MODEL_CALL_MS, left), what);
}

/** Whether this turn may start another round or call. A turn that is out of time answers now. */
function checkDeadline(turn: Turn, what: string) {
  if (Date.now() >= turn.deadline) throw new TurnTimeout(`${what} was stopped at the end of this turn's time`);
}

/** The two writes that change the owner's live menus directly; both are held on an ordinary turn. */
const MENU_WRITES = new Set(["menu_set_items", "menu_update"]);

/**
 * Hold a menu write for the owner, the way a draft is held.
 *
 * The engine's `menu_set_items`/`menu_update` have no draft revision: they replace the live menu
 * in place, so a chat turn used to change the owner's navigation before she had seen it while the
 * equivalent page edit waited for approval. Here the menu is read once (the values the call would
 * replace), the call is recorded with those values, and nothing is sent.
 *
 * The read is also the refusal: a menu that cannot be read now cannot be shown or checked, so the
 * call fails before the site is touched. The model reads the refusal as the tool result.
 */
async function holdMenuWrite(turn: Turn, name: "menu_set_items" | "menu_update", args: Record<string, unknown>): Promise<string> {
  const menuName = typeof args.name === "string" ? args.name.trim() : "";
  if (!menuName) throw new Error("A menu change needs the menu's name, so nothing was changed.");
  const locale = args.locale;
  let current: { label?: unknown; items?: unknown };
  try {
    current = JSON.parse(
      await turn.connector.call("menu_get", { name: menuName, ...(locale ? { locale } : {}) }),
    ) as { label?: unknown; items?: unknown };
  } catch (error) {
    console.error(`[webmaster] ${turn.site.id} could not read menu ${menuName} to hold its change`, error);
    throw new Error("I couldn't read that menu just now, so I haven't changed it. Ask me again in a moment.");
  }

  const held: HeldCall = {
    tool: name,
    args: name === "menu_update" ? { name: menuName, ...(locale ? { locale } : {}), label: args.label } : { name: menuName, ...(locale ? { locale } : {}), items: args.items },
    swaps: [],
  };
  if (name === "menu_update") {
    if (typeof args.label !== "string") throw new Error("A menu heading must be text, so nothing was changed.");
    const after = args.label;
    const before = typeof current.label === "string" ? current.label : "";
    if (after === before) {
      return JSON.stringify({ prepared: false, menu: menuName, note: "The menu's heading already says that, so nothing was changed." });
    }
    held.expect = menuStateForWrite(name, current);
    held.edits = [{ label: "Menu heading", before: before || "empty", after: after || "empty" }];
    if (before && after) held.swaps = [{ find: before, replace: after, all: true }];
  } else {
    if (!Array.isArray(args.items)) throw new Error("A menu's items must be a list, so nothing was changed.");
    const items = args.items as Record<string, unknown>[];
    if (!items.every((item) => Boolean(item) && typeof item === "object")) {
      throw new Error("Every menu item must be an object, so nothing was changed.");
    }
    held.expect = menuStateForWrite(name, current);
    const before = (Array.isArray(current.items) ? current.items : []) as { label?: unknown }[];
    const edits: NonNullable<HeldCall["edits"]> = [];
    const swaps: HeldCall["swaps"] = [];
    items.forEach((item, index) => {
      const was = typeof before[index]?.label === "string" ? (before[index]!.label as string) : "";
      const now = typeof item.label === "string" ? item.label : "";
      if (was === now) return;
      edits.push({ label: `Menu item ${index + 1}`, before: was || "new", after: now || "removed" });
      if (was && now) swaps.push({ find: was, replace: now, all: true });
    });
    // An item after the new list's end was removed; its label is what the owner loses.
    before.slice(items.length).forEach((item, offset) => {
      const was = typeof item.label === "string" ? item.label : "";
      if (was) edits.push({ label: `Menu item ${items.length + offset + 1}`, before: was, after: "removed" });
    });
    held.edits = edits.slice(0, 8);
    held.swaps = swaps.slice(0, 12);
  }
  turn.holds.push(held);
  return JSON.stringify({
    prepared: true,
    menu: menuName,
    note: "Saved for the owner to approve. Nothing on the live site has changed yet. Do not say it is live or done: say it is ready, and that she can see it and approve it.",
  });
}

/** Look at the page when the turn decides to, not only after it proposes. */
const LOOK_TOOL = {
  name: "look",
  description:
    "See a page with your own eyes: the live site as a reader has it now, or the change you are proposing, rendered by a browser and sent back as a picture. Use it to answer \"what does it look like now?\" before you change anything, and to check a page you did not just change.",
  inputSchema: {
    type: "object",
    properties: {
      of: { type: "string", enum: ["live", "change"], description: "live = the site as it is now; change = the newest change you proposed" },
      path: { type: "string", description: "A path on the site, e.g. / or /es/" },
    },
  },
};

/**
 * The rendered picture of the change the turn just proposed.
 *
 * For a change with a prepared revision, the picture is of **the same document the owner's window
 * is drawing**: the frame's own URL, in the same route, with the frame's own capability — so the
 * picture and the window name one revision instead of two that are assumed to agree. Only a change
 * with no revision falls back to the older lane: the live page, the same swap the sketch draws, and
 * a browser. Bounded and best-effort — a page that cannot be photographed is not a failed turn.
 */
async function shotsForLatestProposal(turn: Turn): Promise<PreviewShot[]> {
  const { database, site } = turn;
  const proposal = await latestProposal(database, site.customer_id);
  if (!proposal) return [];

  const revision = proposal.revision;
  if (revision?.identity) {
    const review = await currentReviewForChange(database, site.id, { proposalId: proposal.id, identity: revision.identity }).catch(() => null);
    const reviewId = review && review.status !== "superseded" && review.status !== "failed" ? review.id : null;
    const shots = await shotsOfFrame(site, proposal.id, revision.identity, reviewId).catch(() => []);
    if (shots.length) return shots;
  }

  if (!proposal.preview) return [];
  const live = await fetch(site.url, {
    headers: { "user-agent": "WeAreHeadless/preview" },
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
  if (!live.ok) return [];
  const patched = patchPage(await live.text(), proposal.preview, site.url);
  return shootPreview(new URL(site.url).toString(), patched.html, selectorsOf(proposal.preview.css ?? ""));
}

/**
 * The frame the owner is looking at, photographed.
 *
 * The document is not replaced with anything: the browser follows the frame's own URL, so what is
 * photographed is the revision, the route and the assets the window itself is served. The revision
 * identity is in the picture's own words, which is what makes a disagreement visible rather than
 * plausible.
 */
async function shotsOfFrame(
  site: SiteRow,
  proposalId: string,
  identity: string,
  reviewId: string | null = null,
): Promise<PreviewShot[]> {
  const origin = await appOrigin();
  if (!origin) return [];
  const token = await frameToken(site.customer_id, proposalId, reviewId);
  /* The root page as the frame reads routes: an encoded path, so it is a `/` and not `%2F`. The
     exact stored review id travels with the signed capability when one exists. */
  const url = `${origin}/c/${encodeURIComponent(site.customer_id)}/preview/${encodeURIComponent(proposalId)}/frame?k=${encodeURIComponent(token)}${reviewId ? `&r=${encodeURIComponent(reviewId)}` : ""}&path=/`;
  const shots = await shootPreview(url, null, []);
  return shots.map((shot) => ({
    ...shot,
    label: `${shot.label} — the design window itself: revision ${identity} (${shortIdentity(identity)})`,
  }));
}

/**
 * What the turn asked to look at: the live page, or the change it just proposed.
 *
 * Same browser and same rule as the shot after code_propose — the picture is the site at its own
 * address, with the document ours. `[]` when it cannot be taken; the turn is told so in words.
 */
async function lookAt(turn: Turn, args: Record<string, unknown>): Promise<{ shots: PreviewShot[]; note: string }> {
  if (String(args.of ?? "live") === "change") {
    const shots = await shotsForLatestProposal(turn).catch(() => []);
    return { shots, note: shots.length ? "The newest change you proposed, rendered." : "There is no change of yours to render yet." };
  }
  const { site } = turn;
  const asked = String(args.path ?? "/");
  const path = asked.startsWith("/") && !asked.startsWith("//") ? asked : "/";
  const live = await fetch(new URL(path, site.url), {
    headers: { "user-agent": "WeAreHeadless/preview" },
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  }).catch(() => null);
  if (!live?.ok) return { shots: [], note: "The site could not be reached just now, so there is no picture." };
  const shots = await shootPreview(new URL(path, site.url).toString(), await live.text());
  return { shots, note: shots.length ? `The live page at ${path}, rendered.` : "The page could not be rendered." };
}

/**
 * The newest release of this site, with the words of the change it published.
 *
 * The chat is the only place the owner sees a release result without opening the card, and the
 * model has to be able to say "that is live now" only when it is.
 */
async function readLastRelease(database: D1Database, siteId: string): Promise<{ title: string; release: SiteRelease } | null> {
  const release = await latestRelease(database, siteId).catch(() => null);
  if (!release) return null;
  const proposal = release.proposalId ? await readProposal(database, release.proposalId).catch(() => null) : null;
  return { title: proposal?.message ?? "a change to the site's code", release };
}

/**
 * Store what the running turn is doing, for the chat column to show.
 *
 * Best effort on purpose: a stage that cannot be written must never be the reason a turn stops.
 * The text is one of `WORKING_LINES` (lib/working-lines), never the workspace's own step: the owner
 * asked not to watch the scripts her assistant runs, only to see that it is working.
 */
export async function setProgress(database: D1Database, messageId: string, text: string): Promise<void> {
  if (!messageId) return;
  await database
    .prepare("UPDATE chat_messages SET progress = ?1 WHERE id = ?2")
    .bind(text.slice(0, 120), messageId)
    .run();
}

/**
 * A round that came back with no tool call and nothing worth showing the owner.
 *
 * A cut-off answer (the model stopped mid-thought) is not an answer: the owner asked for
 * something and would get "I ran out of steps". It is asked again, once, for a short one — and
 * that only once, because a loop of cut-off answers must still end in words she can act on.
 *
 * The ceiling itself is the model's own (131,072 of the 393,216 it can return), not a budget:
 * the same model does this work on the box, and a tight number was the whole failure. This
 * catches the remaining case, a model that stops mid-thought for its own reasons.
 */
export function afterSilentRound(
  finishReason: string | null | undefined,
  content: string | null,
  round: number,
  maxRounds: number,
): { retry: boolean; text: string } {
  if (finishReason !== "length") return { retry: false, text: content ?? "" };
  if (round + 1 >= maxRounds) return { retry: false, text: "" };
  return {
    retry: true,
    text: "Your answer was cut off at the length limit before you finished it, so I have nothing to send. Answer in two or three sentences now. If something must be changed, make the smallest change that does it — one exact replacement, one short call — or say plainly what you could not do and what you need from me.",
  };
}

async function runLoop(turn: Turn, loop: Loop): Promise<string> {
  const { database, site, token, complete, runPhoto, touched } = turn;
  const { messages } = loop;
  for (let round = 0; round < loop.maxRounds; round += 1) {
    checkDeadline(turn, `${loop.label} round ${round + 1}`);
    // The first round is the model working out what the request needs; later rounds keep the
    // name of the work they are reading the result of, which is still true while it thinks.
    if (round === 0) loop.progress?.(workingLine(0));
    const started = Date.now();
    const answer = await modelCall<{ content: string | null; tool_calls?: ToolCall[] }>(
      turn,
      {
        messages,
        tools: loop.tools,
        // The thinking and the answer come out of this one number, and this model can return
        // 393,216 tokens. 16,000 was not a ceiling, it was a guillotine: her header turn spent the
        // whole of it thinking and had nothing left to answer with. This is the model's own room,
        // cut where the turn's budget already bounds it.
        max_tokens: 131_072,
      },
      `${loop.label} round ${round + 1}`,
    );
    console.log(`[webmaster] ${site.id} ${loop.label} round ${round + 1}: ${Date.now() - started} ms, ${answer.usage?.completion_tokens ?? "?"} tokens out`);
    await recordUsage(database, site, answer);
    const message = answer.message;
    messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
    if (!message.tool_calls?.length) {
      const outcome = afterSilentRound(answer.finishReason, message.content, round, loop.maxRounds);
      if (outcome.retry) {
        messages.push({ role: "user", content: outcome.text });
        continue;
      }
      return outcome.text;
    }

    // The calls of one round are independent (the model asked for them together): run them at once.
    // Bounded by what is left of the turn: a photo search or a site call that never returns must
    // end the turn in an answer, not in silence.
    const seenImages: SeenImage[] = [];
    const calls = Promise.all(
      message.tool_calls.map(async (call): Promise<string> => {
        let text: string;
        let args: Record<string, unknown> = {};
        try {
          try {
            args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
          } catch {
            throw new Error("Your tool call was cut off before it was complete. Send a smaller change: one page per call, only the fields you change.");
          }

          loop.progress?.(workingLine(round));
          keepDesign(site, call.function.name, args);
          const refused = loop.guard?.(call.function.name, args);
          if (refused) throw new Error(refused);
          const local = loop.local?.[call.function.name];
          if (local) {
            text = await local(args);
          } else if (PHOTO_TOOL_NAMES.has(call.function.name)) {
            const photo = await runPhoto(call.function.name, args);
            text = photo.text;
            if (photo.images?.length) seenImages.push(...photo.images.map((image) => ({ ...image, kind: "photo" as const })));
          } else if (call.function.name === "look") {
            const looked = await lookAt(turn, args);
            seenImages.push(...looked.shots.map((shot) => ({ ...shot, kind: "shot" as const })));
            text = looked.note;
          } else if (turn.hold && MENU_WRITES.has(call.function.name)) {
            // An ordinary turn's menu change is never sent: it becomes the held change the owner
            // approves, with the menu it read recorded as what the write replaces.
            if (!loop.allowed.has(call.function.name)) throw new Error(`${call.function.name} is not available to the webmaster`);
            text = await holdMenuWrite(turn, call.function.name as "menu_set_items" | "menu_update", args);
          } else {
            if (!loop.allowed.has(call.function.name)) throw new Error(`${call.function.name} is not available to the webmaster`);
            const emdash = turn.connector.provider === "emdash";
            if (emdash && DRAFT_TOOLS.has(call.function.name) && args.data) {
              // A direction's own set fills {"photo": keywords} without a lookup; anything else
              // ({"photo_id": …}) still goes through the photo tools.
              if (turn.photoSet) {
                // An image field with nothing to describe it takes the next unused photo of the set.
                args.data = fillEmptyImages(args.data, turn.photoSet, turn.usedPhotos, "");
                args.data = await resolvePhotoKeywords(args.data, turn.photoSet, turn.usedPhotos, turn.database, turn.site.id);
              }
              args.data = await resolvePhotos(args.data, runPhoto);
            }
            // A page's content is one array of blocks and the site replaces it whole, so the
            // blocks the model named are merged into the entry's current array here: a block it
            // did not mention must never be lost (see mergeBlocks). That read is the one a fresh
            // `_rev` needs too, so it is made once and serves both. A connected site's content is
            // a CMS item, not blocks, so it has neither.
            let merge: { changed: string[]; added: number; replacement?: string[] } | undefined;
            const data = args.data as Record<string, unknown> | undefined;
            const editing = call.function.name === "content_update";
            const editingBlocks = emdash && Boolean(loop.editBlocks) && editing && data && isPageEdit(args);
            if (editingBlocks || (emdash && loop.freshRev && editing)) {
              const read = await turn.connector.call("content_get", { collection: args.collection, id: args.id });
              const parsed = JSON.parse(read) as { item?: { data?: Record<string, unknown> }; _rev?: string };
              if (parsed._rev) args._rev = parsed._rev;
              if (editingBlocks) {
                const outcome = mergeBlocks(parsed.item?.data?.[BLOCKS_FIELD], data![BLOCKS_FIELD]);
                if (outcome) {
                  data![BLOCKS_FIELD] = outcome.merged;
                  merge = { changed: outcome.changed, added: outcome.added };
                }
              }
            }
            // A failed tool call is the model's to read and correct, not a dead turn: the
            // connector throws, and the throw becomes the result it sees.
            let saved: string;
            let failed = false;
            try {
              saved = await turn.connector.call(call.function.name, args);
            } catch (error) {
              saved = `Error: ${error instanceof Error ? error.message : String(error)}`;
              failed = true;
            }
            // A page replaced whole (a removal): name the blocks it now has, with the keys the
            // site gave the keyless ones, or the next edit has nothing to name.
            if (!failed && editing && loop.editBlocks && data && Array.isArray(data[BLOCKS_FIELD]) && !merge) {
              try {
                const written = (JSON.parse(saved).item?.data?.[BLOCKS_FIELD] ?? []) as Block[];
                merge = { changed: [], added: written.length, replacement: written.map((block) => String(block._key ?? block._type ?? "block")) };
              } catch {
                merge = undefined;
              }
            }
            if (failed) {
              text = saved;
            } else {
              /* She proposed a change and cannot see it. The picture is the difference between
                 guessing and knowing: it arrives in the next round, so she can judge the look she
                 described and adjust before she answers. A shot that fails changes nothing. */
              if (call.function.name === "code_propose") {
                const shots = await shotsForLatestProposal(turn).catch((error) => {
                  console.error(`[webmaster] ${site.id} could not photograph the proposal`, error);
                  return [];
                });
                seenImages.push(...shots.map((shot) => ({ ...shot, kind: "shot" as const })));
              }
              const entry = emdash ? touchedEntry(call.function.name, args, saved) : null;
              if (entry) touched.set(`${entry.collection}:${entry.id}`, entry);
              // A draft write answers with a short confirmation, never the entry it saved; a
              // read answers with everything it read. See confirmation().
              if (emdash && DRAFT_TOOLS.has(call.function.name)) {
                try {
                  text = confirmation(call.function.name, String(args.collection ?? ""), JSON.parse(saved), args, merge);
                } catch {
                  text = saved;
                }
              } else {
                text = saved;
              }
            }
          }
        } catch (error) {
          text = `Error: ${error instanceof Error ? error.message : String(error)}`;
        }
        console.log(`[webmaster] ${site.id} ${loop.label} ${call.function.name} ${call.function.arguments.slice(0, 160)} → ${text.slice(0, 200).replace(/\s+/g, " ")}`);
        if (text.length > MAX_TOOL_RESULT_CHARS) {
          text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut: ${text.length - MAX_TOOL_RESULT_CHARS} more characters were not shown]`;
        }
        return text;
      }),
    );
    const results = await withTimeout(calls, Math.max(1, turn.deadline - Date.now()), `${loop.label} round ${round + 1}'s tools`);
    message.tool_calls.forEach((call, index) => messages.push({ role: "tool", tool_call_id: call.id, content: results[index]! }));
    // Tool results are text only, so the photos a search found follow as one message the
    // model can look at, each labelled with its photo_id. The gateway takes at most
    // MAX_IMAGES_PER_TURN new images per turn: they are shared across this round's searches,
    // and the count of photos not shown is stated.
    /* The picture of the change comes first and says what it is. It used to arrive under the
       photo-search wording ("choose the ones that fit"), so the model read its own render as
       stock photos and answered from the diff. */
    const shots = seenImages.filter((image) => image.kind === "shot");
    if (shots.length) {
      messages.push({
        role: "user",
        content: [
          {
            type: "text",
            text: "Your change, rendered by a browser just now: 2×, cropped to what it touches, with each element's measured box beside it. This is the same picture the owner will see. Look at it before you answer.",
          },
          ...shots.flatMap((image) => [
            { type: "text" as const, text: image.label },
            { type: "image_url" as const, image_url: { url: image.dataUrl } },
          ]),
        ],
      });
    }
    const photos = seenImages.filter((image) => image.kind === "photo");
    if (photos.length) {
      const bySearch = new Map<string, SeenImage[]>();
      for (const image of photos) {
        const search = image.label.slice(image.label.indexOf("(search"));
        bySearch.set(search, [...(bySearch.get(search) ?? []), image]);
      }
      const perSearch = Math.max(1, Math.floor(MAX_IMAGES_PER_TURN / bySearch.size));
      const shown = [...bySearch.values()].flatMap((images) => images.slice(0, perSearch)).slice(0, MAX_IMAGES_PER_TURN);
      const hidden = photos.length - shown.length;
      messages.push({
        role: "user",
        content: [
          {
            type: "text",
            text: `These are the photos your searches found${hidden ? ` (the first ${perSearch} of each search; ${hidden} more were found but not shown: search again on its own to see more)` : ""}. Look at them and choose the ones that really fit: put {"photo_id": "…", "alt": "…"} in the image field, using the photo_id written above each.`,
          },
          ...shown.flatMap((image) => [
            { type: "text" as const, text: image.label },
            { type: "image_url" as const, image_url: { url: image.dataUrl } },
          ]),
        ],
      });
    }
  }
  return "";
}

/** What one group writer returned: its blocks, the keys it marked for removal, its report. */
type GroupOutcome = { blocks: PageBlocks; removed: string[]; title: string | null; report: string };

/**
 * One writer for one group of a page's sections. It answers through the local `write_sections`
 * tool, which code checks against the group (every block present, in order, with its keys); a
 * refused reply is answered with the reason inside the loop, and if the loop ends without a valid
 * reply the writer is asked once more with that reason. Null means this group was not written and
 * is left as it is (never dropped).
 */
async function runSectionWriter(
  turn: Turn,
  options: { label: string; system: string; user: string; group: PageBlocks; pageKeys: Set<string>; tools: unknown[] },
): Promise<GroupOutcome | null> {
  const { label, system, user, group, pageKeys, tools } = options;
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const captured: { value: { blocks: PageBlocks; removed: string[]; title: string | null } | null } = { value: null };
  let reason = "";
  const local = {
    write_sections: (args: Record<string, unknown>): string => {
      const checked = validateSectionGroup(group, args.blocks, pageKeys);
      if ("error" in checked) {
        reason = checked.error;
        return `Error: ${checked.error}. Call write_sections again with every section of your group, in the page's order.`;
      }
      captured.value = { blocks: checked.blocks, removed: checked.removed, title: typeof args.title === "string" && args.title.trim() ? args.title.trim() : null };
      return "Saved. Your sections will be joined with the rest of the page when every writer has finished.";
    },
  };
  // The loop's own rounds are the first chance to fix a refused reply; the second attempt here is
  // the one re-ask, with the reason, for a loop that ended without ever capturing the group.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) {
      messages.push({
        role: "user",
        content: `Your reply was not accepted: ${reason || "you did not return your group's sections"}. Call write_sections once with every section of your group (${group.map((block) => String(block._key)).join(", ")}), in the page's order, each with its _type, _version and _key.`,
      });
    }
    let report = "";
    try {
      report = await runLoop(turn, {
        label: attempt === 0 ? label : `${label} (again)`,
        messages,
        tools,
        allowed: new Set(["schema_get_block_type"]),
        maxRounds: 4,
        local,
      });
    } catch (error) {
      console.error(`[webmaster] ${turn.site.id} ${label}`, error);
    }
    if (captured.value) return { ...captured.value, report };
  }
  return null;
}

async function startTurn(database: D1Database, site: SiteRow, deadline: number, hold = false) {
  /* The connector reports a proposal as it is made, so the turn's card is the one this turn
     offered — never a neighbour's that happened to land in the same second. */
  const proposals = new Set<string>();
  const writes = new Set<string>();
  const holds: HeldCall[] = [];
  const connector = await withTimeout(
    connectorFor(database, site, {
      onProposal: (id) => proposals.add(id),
      onWrite: (id) => writes.add(id),
      // Only a turn whose change is held asks its connector to hold writes; a first build is
      // watched as it goes and writes live.
      ...(hold ? { onHold: (call: HeldCall) => holds.push(call) } : {}),
    }),
    Math.min(PREPARE_MS, Math.max(0, deadline - Date.now())),
    "connecting to this site",
  );
  // Only a site we provisioned has an MCP token and a signing key; a connected site's writes
  // go through its connector and need neither.
  const token = connector.provider === "emdash" ? ((await withTimeout(siteMcpToken(database, site.id), Math.min(PREPARE_MS, Math.max(0, deadline - Date.now())), "reading this site's webmaster token")) ?? "") : "";
  if (connector.provider === "emdash" && !token) throw new Error("This site has no webmaster token");
  const jwk = connector.provider === "emdash" ? (JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk) : ({} as SigningJwk);
  const complete = await withTimeout(llmSession(), Math.min(PREPARE_MS, Math.max(0, deadline - Date.now())), "reading the model keys");
  const listed = { tools: connector.tools as McpTool[] };
  const callTool = (name: string, args: Record<string, unknown>): Promise<string> => connector.call(name, args);
  // A first build on a design with a creative direction uses that direction's own photo set:
  // no lookup, nothing to run out of, and photos that belong to the business.
  const directed = (await recipeOf(site).catch(() => null))?.photos;
  // The database and the site id let a chosen photo queue its Unsplash download notification.
  const runPhoto = directed ? await designPhotoTools(directed.credits, directed, database, site.id) : await photoTools(database, site.id);
  const toolsFor = (allowed: Set<string>, extra: unknown[] = []): unknown[] => [
    ...listed.tools
      .filter((tool) => allowed.has(tool.name))
      .map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.inputSchema ?? { type: "object" } } })),
    // Photos are written into a page's image fields, and a connected site's pages are code.
    ...(connector.provider === "emdash" ? PHOTO_TOOLS : []),
    ...extra,
  ];
  const direction = (await recipeOf(site).catch(() => null));
  const turn: Turn = { database, site, token, complete, runPhoto, touched: new Map(), live: new Set(), photoSet: direction?.photos, usedPhotos: new Set<string>(), deadline, connector, proposals, writes, holds, hold };
  return { turn, jwk, callTool, toolsFor };
}

/**
 * Save the live site before a turn changes it. Reading the live site while the model writes
 * drafts is safe: drafts don't change what is live. A failed snapshot doesn't stop the turn.
 */
function snapshotBefore(database: D1Database, site: SiteRow, reason: string, author: string): Promise<string | null> {
  // A connected site has no whole-site snapshot to take; its writes are recorded one by one in
  // site_writes (the connector's own ledger), which is what an undo would reverse.
  if (site.provider !== "emdash") return Promise.resolve(null);
  // Bounded: the first build waits on this before anything goes live.
  return withTimeout(takeSnapshot(database, site, reason, author), SITE_CALL_MS * 4, "saving the site before a turn")
    .then((saved) => saved.snapshotId)
    .catch((error) => {
      console.error(`[webmaster] ${site.id} snapshot`, error);
      return null;
    });
}

/** Put one touched entry live. The look goes first so pages never show with the old one. */
async function goLive(database: D1Database, site: SiteRow, jwk: SigningJwk, turn: Turn, entry: { collection: string; id: string }, author: string) {
  const key = `${entry.collection}:${entry.id}`;
  if (turn.live.has(key)) return;
  turn.live.add(key);
  try {
    // Bounded: the reply is stored before this runs, so a slow publish leaves the page as it was
    // rather than holding the request open.
    await withTimeout(
      (async () => {
        const card = await cardFor(site.id, jwk, entry.collection, entry.id);
        const view = await readEntryView(site, entry.collection, entry.id);
        if (!view.draftRevision || view.draftRevision === view.liveRevision) return;
        if (!view.rev) {
          throw new Error(
            "The site did not return the revision token needed to publish this entry, so it was left unpublished. Ask for the change again.",
          );
        }
        await publishEntry(database, site, entry.collection, entry.id, card.title, author, {
          rev: view.rev,
          liveRevision: view.liveRevision,
          draftRevision: view.draftRevision,
        });
      })(),
      SITE_CALL_MS,
      `publishing ${key}`,
    );
  } catch (error) {
    // A discarded draft has nothing to publish; anything else is logged and the page stays as it was.
    console.warn(`[webmaster] ${site.id} publish ${key}`, error instanceof Error ? error.message : error);
  }
}

/**
 * Run work after the response has been sent, through the Worker's waitUntil, so a slow or
 * rate-limited photo-download flush never holds a turn open. Without a Worker context (a test, a
 * plain call) the work is left to run on its own; either way its failure never reaches the turn.
 */
async function afterResponse(work: Promise<unknown>): Promise<void> {
  const settled = work.catch((error) => console.error("[webmaster] background work", error));
  try {
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(settled);
  } catch (error) {
    console.error("[webmaster] could not schedule background work", error);
    void settled;
  }
}

/**
 * Said on an ordinary turn whose change could not be prepared for the owner's approval. The
 * drafts are still in the CMS and nothing went live, so asking again is the whole retry: there is
 * no publish here, and the owner has approved nothing.
 */
const HOLD_FAILED_NOTE =
  "Your new version is saved, but I couldn't get it ready for you to approve, so it is not on your site yet. Ask me again in a moment and I'll get it ready.";

/**
 * The same when a menu write was also held: the whole turn is refused together rather than
 * recording the menu alone, so neither the draft nor the menu change is prepared for approval.
 */
const HOLD_FAILED_WITH_MENU_NOTE =
  "Your new version is saved, but I couldn't get it ready for you to approve, so the menu change wasn't prepared either. Nothing was prepared: nothing is waiting for your approval, and neither change is on your site yet. Ask me again in a moment and I'll get both ready.";

/** Add that sentence to the answer just stored: the reply is kept, the retry is stated after it. */
async function noteHoldFailed(
  database: D1Database,
  siteId: string,
  messageId: string | null,
  reply: string,
  withMenu = false,
): Promise<void> {
  if (!messageId) return;
  await database
    .prepare("UPDATE chat_messages SET body = ?2 WHERE id = ?1")
    .bind(messageId, `${reply}\n\n${withMenu ? HOLD_FAILED_WITH_MENU_NOTE : HOLD_FAILED_NOTE}`)
    .run()
    .catch((error) => console.error(`[webmaster] ${siteId} could not note a failed hold`, error));
}

export async function finishTurn(
  database: D1Database,
  site: SiteRow,
  jwk: SigningJwk,
  turn: Turn,
  reply: string,
  author: string,
  snapshot: Promise<string | null>,
  askedId: string | null = null,
  /** A site we host: the turn's drafts are held for the owner instead of published. */
  hold = false,
) {
  // The reply must be stored even if publishing or the snapshot fails: a stored user message
  // with no answer is the one thing that leaves the chat stuck. So it is saved first, without
  // the cards, and updated with them once putting this turn's changes live worked. Every step
  // below is bounded, so this cannot hold the request open after the owner has read the answer.
  //
  // It is stored as "the answer to the owner's last message", so a turn that was abandoned and
  // answered with a stop message before it got here cannot also claim to have finished. Its
  // changes still go live: they are real, and the earlier message did not know about them.
  const messageId = await answerWithIdIfUnanswered(database, site.id, reply, askedId);
  if (!messageId) console.warn(`[webmaster] ${site.id} was already answered when it finished: publishing without a second reply`);
  try {
    const snapshotId = await withTimeout(snapshot, SITE_CALL_MS, "saving the site before this turn").catch((error) => {
      console.error(`[webmaster] ${site.id} snapshot`, error);
      return null;
    });
    const entries = [...turn.touched.values()].sort((a, b) => Number(b.collection === "theme" || b.collection === "code") - Number(a.collection === "theme" || a.collection === "code"));
    /* A site we host serves its published revision, and a turn writes drafts. Publishing them
       here is what put the owner's change live before she had seen it, so on an ordinary turn
       they are held instead: the page shows the new words, and approving is the publish.
       A first build still publishes as it goes — there the owner is watching the site appear. */
    const review = hold && site.provider === "emdash";
    let held: Awaited<ReturnType<typeof holdDrafts>> = null;
    let holdFailed = false;
    if (review && entries.length) {
      try {
        // Menu writes held in the same turn are recorded in the same change: the owner approves
        // the drafts and the menu together, and neither disappears behind the other.
        held = await holdDrafts(database, site, entries, author, firstSentence(reply) || null, undefined, turn.holds);
      } catch (error) {
        /* The drafts are in the CMS and nothing went live. What happens next is decided by the
           mode the turn is in, never by the result of the hold: there is no publish to fall back
           on, because the owner has not approved anything. Saying so is the retry. */
        holdFailed = true;
        console.error(`[webmaster] ${site.id} could not hold this turn's change`, error);
      }
    }
    // Only a turn that is not reviewing publishes here: the explicit first build, and the turns
    // that carry their own approval, keep their path exactly as it was.
    if (!review) {
      for (const entry of entries.filter((e) => e.collection === "theme" || e.collection === "code")) await goLive(database, site, jwk, turn, entry, author);
      await Promise.all(entries.filter((e) => e.collection !== "theme" && e.collection !== "code").map((entry) => goLive(database, site, jwk, turn, entry, author)));
    }
    if (holdFailed) await noteHoldFailed(database, site.id, messageId, reply, turn.holds.length > 0);
    // Unsplash asks that a chosen photo's download be pinged: send what this turn queued after the
    // response, so a slow or rate-limited library never holds the turn open.
    await afterResponse(flushPhotoDownloads(database));
    const changed = !review && entries.length
      ? await withTimeout(
          Promise.all(entries.map((entry) => cardFor(site.id, jwk, entry.collection, entry.id))),
          SITE_CALL_MS,
          "reading this turn's changes",
        )
      : [];
    // A change is held, not made live: the row is what the preview page reads, and the card is
    // how the owner finds it. Nothing about it is live, so no Undo is offered yet.
    const pending =
      held ??
      (!holdFailed && turn.holds.length
        ? await createPending(database, site, firstSentence(reply) || describeCalls(turn.holds), turn.holds, author).catch((error) => {
            console.error(`[webmaster] ${site.id} pending`, error);
            return null;
          })
        : null);
    /* One approval for a mixed turn. When this turn held content/menu calls and also made code
       proposals, the newest code proposal recorded by the turn (its last `code_propose` call) is
       linked with the held change in ONE frozen review, and the two get one card. Additional
       proposals in the same turn (rare) stay separate cards/reviews; the policy is deterministic
       so the same turn always links the same proposal. */
    const proposalIds = [...turn.proposals];
    const linkedProposalId =
      pending && review && site.provider === "emdash" && site.code_repo && proposalIds.length
        ? proposalIds[proposalIds.length - 1]!
        : null;
    // A proposal has no published entry to read: its own row is the card, and it links to the
    // exact stored review when one exists. Nothing about it is live, so no Undo is offered.
    const proposed = (
      await Promise.all(
        proposalIds
          .filter((id) => id !== linkedProposalId)
          .map(async (id) => {
            const row = await readProposal(database, id).catch(() => null);
            if (!row) return null;
            const proposalReview = row.revision?.identity
              ? await currentReviewForChange(database, site.id, { proposalId: row.id, identity: row.revision.identity }).catch(() => null)
              : null;
            const url = `/c/${site.customer_id}/preview/${row.id}${proposalReview ? `?r=${encodeURIComponent(proposalReview.id)}` : ""}`;
            return {
              collection: "code",
              id: row.id,
              title: row.message,
              previewUrl: url,
              status: "proposed",
              href: url,
              kind: "proposal" as const,
            };
          }),
      )
    ).flatMap((card) => (card ? [card] : []));
    const cards = [...changed, ...proposed];
    if (pending) {
      /* A hosted site with a workspace and a repository can render the held change as its own
         revision, so freeze its proposed content once, tied to this pending change (and to the
         turn's linked code proposal when there is one). A site without either keeps the existing
         sketch path. A failed freeze records a failed review linked to the change and never
         changes the turn's reply or loses the pending row. */
      let reviewId: string | null = null;
      if (site.provider === "emdash" && site.code_repo) {
        const frozen = await freezeHeldReview(database, site, pending, author, linkedProposalId);
        reviewId = frozen?.id ?? null;
      }
      const url = `/c/${site.customer_id}/preview/${pending.id}${reviewId ? `?r=${encodeURIComponent(reviewId)}` : ""}`;
      cards.push({
        collection: "content",
        id: pending.id,
        title: pending.message,
        previewUrl: url,
        status: "awaiting approval",
        href: url,
        kind: "pending" as const,
      });
    }
    // What this turn wrote on a connected site, in order: Undo puts exactly these back. It is
    // kept even when the turn produced no card, because a publish is a change too.
    const undoWrites = turn.writes.size ? JSON.stringify([...turn.writes]) : null;
    if (!messageId || (!cards.length && !undoWrites)) return;
    // The cards and the Undo point are what the owner needs to see what changed: attach them to
    // the message just stored. Undo restores the snapshot (or reverses the recorded writes).
    await database
      .prepare("UPDATE chat_messages SET cards_json = ?2, snapshot_id = ?3, undo_writes = ?4 WHERE id = ?1")
      .bind(messageId, cards.length ? JSON.stringify(cards) : null, changed.length ? snapshotId : null, undoWrites)
      .run();
  } catch (error) {
    console.error(`[webmaster] ${site.id} finish`, error);
  }
}

// --- Designs ----------------------------------------------------------------------------
//
// A site built with a design (src/designs/<id> in the template) follows that design's recipe:
// the creative brief written once, in advance, so the model fills a finished design instead of
// inventing one.

type Direction = { text: string; photos?: Parameters<typeof designPhotoTools>[1] };

async function recipeOf(site: SiteRow): Promise<{ id: string; name: string; recipe: string; direction: string | null; photos: Direction["photos"] | undefined } | null> {
  if (!site.design) return null;
  const design = (await readDesigns().catch(() => ({}) as Awaited<ReturnType<typeof readDesigns>>))[site.design];
  if (!design) return null;
  const direction: Direction | null = site.direction ? design.directions?.[site.direction] ?? null : null;
  return { id: site.design, name: design.name, recipe: design.recipe, direction: direction?.text ?? null, photos: direction?.photos };
}

function designSystem(design: { id: string; name: string; recipe: string; direction?: string | null } | null): string {
  if (!design) return "";
  return `

This site uses the "${design.name}" design. Its sections are the ones named ${design.id}_… (their descriptions say what each does); use those, not the generic marketing_ sections, and keep the design's look: change colours only to one of the palettes its recipe lists. Its recipe, written by its designer, says how to fill it:

${design.recipe}${design.direction ? `

This kind of business has its own creative direction, written for this design. It says what the design must make a visitor feel and which details carry it; follow it wherever the recipe leaves a choice (voice, which photos, what the page leads with). It never overrides a fact, the layout, or the recipe's rules about what may not be claimed:

${design.direction}` : ""}`;
}

/** The theme entry keeps its design whatever the model sends. */
function keepDesign(site: SiteRow, name: string, args: Record<string, unknown>) {
  if (site.design && name === "content_update" && args.collection === "theme" && args.data && typeof args.data === "object") {
    (args.data as Record<string, unknown>).design = site.design;
  }
}

// --- One chat turn ------------------------------------------------------------------------

/**
 * Every entry into a turn is wrapped so the turn stores exactly one assistant message: its
 * reply, or a plain message saying that it stopped and what the site is now. `finishTurn`
 * stores the reply before it publishes, so failing after it is not a silent turn either.
 * Whatever path a turn takes, the last word is answerIfUnanswered, aimed at the message this
 * turn stored, so a path added later cannot end silently and cannot answer another tab's either.
 */
async function answerTurn(
  database: D1Database,
  site: SiteRow,
  started: number,
  budget: number,
  run: (deadline: number, asked: { id: string | null }) => Promise<{ turn: Turn; jwk: SigningJwk; reply: string; author: string; snapshot: Promise<string | null> }>,
): Promise<void> {
  const asked: { id: string | null } = { id: null };
  try {
    const deadline = started + budget;
    const { turn, jwk, reply, author, snapshot } = await run(deadline, asked);
    await finishTurn(database, site, jwk, turn, reply, author, snapshot, asked.id, true);
  } catch (error) {
    console.error(`[webmaster] ${site.id} turn`, error);
    // Changes already put live stay, so the message says what the site is now rather than
    // claiming nothing changed.
    const touched = await changedSince(database, site.id, started).catch(() => 0);
    await answerWithIdIfUnanswered(
      database,
      site.id,
      touched
        ? "I stopped before I could finish. The changes I had already made are on your site; send it again, or ask for a smaller change."
        : stoppedReply(error),
      asked.id,
    ).catch((failed) => console.error(`[webmaster] ${site.id} could not store an answer`, failed));
  }
  // A turn inside its budget always had its reply stored by now, so this only writes when the
  // turn stopped somewhere the two above never reached (say a path added later).
  await answerWithIdIfUnanswered(database, site.id, stoppedReply(new TurnTimeout("this turn ran out of time")), asked.id).catch((failed) =>
    console.error(`[webmaster] ${site.id} could not store an answer`, failed),
  );
}

/**
 * How many entries this turn actually published: the honest word when a turn stopped early. Only
 * publishes count: an undo or a discard is not "the change that was asked for".
 */
async function changedSince(database: D1Database, siteId: string, since: number): Promise<number> {
  const row = await first<{ count: number }>(
    database
      .prepare("SELECT COUNT(*) AS count FROM site_publishes WHERE site_id = ?1 AND action = 'publish' AND created_at >= ?2")
      .bind(siteId, new Date(since).toISOString()),
  );
  return row?.count ?? 0;
}

/**
 * What a chat turn may do that a first-build writer may not: change part of a page. A writer is
 * told to build the page (and which sections to drop), so telling it that everything it does not
 * name is kept would contradict its brief. A chat turn only edits, so the blocks it leaves out
 * are kept for it by lib/webmaster's mergeBlocks.
 */
const CHAT_EDITING = `

Changing one thing on a page:
- Send only the blocks you change, each with the "_key" content_get showed, and only the fields you change on it. Every block you do not name stays exactly as it is, so a headline change is one block, not the whole page.
- To remove a block, send the page's remaining blocks in order, each without a "_key", and set "replaceBlocks": true: that list is then the page's new content.

A page the owner cannot find is not done:
- When you make a page, put it where a visitor reaches it: the menu at the top of the site (menu_list shows the menus; menu_get one, then menu_set_items with its whole list back plus one item for the new page, labelled with the page's title) or a link from a page that leads there. Send every existing item back exactly as it is, in the same order: you are adding one item, not rewriting the menu.

- Say in your answer where you linked it.`;

/** Said on an ordinary turn of a site we host: its changes wait for the owner's approval. */
const HOLD_NOTE = `

What you change now does not go on the live site when you finish. It is saved as a new version and held for the owner: the page next to this chat already shows it with her words changed, and it goes live when she approves it. So in one or two sentences say what you changed and that it is ready for her to look at. Never say it is done or live, and never tell her to publish: the approval is one button on the change beside the chat.`;

/**
 * The site as it is, read in code before the model's first round.
 *
 * A chat turn has a handful of rounds. Spent one call at a time on content_list, menu_list and
 * menu_get, that is most of them gone before anything is changed — which is how a plain "add a
 * line under the plans" ended with "I ran out of steps" and no change. The first build already
 * reads the site this way; a turn does the same, and keeps for the model only what it must read
 * itself: the page it edits (for its block keys, which the loop also fetches fresh).
 *
 * Deliberately not the pages' whole content: the index is what exists, and the full page is one
 * content_get away.
 */
async function readSiteNow(callTool: (name: string, args: Record<string, unknown>) => Promise<string>, connector: Connector): Promise<string> {
  // A connected site is read through its own tools: its pages are a sitemap, its content is a
  // CMS, and it has no menus or blocks to name.
  if (connector.provider !== "emdash") {
    const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await connector.call(name, args)) as any;
    const [listed, collections, posts, media, siteText] = await Promise.all([
      json("page_list").catch(() => ({ pages: [] })),
      json("schema_list_collections").catch(() => ({ collections: [] })),
      json("blog_list", { limit: 100 }).catch(() => ({ posts: [] })),
      json("media_list", { limit: 1 }).catch(() => ({ files: [] })),
      // The site-wide words that are content on this provider (the header's name and the line
      // under it), read here so a turn never describes them from memory. A site without the
      // collection answers an error and the line is simply absent.
      json("content_list", { collection: "SiteText", limit: 50 }).catch(() => null),
    ]);
    const text = ((siteText?.items ?? []) as { id: string; data?: Record<string, unknown> }[])
      .map((item) => ({ id: item.id, key: item.data?.key, en: item.data?.en, es: item.data?.es }))
      .filter((row) => row.key);
    return [
      "--- The site as it is now (read for you) ---",
      `Pages (${listed.pages?.length ?? 0}): ${JSON.stringify((listed.pages ?? []).slice(0, 40))}`,
      `CMS collections: ${JSON.stringify((collections.collections ?? []).map((collection: any) => collection.displayName || collection.id))}`,
      `Blog: ${posts.posts?.length ?? 0} posts; media library readable: ${media.files?.length ? "yes" : "no"}.`,
      ...(text.length ? [`The header's words, as they are now (collection SiteText, one row per piece): ${JSON.stringify(text)}`] : []),
      ...(connector.capabilities.codeRead ? ["The site's source is readable here: code_tree lists its files, code_read opens one with line numbers. \"look\" shows you a page as a reader sees it — call it whenever you want to see something, including before you change it."] : []),
      "Read a page with page_read, and a collection's items with content_list. Your pages are built from code, so their text and layout cannot be changed here; content, posts and media can.",
    ].join("\n");
  }
  const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callTool(name, args)) as any;
  const count = async (collection: string): Promise<string> => {
    try {
      const listed = await json("content_list", { collection, limit: 100, status: "published" });
      const items = (listed.items ?? []) as { data?: { title?: string } }[];
      return `${items.length} published${items.length ? ` (${items.slice(0, 8).map((item) => item.data?.title ?? "untitled").join(", ")})` : ""}`;
    } catch {
      return "not readable";
    }
  };
  const [list, menuList, products, posts, faqs, testimonials] = await Promise.all([
    json("content_list", { collection: "pages", limit: 100 }),
    json("menu_list").catch(() => []),
    count("products"),
    count("posts"),
    count("faqs"),
    count("testimonials"),
  ]);
  // Only what a page is called and where it lives: its blocks (with the "_key" an edit needs) are
  // one content_get away, and putting every page's whole content in the prompt costs far more
  // than it saves.
  /* A draft is what the owner has not approved: the site as it is now is what is live. */
  const pages = (
    (list.items ?? []) as { id: string; slug?: string; data?: { title?: string }; liveData?: { title?: string } | null }[]
  ).map((page) => ({
    id: page.id,
    slug: page.slug,
    title: (page.liveData ?? page.data)?.title,
  }));
  const menus = await Promise.all(
    ((menuList ?? []) as { name: string }[]).map((menu) => json("menu_get", { name: menu.name }).catch(() => null)),
  );
  return [
    "--- The site as it is now (read for you; the pages' full content is not included) ---",
    `Pages: ${JSON.stringify(pages)}`,
    `Menus: ${JSON.stringify(menus.filter(Boolean))}`,
    `Content: products ${products}; posts ${posts}; questions ${faqs}; testimonials ${testimonials}.`,
    "Read a page with content_get before you change it. A list page (/products, /blog) is a 404 while its collection is empty, so only link to it once something is published.",
  ].join("\n");
}

/**
 * Store what the owner typed, before anything runs.
 *
 * The message is written by the request and answered by a queue job, so the chat can show it at
 * once: the owner's words appear under a "working" line, not after a minute of an inert button.
 */
export async function saveOwnerMessage(database: D1Database, siteId: string, text: string, author: string): Promise<string> {
  return saveMessage(database, siteId, "user", text, [], author);
}

/**
 * The message a queued turn still has to answer, or null when there is nothing to run.
 *
 * The job carries the message id, not the text, so a retried delivery cannot answer a different
 * turn. A message something already answered is left alone: a queue retries after a failure, and
 * the turn may have stored its answer before the connection dropped — running the whole model
 * turn again to have `answerWithIdIfUnanswered` refuse it would spend minutes to write nothing.
 */
export async function pendingChatTurn(database: D1Database, siteId: string, messageId: string): Promise<string | null> {
  const row = await first<{ role: string; body: string; created_at: string }>(
    database.prepare("SELECT role, body, created_at FROM chat_messages WHERE id = ?1 AND site_id = ?2").bind(messageId, siteId),
  );
  if (!row || row.role !== "user") return null;
  const answered = await first<{ count: number }>(
    database
      .prepare("SELECT COUNT(*) AS count FROM chat_messages WHERE site_id = ?1 AND role = 'assistant' AND created_at >= ?2")
      .bind(siteId, row.created_at),
  );
  return (answered?.count ?? 0) > 0 ? null : row.body;
}

/**
 * Answer one stored owner message, once.
 *
 * If the site has its own workspace on the site-agent API, the message goes there: that assistant
 * has the repository checked out and can look. Otherwise the worker's own turn answers. The
 * owner's chat is the same either way - same conversation, same steps, same answer row.
 */
export async function runChatTurn(
  database: D1Database,
  site: SiteRow,
  messageId: string,
  author: string,
  /** How long this job waits inside a workspace turn before handing the rest to a collecting job,
   *  and the gap between its reads (a test does not wait out a real one). */
  options: { waitMs?: number; pollMs?: number } = {},
): Promise<ChatFollowUp | null> {
  const body = await pendingChatTurn(database, site.id, messageId);
  if (body === null) return null;
  const agent = await readSiteAgent(database, site.id).catch((error) => {
    console.error(`[webmaster] ${site.id} could not read its workspace`, error);
    return null;
  });
  if (agent) {
    const step = await runRecordStep(database, site, body);
    if (step.classification === "record_only" && step.answer) {
      await answerIfUnanswered(database, site.id, step.answer);
      return null;
    }
    return agentTurn(database, site, body, author, messageId, agent, {
      ...options,
      recordNote: step.workspaceNote ?? undefined,
    });
  }
  await webmasterTurn(database, site, body, author, messageId);
  return null;
}

/**
 * A turn still running when the wait inside its own job ended: what the collecting job needs.
 *
 * The submission and the collection are deliberately two messages on the queue. One job waited for
 * the whole turn, and a queue message has fifteen minutes; the owner's longest real turn took ten
 * minutes and twenty-eight seconds and was cut at ten, then reported as "the workspace did not
 * finish this turn in time. Nothing was changed." while the turn had in fact finished and written
 * its answer. A wait inside one job is a ceiling on the work; a second job that reads the same
 * conversation is not.
 */
export type ChatFollowUp = { conversationId: number; jobId: number | null; shippedAt: number };

/**
 * What the owner's dashboard knows, read for the workspace turn.
 *
 * The workspace has the repository and nothing else, so it used to answer from the code alone.
 * These are the same four records the dashboard shows her — the business she declared, what the
 * search board and the traffic say, and whether the last change went live — read beside each other
 * and handed over with the message. Context, not a plan: each read is bounded and cached, and one
 * that fails says so rather than turning into a zero.
 */
async function turnContext(database: D1Database, site: SiteRow): Promise<string> {
  const [profile, dashboard, briefing, released] = await Promise.all([
    readProfile(database, site.customer_id).catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the business record for its workspace`, error);
      return null;
    }),
    readDashboardFacts(database, site.customer_id)
      .then(dashboardSnapshot)
      .catch((error) => {
        console.error(`[webmaster] ${site.id} could not read the dashboard for its workspace`, error);
        return "";
      }),
    readBriefing(database, site.customer_id).catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the briefing for its workspace`, error);
      return "";
    }),
    readLastRelease(database, site.id).catch(() => null),
  ]);
  const release = released
    ? [
        "--- The last change to this site's code ---",
        `${released.title}: ${releaseLine(released.release)}.`,
        released.release.state === "succeeded"
          ? "It is live now: never describe it as proposed or waiting."
          : released.release.state === "failed"
            ? "It did not go live and the site is unchanged; if the owner asks, say what the build said."
            : "It is still building: the change is not live yet.",
      ].join("\n")
    : "";
  return [businessBlock(profile), dashboard, briefing, release].filter((part) => part.trim()).join("\n\n");
}

/** The record in facts, without the dashboard turn's instructions to save or ask. */
function businessBlock(profile: BusinessProfile | null): string {
  if (!profile) return "";
  const lines: string[] = [];
  if (profile.name) lines.push(`Business: ${profile.name}`);
  if (profile.brief) lines.push(`The business, in the owner's words: ${profile.brief.trim().slice(0, 1_200)}`);
  if (profile.market) lines.push(`Where: ${profile.market}`);
  if (profile.audience) lines.push(`Who it is for: ${profile.audience}`);
  if (profile.brand_voice) lines.push(`How it should sound: ${profile.brand_voice}`);
  if (profile.services.length) lines.push(`What they offer: ${profile.services.join("; ")}`);
  if (profile.topics.length) lines.push(`What customers ask: ${profile.topics.join("; ")}`);
  if (profile.goals.length) lines.push(`What the site should do: ${profile.goals.join("; ")}`);
  if (profile.facts.length) lines.push(`Facts the owner gave (the only ones to state): ${profile.facts.join("; ")}`);
  if (profile.language) lines.push(`The language the owner writes in: ${profile.language}`);
  return lines.join("\n");
}

/**
 * A review whose content could not be frozen, said where the owner already reads what the window
 * could not do.
 *
 * The turn is not undone by this: its answer is already stored, the revision is prepared and the
 * row still names it, and the next preparation of the preview writes the content again. So this is
 * a report — logged for us, and noted in the conversation the way a refused press is noted — not a
 * new state, a new column or a break in the turn. It is written after the answer and never before
 * it, so a message the owner has already had answered is not made to look unanswered.
 *
 * Not every refusal is a failure: a revision still being prepared refuses content by design and is
 * frozen by the frame that draws it, so that one is logged and never said (see below).
 */
async function noteUnfrozenReview(database: D1Database, site: SiteRow, identity: string, error: unknown): Promise<void> {
  const said = error instanceof Error ? error.message.trim() : String(error).trim();
  /* A revision that is still being prepared has not failed: the runtime refuses content for an
     identity it has not finished, and the preview restores the stored content later, when it draws
     that revision. Telling the owner here is the scare message for a revision that is merely on its
     way — so it is a log line and nothing more. Detected from what the runtime said, because the
     refusal is a 404 body, not a status this layer holds. */
  if (/not prepared/i.test(said)) {
    console.info(`[webmaster] ${site.id} revision ${identity}'s content is not frozen yet (still being prepared)`);
    return;
  }
  console.error(`[webmaster] ${site.id} could not freeze revision ${identity}'s content`, error);
  /* Bounded and without the workspace's own internals: what she can act on is that the window is
     not drawing this change yet, and that it is tried again. */
  await saveMessage(
    database,
    site.id,
    "assistant",
    `Your change was prepared, but the content this preview should show could not be frozen just now${
      said ? ` (${said.slice(0, 200)})` : ""
    }, so the window is not drawing it. It is written again the next time the preview is prepared.`,
    [],
    "webmaster",
  ).catch((failure) => {
    console.error(`[webmaster] ${site.id} could not note that revision ${identity}'s content was not frozen`, failure);
  });
}

/**
 * Freeze a held content change's proposed content into one durable review and push those stored
 * bytes to the workspace that renders it.
 *
 * The pending change is already recorded before this runs and is never lost, and the turn's reply
 * is never altered. A failure (build refusal, workspace unavailable, restore refusal) records a
 * failed review linked to the change with the reason and no ready content, so the owner sees the
 * preview could not be prepared and cannot approve the change by falling back to a sketch. The
 * source identity comes from the workspace's own prepared working copy (`prepare`); a repeat
 * freeze for the same change and identity returns the existing ready row.
 */
function cleanSourceValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function reviewProvenanceError(message: string): Error {
  const error = new Error(message);
  error.name = "ReviewSourceProvenanceError";
  return error;
}

function isProvenanceError(error: unknown): error is Error {
  return error instanceof Error && error.name === "ReviewSourceProvenanceError";
}

function wixPreviewError(message: string): Error {
  const error = new Error(message);
  error.name = "WixNativePreviewError";
  return error;
}

function isWixPreviewError(error: unknown): error is Error {
  return error instanceof Error && error.name === "WixNativePreviewError";
}

/**
 * The native Wix preview URL for one prepared revision, requested once and validated as https.
 *
 * An existing reusable review row for this exact revision already carries a verified preview: it is
 * kept rather than requesting a second one. Any refusal (no workspace, runtime non-2xx error,
 * timeout, malformed or non-https answer) is thrown as a Wix preview error so the caller records a
 * failed review and never lets a sketch become approvable.
 */
async function wixReviewPreviewUrl(
  database: D1Database,
  site: SiteRow,
  identity: string,
  existing: SiteReview | null,
): Promise<string | null> {
  if (site.provider !== "wix") return null;
  const reusable =
    existing && existing.status !== "superseded" && existing.status !== "failed" ? existing : null;
  const saved = wixNativePreviewUrl(reusable?.preview_url);
  if (saved) return saved;
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    throw wixPreviewError("The site's workspace is not available, so the native Wix preview could not be prepared.");
  }
  let preview: Awaited<ReturnType<typeof requestWixPreview>>;
  try {
    preview = await requestWixPreview(agent, identity);
  } catch (error) {
    const said = error instanceof Error && error.message.trim() ? error.message.trim() : "";
    throw wixPreviewError(said ? said.slice(0, 300) : "The native Wix preview could not be prepared.");
  }
  const url = wixNativePreviewUrl(preview.url);
  if (!url) {
    throw wixPreviewError("The workspace returned a Wix preview URL that is not a valid https address.");
  }
  return url;
}

/**
 * The exact source tree of a reviewed change, from only the two places that can prove one: the
 * workspace's immutable revision record, or a verified staging row for this same revision. It is
 * never the base commit, which names a different Git object.
 */
function exactSourceTree(baseCommit: string | null, ...candidates: (string | null | undefined)[]): string | null {
  for (const candidate of candidates) {
    const tree = cleanSourceValue(candidate);
    if (tree && tree !== baseCommit) return tree;
  }
  return null;
}

/** A verified staging tree for this exact revision, or null when nothing was staged for it. */
function stagedTreeFor(
  proposal: { staged?: { revision: string; tree: string } | null; revision?: { identity?: string } | null } | null,
  identity: string,
): string | null {
  const staged = proposal?.staged;
  if (!staged || staged.revision !== identity) return null;
  if (proposal?.revision?.identity && proposal.revision.identity !== identity) return null;
  return cleanSourceValue(staged.tree);
}

async function freezeHeldReview(
  database: D1Database,
  site: SiteRow,
  pending: { id: string; message: string; calls: HeldCall[] },
  author: string,
  proposalId: string | null = null,
): Promise<{ id: string; status: string } | null> {
  let review: Awaited<ReturnType<typeof freezeReview>> | null = null;
  let identity: string | null = null;
  let baseCommit: string | null = null;
  let tree: string | null = null;
  try {
    const agent = await readSiteAgent(database, site.id);
    if (!agent) throw new Error("The site's workspace is not available, so the preview could not be prepared.");
    const prepared = await prepareWorkspaceRevision(agent);
    identity = prepared?.identity ?? null;
    if (!identity) throw new Error("The workspace could not prepare a preview of this change.");
    if (prepared?.state && prepared.state !== "prepared") {
      throw reviewProvenanceError(`The workspace revision is ${prepared.state}, not prepared, so its exact source cannot be established yet.`);
    }
    baseCommit = cleanSourceValue(prepared?.baseCommit);
    let snapshotTree = cleanSourceValue(prepared?.tree);
    /* The prepare response may carry only the identity on an older workspace. The revision's own
       immutable state record still names its base commit — and, when the runtime exposes it, its
       exact source tree. Read it only when something is missing, and never fill a missing field
       from another. */
    if (!baseCommit || !snapshotTree) {
      const snapshot = await readRevisionSnapshot(agent, identity).catch(() => null);
      if (snapshot) {
        if (snapshot.state && snapshot.state !== "prepared") {
          throw reviewProvenanceError(`The workspace revision is ${snapshot.state}, not prepared, so its exact source cannot be established yet.`);
        }
        baseCommit = baseCommit ?? cleanSourceValue(snapshot.baseCommit);
        snapshotTree = snapshotTree ?? cleanSourceValue(snapshot.tree);
      }
    }
    const workspaceTree = exactSourceTree(baseCommit, snapshotTree);

    const linkedProposal = proposalId ? await readProposal(database, proposalId).catch(() => null) : null;
    if (proposalId && !linkedProposal) {
      throw reviewProvenanceError("The linked code change could not be read, so the review's exact source cannot be established.");
    }
    if (linkedProposal?.revision) {
      const revision = linkedProposal.revision;
      if (revision.identity !== identity) {
        throw reviewProvenanceError(
          "The linked code change and the workspace preview name different source revisions, so the review's exact source cannot be established.",
        );
      }
      if (revision.state !== "prepared") {
        throw reviewProvenanceError("The linked code change's source revision is not prepared, so the review's exact source cannot be established.");
      }
      const revisionBase = cleanSourceValue(revision.baseCommit);
      if (!revisionBase) {
        throw reviewProvenanceError("The linked code change does not name its base commit, so the review's exact source cannot be established.");
      }
      if (baseCommit && baseCommit !== revisionBase) {
        throw reviewProvenanceError(
          "The workspace preview and the linked code change name different base commits, so the review's exact source cannot be established.",
        );
      }
      baseCommit = revisionBase;
      const revisionTree = exactSourceTree(baseCommit, revision.tree);
      if (workspaceTree && revisionTree && workspaceTree !== revisionTree) {
        throw reviewProvenanceError(
          "The workspace preview and the linked code change name different source trees, so the review's exact source cannot be established.",
        );
      }
      const snapshotTree = workspaceTree ?? revisionTree;
      const staged = stagedTreeFor(linkedProposal, identity);
      if (snapshotTree && staged && snapshotTree !== staged) {
        throw reviewProvenanceError(
          "The staged source tree does not match the reviewed workspace snapshot, so the review's exact source cannot be established.",
        );
      }
      tree = snapshotTree ?? staged;
      if (!tree) {
        throw reviewProvenanceError("The linked code change does not name its exact source tree, so the review's exact source cannot be established.");
      }
    } else {
      /* A code proposal with no workspace revision (for example a branch opened directly) can still
         use the prepared workspace snapshot's identity and base commit; its staged tree is used
         only when verified for this exact revision. */
      tree = workspaceTree ?? stagedTreeFor(linkedProposal, identity);
    }

    const content = await buildReviewContent(database, site, { calls: pending.calls });
    const existing =
      site.provider === "wix"
        ? await currentReviewForChange(database, site.id, {
            ...(proposalId ? { proposalId } : { changeId: pending.id }),
            identity,
          }).catch(() => null)
        : null;
    const previewUrl = await wixReviewPreviewUrl(database, site, identity, existing);
    review = await freezeReview(database, site, {
      message: pending.message,
      changeId: pending.id,
      proposalId,
      identity,
      baseCommit,
      tree,
      calls: pending.calls,
      author,
      previewUrl,
      content,
    });
    await restoreReviewContent(database, site, review);
    return { id: review.id, status: review.status };
  } catch (error) {
    const said = error instanceof Error ? error.message.trim() : String(error).trim();
    console.error(`[webmaster] ${site.id} could not freeze the held change's review`, error);
    try {
      if (review) {
        await settleReview(database, review.id, "failed", said.slice(0, 300) || "The preview could not be restored.");
        return { id: review.id, status: "failed" };
      }
      const failed = await recordFailedReview(database, site, {
        message: pending.message,
        changeId: pending.id,
        proposalId,
        identity,
        baseCommit,
        tree,
        calls: pending.calls,
        author,
        error: said || "The preview could not be prepared.",
      });
      return { id: failed.id, status: failed.status };
    } catch (recordError) {
      console.error(`[webmaster] ${site.id} could not record the failed review of its held change`, recordError);
      return null;
    }
  }
}

/**
 * Freeze one prepared revision's durable review and push its stored content to the workspace.
 *
 * Called from the one place every recording of a working copy goes through, so a revision the turn
 * prepared has its review content saved once before the window can draw it. The dashboard's review
 * row is the one frozen copy: a repeat for the same proposal and identity returns that row without
 * building live content again. Restoring it to the workspace is the only write here; a revision
 * still being prepared (the runtime's own refusal) is logged as information and no scare message,
 * and the next restore retries it.
 */
type ProposalFreezeOutcome =
  | { ok: true; review: SiteReview }
  | {
      ok: false;
      kind: "preparing";
      error: unknown;
      said: string;
      proposal: Awaited<ReturnType<typeof readProposal>>;
      baseCommit: string | null;
      tree: string | null;
    }
  | {
      ok: false;
      kind: "wix-preview" | "provenance" | "other";
      error: unknown;
      said: string;
      proposal: Awaited<ReturnType<typeof readProposal>>;
      baseCommit: string | null;
      tree: string | null;
    };

/** How long a review freeze waits for a workspace revision that is still preparing. */
export const REVIEW_FREEZE_MAX_ATTEMPTS = 15;
export const REVIEW_FREEZE_DELAY_S = 60;

function revisionPreparingOutcome(
  proposal: Awaited<ReturnType<typeof readProposal>>,
  revision: PreviewRevision,
): Extract<ProposalFreezeOutcome, { ok: false; kind: "preparing" }> {
  const said = "The workspace revision is preparing, not prepared, so the review's exact source cannot be established yet.";
  return {
    ok: false,
    kind: "preparing",
    error: reviewProvenanceError(said),
    said,
    proposal,
    baseCommit: cleanSourceValue(revision.baseCommit),
    tree: exactSourceTree(cleanSourceValue(revision.baseCommit), revision.tree),
  };
}

function updatedRevisionFromFreshRead(
  revision: PreviewRevision,
  fresh: { state: string | null; baseCommit: string | null; tree: string | null },
): PreviewRevision {
  const state =
    fresh.state === "preparing" || fresh.state === "prepared" || fresh.state === "failed" || fresh.state === "absent"
      ? fresh.state
      : "absent";
  return {
    ...revision,
    state,
    baseCommit: fresh.baseCommit ?? revision.baseCommit,
    ...(fresh.tree ? { tree: fresh.tree } : {}),
  };
}

async function scheduleReviewFreeze(
  database: D1Database,
  siteId: string,
  proposalId: string,
  identity: string,
  attempt: number,
): Promise<void> {
  if (!proposalId || attempt > REVIEW_FREEZE_MAX_ATTEMPTS) return;
  try {
    const { enqueueSiteJob } = await import("./site-jobs");
    await enqueueSiteJob(
      { kind: "review-freeze", siteId, proposalId, identity, attempt },
      { database, delaySeconds: REVIEW_FREEZE_DELAY_S, inline: false },
    );
  } catch (error) {
    console.error(`[webmaster] ${siteId} could not schedule the review freeze of revision ${identity}`, error);
  }
}

async function freezeProposalRevision(
  database: D1Database,
  site: SiteRow,
  identity: string,
  proposalId?: string | null,
  author?: string | null,
): Promise<ProposalFreezeOutcome> {
  let proposal = proposalId ? await readProposal(database, proposalId).catch(() => null) : null;
  let baseCommit: string | null = null;
  let tree: string | null = null;
  try {
    if (!proposal) {
      throw reviewProvenanceError("The code change could not be read, so the review's exact source cannot be established.");
    }
    let revision = proposal.revision?.identity === identity ? proposal.revision : null;
    if (!revision) {
      throw reviewProvenanceError("This revision is not the proposal's current source revision, so the review's exact source cannot be established.");
    }
    if (revision.state !== "prepared") {
      /* A revision still being built is a normal transient state, not a provenance failure. Read
         the workspace's own state record; once it says prepared, point the proposal at that exact
         revision and freeze with its base commit and tree. A terminal state is still a refusal. */
      if (revision.state === "preparing") {
        const agent = await readSiteAgent(database, site.id).catch(() => null);
        if (!agent) return revisionPreparingOutcome(proposal, revision);
        const snapshot = await readRevisionSnapshot(agent, identity).catch(() => null);
        if (snapshot) {
          const freshState = cleanSourceValue(snapshot.state) ?? "absent";
          if (freshState === "preparing") return revisionPreparingOutcome(proposal, revision);
          if (freshState !== "prepared") {
            const updated = updatedRevisionFromFreshRead(revision, snapshot);
            await setProposalRevision(database, proposal.id, proposal.preview, updated).catch(() => undefined);
            proposal = { ...proposal, revision: updated };
            throw reviewProvenanceError(
              `The workspace revision is ${freshState}, not prepared, so the review's exact source cannot be established.`,
            );
          }
          const updated = updatedRevisionFromFreshRead(revision, { ...snapshot, state: "prepared" });
          await setProposalRevision(database, proposal.id, proposal.preview, updated);
          proposal = { ...proposal, revision: updated };
          revision = updated;
        } else {
          const current = await readCurrentPreparedRevision(agent).catch(() => null);
          if (current && current.identity !== identity) {
            throw reviewProvenanceError(
              `The workspace no longer holds revision ${identity}, so the review's exact source cannot be established.`,
            );
          }
          return revisionPreparingOutcome(proposal, revision);
        }
      } else {
        throw reviewProvenanceError(`The workspace revision is ${revision.state}, not prepared, so the review's exact source cannot be established.`);
      }
    }
    baseCommit = cleanSourceValue(revision.baseCommit);
    if (!baseCommit) {
      throw reviewProvenanceError("The workspace revision does not name its base commit, so the review's exact source cannot be established.");
    }
    const snapshotTree = exactSourceTree(baseCommit, revision.tree);
    const staged = stagedTreeFor(proposal, identity);
    if (snapshotTree && staged && snapshotTree !== staged) {
      throw reviewProvenanceError(
        "The staged source tree does not match the reviewed workspace snapshot, so the review's exact source cannot be established.",
      );
    }
    tree = snapshotTree ?? staged;
    const existing =
      site.provider === "wix"
        ? await currentReviewForChange(database, site.id, { proposalId: proposal.id, identity }).catch(() => null)
        : null;
    const previewUrl = await wixReviewPreviewUrl(database, site, identity, existing);
    const review = await freezeReview(database, site, {
      message: proposal.message ?? "",
      proposalId: proposal.id,
      identity,
      baseCommit,
      tree,
      author: author ?? proposal.author ?? null,
      calls: [],
      previewUrl,
    });
    await restoreReviewContent(database, site, review);
    return { ok: true, review };
  } catch (error) {
    const kind = isWixPreviewError(error) ? "wix-preview" : isProvenanceError(error) ? "provenance" : "other";
    const raw = error instanceof Error ? error.message.trim() : String(error).trim();
    const said =
      raw ||
      (kind === "wix-preview"
        ? "The native Wix preview could not be prepared."
        : kind === "provenance"
          ? "The review's exact source could not be established."
          : "");
    return { ok: false, kind, error, said, proposal, baseCommit, tree };
  }
}

async function recordProposalFreezeFailure(
  database: D1Database,
  site: SiteRow,
  identity: string,
  outcome: Extract<ProposalFreezeOutcome, { ok: false }>,
  author?: string | null,
): Promise<void> {
  const wixPreview = outcome.kind === "wix-preview";
  const proposal = outcome.proposal;
  const said = outcome.said;
  console.error(
    `[webmaster] ${site.id} could not ${
      wixPreview ? "prepare the native Wix preview" : "record the exact source"
    } of revision ${identity}`,
    outcome.error,
  );
  try {
    await recordFailedReview(database, site, {
      message: proposal?.message ?? "",
      proposalId: proposal?.id ?? null,
      identity,
      baseCommit: outcome.baseCommit,
      tree: outcome.tree,
      author: author ?? proposal?.author ?? null,
      calls: [],
      error: said,
      previewUrl: null,
    });
  } catch (recordError) {
    console.error(`[webmaster] ${site.id} could not record the failed review of revision ${identity}`, recordError);
  }
  await saveMessage(
    database,
    site.id,
    "assistant",
    `${
      wixPreview
        ? "This change's native Wix preview could not be prepared, so it cannot be approved"
        : "This change's exact source could not be recorded, so it cannot be approved"
    }${said ? ` (${said.slice(0, 200)})` : ""}. Use Prepare preview again on the change to try again.`,
    [],
    "webmaster",
  ).catch((failure) => {
    console.error(
      `[webmaster] ${site.id} could not note that revision ${identity}'s ${
        wixPreview ? "native Wix preview was not prepared" : "source was not established"
      }`,
      failure,
    );
  });
}

async function freezeRevisionContent(
  database: D1Database,
  site: SiteRow,
  identity: string | null | undefined,
  proposalId?: string | null,
  author?: string | null,
): Promise<void> {
  if (!identity) return;
  const outcome = await freezeProposalRevision(database, site, identity, proposalId, author);
  if (outcome.ok) return;
  if (outcome.kind === "preparing") {
    const id = outcome.proposal?.id ?? proposalId ?? "";
    console.info(`[webmaster] ${site.id} revision ${identity}'s review is waiting for the revision to finish preparing`);
    await scheduleReviewFreeze(database, site.id, id, identity, 1);
    return;
  }
  if (outcome.kind === "wix-preview" || outcome.kind === "provenance") {
    await recordProposalFreezeFailure(database, site, identity, outcome, author);
    return;
  }
  await noteUnfrozenReview(database, site, identity, outcome.error);
}

const reviewFreezeLocks = new Map<string, Promise<void>>();

/**
 * Resume freezing a review whose workspace revision was still preparing when the turn finished.
 * The job retries with bounded delay; only terminal states or the spent attempts record a failure.
 * Duplicate deliveries for the same revision run one after the other, so the second sees the first
 * review and never freezes a second copy.
 */
export async function resumeProposalReviewFreeze(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  identity: string,
  attempt: number,
): Promise<void> {
  const key = `${site.id}:${proposalId}:${identity}`;
  const previous = reviewFreezeLocks.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => resumeProposalReviewFreezeOnce(database, site, proposalId, identity, attempt));
  reviewFreezeLocks.set(key, run);
  try {
    await run;
  } finally {
    if (reviewFreezeLocks.get(key) === run) reviewFreezeLocks.delete(key);
  }
}

async function resumeProposalReviewFreezeOnce(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  identity: string,
  attempt: number,
): Promise<void> {
  const proposal = await readProposal(database, proposalId).catch(() => null);
  if (!proposal || proposal.site_id !== site.id || proposal.status !== "proposed") return;
  if (proposal.revision?.identity !== identity) return;
  const existing = await currentReviewForChange(database, site.id, { proposalId, identity }).catch(() => null);
  if (existing) return;
  const outcome = await freezeProposalRevision(database, site, identity, proposalId, proposal.author ?? null);
  if (outcome.ok) return;
  if (outcome.kind === "preparing") {
    if (attempt < REVIEW_FREEZE_MAX_ATTEMPTS) {
      await scheduleReviewFreeze(database, site.id, proposalId, identity, attempt + 1);
      return;
    }
    const minutes = Math.round((REVIEW_FREEZE_MAX_ATTEMPTS * REVIEW_FREEZE_DELAY_S) / 60);
    const said = `The workspace revision is still preparing after about ${minutes} minutes, so the review's exact source could not be established yet.`;
    await recordProposalFreezeFailure(
      database,
      site,
      identity,
      {
        ok: false,
        kind: "provenance",
        error: reviewProvenanceError(said),
        said,
        proposal: outcome.proposal,
        baseCommit: outcome.baseCommit,
        tree: outcome.tree,
      },
      proposal.author ?? null,
    );
    return;
  }
  if (outcome.kind === "wix-preview" || outcome.kind === "provenance") {
    await recordProposalFreezeFailure(database, site, identity, outcome, proposal.author ?? null);
    return;
  }
  await noteUnfrozenReview(database, site, identity, outcome.error);
}

export type ProposalPreviewRetryResult =
  | { status: "ready"; review: SiteReview }
  | { status: "failed"; reviewId: string; error: string }
  | { status: "refused"; reviewId: string | null; reason: string };

/**
 * Prepare a failed change's native Wix preview again for the same exact revision.
 *
 * The failed review is the durable record of the refusal; nothing is prepared in the workspace and
 * no new revision is named. The revision must still be the workspace's current prepared revision
 * and the failed review must be the change's latest one, and a conditional claim on the failed row
 * keeps two concurrent presses from freezing two reviews.
 */
export async function retryFailedProposalPreview(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  reviewId?: string | null,
  author?: string | null,
): Promise<ProposalPreviewRetryResult> {
  if (site.provider !== "wix") {
    return { status: "refused", reviewId: null, reason: "Only a Wix change has a native Wix preview to prepare again." };
  }
  const proposal = await readProposal(database, proposalId).catch(() => null);
  if (!proposal || proposal.site_id !== site.id) {
    return { status: "refused", reviewId: null, reason: "That change is not on this site, so its preview was not prepared again." };
  }
  if (proposal.status !== "proposed") {
    return {
      status: "refused",
      reviewId: null,
      reason: `That change is ${proposal.status}, so there is no preview to prepare again.`,
    };
  }
  const identity = proposal.revision?.identity?.trim() || null;
  if (!identity) {
    return {
      status: "refused",
      reviewId: null,
      reason: "This change has no prepared revision whose preview can be prepared again.",
    };
  }
  const latest = await currentReviewForChange(database, site.id, { proposalId: proposal.id }).catch(() => null);
  if (!latest) {
    return { status: "refused", reviewId: null, reason: "This change has no failed preview to prepare again." };
  }
  const wanted = reviewId?.trim() || null;
  if (wanted && latest.id !== wanted) {
    return {
      status: "refused",
      reviewId: latest.id,
      reason:
        latest.status === "ready" && latest.preview_url
          ? "This preview is already ready."
          : "That failed preview is no longer this change's latest review, so nothing was prepared again.",
    };
  }
  if (latest.status === "preparing") {
    return { status: "refused", reviewId: latest.id, reason: "This preview is already being prepared." };
  }
  if (latest.status === "ready" && latest.preview_url) {
    return { status: "refused", reviewId: latest.id, reason: "This preview is already ready." };
  }
  if (latest.status !== "failed") {
    return {
      status: "refused",
      reviewId: latest.id,
      reason: "This change's latest preview has not failed, so there is nothing to prepare again.",
    };
  }
  if (latest.proposal_id !== proposal.id || latest.change_id) {
    return { status: "refused", reviewId: latest.id, reason: "That failed review is not this code change's preview, so nothing was prepared again." };
  }
  if (!isRetryablePreviewFailure(latest)) {
    return {
      status: "refused",
      reviewId: latest.id,
      reason: "That failed preview was not caused by preparing the preview, so it cannot be prepared again here.",
    };
  }
  if ((latest.source?.identity ?? null) !== identity) {
    return {
      status: "refused",
      reviewId: latest.id,
      reason: "This review is for an older revision of the change, so its native Wix preview cannot be prepared again.",
    };
  }
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) {
    return {
      status: "refused",
      reviewId: latest.id,
      reason: "The site's workspace is not available, so the native Wix preview could not be prepared again.",
    };
  }
  const current = await readCurrentPreparedRevision(agent).catch(() => null);
  if (!current || current.identity !== identity || current.state !== "prepared") {
    return {
      status: "refused",
      reviewId: latest.id,
      reason: "This revision is no longer the workspace's current prepared revision, so its preview cannot be prepared again. Ask for the change again.",
    };
  }
  if (proposal.revision && proposal.revision.state !== "prepared") {
    const updated = updatedRevisionFromFreshRead(proposal.revision, { ...current, state: "prepared" });
    await setProposalRevision(database, proposal.id, proposal.preview, updated);
    proposal.revision = updated;
  }
  const claimed = await claimFailedReviewPreviewRetry(database, site.id, latest.id);
  if (!claimed) {
    return { status: "refused", reviewId: latest.id, reason: "This preview is already being prepared." };
  }
  const outcome = await freezeProposalRevision(
    database,
    site,
    identity,
    proposal.id,
    author ?? latest.author ?? proposal.author ?? null,
  );
  if (outcome.ok) {
    await releaseFailedReviewPreviewRetry(database, latest.id).catch((failure) => {
      console.error(`[webmaster] ${site.id} could not release its preview retry claim for review ${latest.id}`, failure);
    });
    return { status: "ready", review: outcome.review };
  }
  const wixPreview = outcome.kind === "wix-preview";
  const said =
    outcome.said || (wixPreview ? "The native Wix preview could not be prepared." : "The review's exact source could not be established.");
  console.error(
    `[webmaster] ${site.id} could not ${
      wixPreview ? "prepare the native Wix preview" : "record the exact source"
    } of revision ${identity} when preparing it again`,
    outcome.error,
  );
  await releaseFailedReviewPreviewRetry(
    database,
    latest.id,
    outcome.kind === "other" ? latest.error ?? null : said,
  ).catch((failure) => {
    console.error(`[webmaster] ${site.id} could not release its preview retry claim for review ${latest.id}`, failure);
  });
  return { status: "failed", reviewId: latest.id, error: said };
}

/**
 * The change a workspace turn left in the checkout, recorded where the design window looks.
 *
 * The turn edits a repository; the owner looks at a page built from it — so what is recorded is
 * the **revision** the workspace prepared from the working copy (the site's own source, served by
 * the site's own runtime), together with its identity. The sketch is still stored beside it, a
 * labelled approximation for the case where no revision could be prepared. Nothing here is staged:
 * the row carries no branch, so it is not offered for release.
 */
export async function recordWorkingCopy(
  database: D1Database,
  site: SiteRow,
  asked: string,
  reply: string,
  working: WorkingCopy | null,
  author: string,
): Promise<void> {
  if (!working?.dirty) return;
  const patch = working.patch;
  const revision = readRevision(working.revision);
  const preview = patch ? { css: patch.css ?? undefined, html: patch.html ?? [] } : null;
  const drew = Boolean(preview?.css?.trim()) || Boolean(preview?.html?.length);
  const diff = (working.diff || "").slice(0, 8_000);
  /* Asked to look at the change it already made, the turn leaves the same working copy behind.
     That is the same change, not a second one: it keeps its row and its place in the list, and the
     row is pointed at whatever has been prepared since — a revision recorded while it was still
     preparing must not stay "preparing" for the window. */
  const previous = await latestWorkspaceProposal(database, site.id).catch(() => null);
  if (previous && previous.files[0]?.replace === diff) {
    /* A turn that changed nothing can prepare a new revision identity for the same working copy.
       Its exact source tree is the change's existing ready review's tree: keep that review and
       the revision it names, rather than superseding it and asking for a new Wix preview. An
       unknown tree falls back to the ordinary recording path below. */
    const preparedTree =
      revision?.state === "prepared" && cleanSourceValue(revision.baseCommit)
        ? exactSourceTree(cleanSourceValue(revision.baseCommit), revision.tree)
        : null;
    if (revision?.identity && preparedTree) {
      const current = await currentReviewForChange(database, site.id, { proposalId: previous.id }).catch(() => null);
      const currentTree = current?.source?.tree
        ? exactSourceTree(cleanSourceValue(current.source.base_commit), current.source.tree)
        : null;
      if (
        current &&
        current.status === "ready" &&
        current.proposal_id === previous.id &&
        current.source?.identity === previous.revision?.identity &&
        currentTree === preparedTree &&
        (site.provider !== "wix" || Boolean(wixNativePreviewUrl(current.preview_url)))
      ) {
        return;
      }
    }
    await setProposalRevision(database, previous.id, drew ? preview : previous.preview, revision ?? previous.revision);
    /* The turn's own revision is frozen against the row it belongs to, so the durable review and
       the proposal always point at the same revision. Both callers (the inline turn and the
       collecting job) come through this function, so the turn is covered as well as a window ask. */
    await freezeRevisionContent(database, site, revision?.identity, previous.id, author);
    return;
  }
  const created = await createProposal(database, {
    site_id: site.id,
    customer_id: site.customer_id,
    message: (asked.trim() || firstSentence(reply) || "A change to your site's code").slice(0, 160),
    branch: "",
    url: "",
    pull_request: false,
    files: [
      {
        path: working.files.join("\n") || "the working copy",
        find: "",
        replace: diff,
      },
    ],
    preview: drew ? preview : null,
    revision,
    author,
  });
  await freezeRevisionContent(database, site, revision?.identity, created.id, author);
}

/**
 * The turn answered by the site's own workspace.
 *
 * Steps are written to the message as they arrive, so the owner watches the same work the
 * workspace is doing rather than a spinner. A failure is one sentence she can act on: the
 * workspace's own reasons (a missing checkout, a branch) go to the log, not into her chat.
 */
/** How long the job that took the click waits inside the turn. A short change lands in that job, so
 *  the chat reads its answer without a second round trip; a longer one hands the rest to a
 *  collecting job rather than failing at this job's deadline. */
const INLINE_TURN_MS = 150_000;

async function agentTurn(
  database: D1Database,
  site: SiteRow,
  userText: string,
  author: string,
  askedId: string,
  agent: SiteAgent,
  wait: { waitMs?: number; pollMs?: number; recordNote?: string } = {},
): Promise<ChatFollowUp | null> {
  try {
    const context = await turnContext(database, site);
    /* No step text: the workspace's steps are the commands it runs — `sed -n '320,350p' …`,
       `npm run build` — and the owner asked not to watch those. One line of its own goes on the
       message instead (lib/working-lines), and the collecting job advances it while it waits. */
    await setProgress(database, askedId, workingLine(0)).catch(() => {});
    // The platform record step may already have saved the business facts in this message: say so
    // in front of the workspace prompt so it does not propose them again as website copy.
    const prompt = wait.recordNote ? `${wait.recordNote}\n\n${userText}` : userText;
    const answer = await askSiteAgent(agent, prompt, undefined, {
      context,
      turnMs: wait.waitMs ?? INLINE_TURN_MS,
      pollMs: wait.pollMs,
    });
    if (answer.conversationId !== agent.conversationId) {
      await saveSiteAgent(database, { ...agent, conversationId: answer.conversationId }).catch((error) => {
        console.error(`[webmaster] ${site.id} could not keep its workspace conversation`, error);
      });
    }
    if (answer.unsettled) {
      /* Still working, and the workspace's own budget — not this job's room — decides whether it
         finishes. Nothing is written here: a collecting job reads the same conversation back and
         stores the answer when it arrives. */
      return { conversationId: answer.conversationId, jobId: answer.jobId, shippedAt: Date.now() };
    }
    /* Where the turn's time went, from the marks the workspace stored, so "why was that slow?" is
       answered from a measurement instead of an impression. A phase nobody recorded is absent. */
    const phases = jobPhases(answer.timings);
    if (phases.length) {
      const tools = jobToolCount(answer.timings);
      console.log(
        `[webmaster] ${site.id} turn ${jobElapsedMs(answer.timings) ?? "?"} ms in ${tools ?? "?"} tool calls: ` +
          phases.map((phase) => `${phase.label} ${phase.ms}ms`).join(", "),
      );
    }
    await saveMessage(database, site.id, "assistant", answer.reply, [], author, null, answer.timings);
    await recordWorkingCopy(database, site, userText, answer.reply, answer.working, author).catch((error) => {
      console.error(`[webmaster] ${site.id} could not record what its workspace changed`, error);
    });
  } catch (error) {
    console.error(`[webmaster] ${site.id} workspace turn failed`, error);
    const detail = error instanceof Error ? error.message : String(error);
    const body = detail.startsWith("the workspace")
      ? `I could not finish that one: ${detail}. Nothing has gone live. Ask me again, or ask for something smaller.`
      : "I could not finish that one, and nothing has gone live. Ask me again, or ask for something smaller.";
    await saveMessage(database, site.id, "assistant", body, [], author);
  } finally {
    await setProgress(database, askedId, "").catch(() => {});
  }
  return null;
}

/**
 * Read a turn back after the job that sent it has let go.
 *
 * The workspace owns the turn's budget; this reads the same conversation and job and writes the
 * answer into the owner's chat when there is one. It is called repeatedly by a queue job (see
 * `chat-collect`, lib/site-jobs.ts) and returns `waiting` while the turn is still running, so
 * nothing here decides the turn is over: that was the cap. A failure is one plain sentence — the
 * workspace's own text is the command line it ran, and that is not for her chat.
 */
export async function collectChatTurn(
  database: D1Database,
  site: SiteRow,
  messageId: string,
  author: string,
  followUp: ChatFollowUp,
  attempt = 0,
): Promise<"stored" | "waiting" | "lost"> {
  const asked = await pendingChatTurn(database, site.id, messageId);
  if (asked === null) return "stored";
  const agent = await readSiteAgent(database, site.id).catch((error) => {
    console.error(`[webmaster] ${site.id} could not read its workspace`, error);
    return null;
  });
  if (!agent) return "lost";
  let answer;
  try {
    answer = await readAgentTurn(agent, followUp.conversationId, followUp.jobId);
  } catch (error) {
    console.error(`[webmaster] ${site.id} could not read its turn back`, error);
    await setProgress(database, messageId, workingLine(attempt + 1)).catch(() => {});
    return "waiting";
  }
  if (answer.unsettled) {
    await setProgress(database, messageId, workingLine(attempt + 1)).catch(() => {});
    return "waiting";
  }
  if (answer.error || !answer.reply.trim()) {
    if (answer.error) console.error(`[webmaster] ${site.id} workspace turn stopped: ${answer.error.slice(0, 300)}`);
    await saveMessage(
      database,
      site.id,
      "assistant",
      "I stopped before I could finish that one. Nothing has gone live; if the preview does not show what you asked for, say it again.",
      [],
      author,
    );
    await setProgress(database, messageId, "").catch(() => {});
    return "stored";
  }
  const phases = jobPhases(answer.timings);
  if (phases.length) {
    console.log(
      `[webmaster] ${site.id} turn collected after ${Math.round((Date.now() - followUp.shippedAt) / 1000)} s: ` +
        phases.map((phase) => `${phase.label} ${phase.ms}ms`).join(", "),
    );
  }
  await saveMessage(database, site.id, "assistant", answer.reply, [], author, null, answer.timings);
  await recordWorkingCopy(database, site, asked, answer.reply, answer.working, author).catch((error) => {
    console.error(`[webmaster] ${site.id} could not record what its workspace changed`, error);
  });
  await setProgress(database, messageId, "").catch(() => {});
  return "stored";
}

export async function webmasterTurn(database: D1Database, site: SiteRow, userText: string, author: string, askedId?: string): Promise<void> {
  const started = Date.now();
  // The record the owner built up in the intake: the conversation's memory, read on every turn
  // rather than re-derived from the brief it was handed at the build. It belongs to the business,
  // not to one site, so it is read by customer — the same record the owner sees in Settings.
  let profile = await readProfile(database, site.customer_id).catch((error) => {
    console.error(`[webmaster] ${site.id} could not read the business record`, error);
    return null;
  });
  // What the dashboard shows, so "what changed this week?" is answered from the records rather
  // than from the conversation.
  /* What the owner's other channels say — the search board, the traffic window, what has been
     delivered — read beside the dashboard, not after it: two bounded reads in sequence would put
     their latency in front of the turn. */
  const [dashboard, briefing] = await Promise.all([
    readDashboardFacts(database, site.customer_id)
      .then(dashboardSnapshot)
      .catch((error) => {
        console.error(`[webmaster] ${site.id} could not read the dashboard`, error);
        return "";
      }),
    readBriefing(database, site.customer_id).catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the briefing`, error);
      return "";
    }),
  ]);
  await answerTurn(database, site, started, TURN_BUDGET_MS, async (deadline, asked) => {
    // A queued turn's message was stored by the request that took the owner's click; the turn
    // that runs on the queue must not store it a second time. Either way it is kept out of the
    // history, so the prompt carries it once, as the message being answered.
    const history = (await readMessages(database, site.id)).filter((message) => message.id !== askedId).slice(-HISTORY_MESSAGES);
    asked.id = askedId ?? (await saveMessage(database, site.id, "user", userText, [], author));
    const snapshot = snapshotBefore(database, site, `Before: ${userText.slice(0, 80)}`, author);
    const [{ turn, jwk, toolsFor, callTool }, design] = await Promise.all([startTurn(database, site, deadline, true), recipeOf(site)]);
    const siteNow = await withTimeout(readSiteNow(callTool, turn.connector), SITE_CALL_MS, "reading the site").catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the site before the turn`, error);
      return "";
    });
    /* The last release, so the turn knows a change it proposed has actually gone out instead of
       saying "proposed" forever, or claiming the site is unchanged after the owner released it. */
    const released = await readLastRelease(database, site.id);
    const statusNote = released
      ? [
          "--- The last change to this site's code ---",
          `${released.title}: ${releaseLine(released.release)}.`,
          released.release.state === "succeeded"
            ? "It is live now: never describe it as proposed or waiting."
            : released.release.state === "failed"
              ? "It did not go live and the site is unchanged; if the owner asks, say what the build said."
              : "It is still building: the change is not live yet.",
        ].join("\n")
      : "";
    const messages: ChatMessage[] = [
      {
        role: "system",
        // A connected site is edited by its own rules: its pages are code, so the block-editing
        // guidance would be instructions for a tool set it does not have.
        content:
          // A connected site is edited by its own rules: the template's page, block and code
          // guidance describes tools it does not have, and the model believed it.
          (turn.connector.provider === "emdash" ? SYSTEM : SYSTEM_CONNECTED) +
          CONTENT_JOB_ROUTING_RULE +
          recordMemory(profile) +
          (statusNote ? `\n\n${statusNote}` : "") +
          (dashboard ? `\n\n${dashboard}` : "") +
          briefing +
          (turn.connector.provider === "emdash" ? designSystem(design) + CHAT_EDITING + HOLD_NOTE : `\n\n${turn.connector.note}`) +
          (siteNow ? `\n\n${siteNow}` : ""),
      },
      ...history.map((m) => ({
        role: m.role,
        content: m.cards.some((card) => card.kind !== "proposal")
          ? `${m.body}\n\n[Changed: ${m.cards.filter((card) => card.kind !== "proposal").map((c) => `${c.title} (${c.collection} ${c.id})`).join(", ")}]`
          : m.body,
      })),
      { role: "user", content: userText },
    ];
    // A connected site offers only the tools its connector has; ours keeps the curated set.
    const allowed =
      turn.connector.provider === "emdash"
        ? WEBMASTER_TOOLS
        : new Set([...turn.connector.tools.map((tool) => tool.name), "look"]);
    const reply = await runLoop(turn, {
      label: "chat",
      messages,
      tools: toolsFor(allowed, [RECORD_TOOL, LEDGER_TOOL, CONTENT_JOB_TOOL, LOOK_TOOL]),
      allowed,
      maxRounds: CHAT_MAX_ROUNDS,
      editBlocks: turn.connector.provider === "emdash",
      progress: (text) => {
        if (!asked.id) return;
        void setProgress(database, asked.id, text).catch(() => {});
      },
      // A correction to the business itself is written where every other tool reads it, not just
      // into this conversation: the next turn, the SEO lane and Editorial then work from the
      // owner's latest words.
      local: {
        // The deeper half of "what happened": the ledger behind the snapshot, read on request.
        ledger_read: (args: Record<string, unknown>) => readLedger(database, site.customer_id, args),
        // A content item goes to the job path; it is recorded, not written into this site here.
        content_job_create: async (args: Record<string, unknown>) => {
          const created = await queueContentJobFromAgent(database, site.customer_id, author, args, await contentJobQueue());
          if ("error" in created) return `Refused: ${created.error}`;
          const due = created.job.nextDueAt
            ? ` Next scheduled run: ${created.job.nextDueAt.replace("T", " ").replace("Z", "")} UTC (${created.job.schedule.timezone}).`
            : "";
          const status = created.dispatch === "queued"
            ? " Queued for Editorial; return this link now, without waiting for the writer. Nothing has been delivered or published."
            : created.dispatch === "failed"
              ? " The queue was unavailable: the execution is held and has not started. Open the job to retry; do not say it is writing."
              : " It will wait for its schedule; nothing has been written, delivered or published.";
          return `Created the job at /c/${site.customer_id}/jobs/${created.job.id}.${due}${status}`;
        },
        record_update: async (args: Record<string, unknown>) => {
          const read = recordPatch(args);
          if ("error" in read) return `Refused: ${read.error}`;
          // The first answer is the owner telling us about their business: that is when the
          // record is made, so the conversation and the record start together.
          const record = profile ?? (await createProfile(database, site.customer_id));
          const saved = await saveProfile(database, record.id, read.patch);
          if (!saved) return "Refused: the record could not be saved just now. Say the correction in the answer instead.";
          profile = saved;
          // The push to the other tools happens after the answer: a slow SEO call must never take
          // the owner's turn.
          await afterResponse(syncProfile(database, site.customer_id, saved));
          return `Saved to the record: ${read.changes.join(", ")}. Answer from these, and keep them for every later turn.`;
        },
      },
    });
    return {
      turn,
      jwk,
      reply:
        reply ||
        "I couldn't finish that in one go, so nothing on your site has changed. Tell me which part matters most and I'll do that first — a smaller ask gets there.",
      author,
      snapshot,
    };
  });
}

// --- The first build ----------------------------------------------------------------------
//
// One answer that rewrites every page is long and written token by token: about 14,000
// tokens took 99 s. So the first build splits the work: code reads the whole site first (no
// model round spent reading); one short call gives every page a brief; then one writer per
// page and one call for the look, menus and tagline all run at the same time.

const FIRST_BUILD_CONTEXT = `

This is the first build of a brand-new site. It still shows the template's sample company (an energy-software company called "Halden"). The owner has just described their business. Everything about the site is in the owner's message below (pages with their sections, theme, code, menus, settings), so you don't need to read anything. One of you plans the pages; then one writer per page rewrites it while another sets the look and the menus, and another fills the content collections (products and services, questions), all at the same time.`;

const LOOK = `${FIRST_BUILD_CONTEXT}

Your part is the look and the menus. Do it in one step, calling the tools together:
- content_update on the theme ("theme", id "site"): colours, font pairing, corners and motion that fit the business and the feel they asked for (lively for bold or playful, calm otherwise). Keep text readable. You may also set site-wide CSS in the code entry ("code", id "site") if the feel calls for it.
- menu_update for each footer menu: its label is the heading that column shows above its links, and the template's labels ("Product", "Company", "Support", or a design's own) are starter text. Write each in the owner's language, short, saying what the column collects ("Shop", "Our bakery", "Practical", "Help"). Never invent a fact.
- menu_set_items for every menu, pointing only to pages that exist, with short labels in the owner's language that say what each page is for. When the description names products or services, also point one item to /products (the list of what they offer, filled by another helper now). A contact link (tel:, mailto:, sms:, https://wa.me/) is only for a phone number, email address or number the owner gave you: add one only with a fact they gave, and with none add no contact item at all (never an item with an empty URL). A column left without it simply has one link fewer.
- settings_update: the site title (the business name) and a tagline.
Then answer with one short sentence.`;

const PLANNER = `${FIRST_BUILD_CONTEXT}

Your part is planning the pages. Be quick and brief: the writers are waiting for you. Call assign_pages once: the voice for the whole site in one or two sentences (language, tone, how to address visitors) and a brief for every page in one or two sentences: the page's title, what it is for, and which sections to remove. The writers see the page and the owner's message themselves, so don't repeat them. Use only facts from the owner's message. Sections that need facts you were not given (prices, testimonials, client logos, statistics, team members, awards) are removed, never invented. A page that only makes sense with prices ("Pricing") becomes a page about what they offer, without prices. Ask the writers to replace every template photo (they show buildings and offices) with a fitting one. What the business sells or offers, and the questions the owner answered, are being put in the "products" and "faqs" collections by another helper: brief the writers to show them with "From your content" sections (marketing_collection, source products or faqs) instead of writing them inline, and to drop the template's testimonials, logos and pricing sections.

Then answer with one short sentence.`;

const SUMMARY = `

The first build of the owner's site has just finished: the look, the menus and every page were done by separate helpers, whose reports are below. Write the message the owner reads now, in their language, short (at most about 150 words): what their site now has (one line per page, as it really is: use the reports, not the plan), a short list of the facts you need from them to finish (for example address, opening hours, prices, their own photos), that their products, services and questions are in Content where they can edit them or add more (and add real customer testimonials or blog posts there), and that they can ask you for any change to the design. If a report says something failed or photos were unavailable, say so plainly and what they can ask you to do. The owner already sees the new site next to this chat; end by inviting them to ask for any change.`;

const WRITER = `

This is the first build of a brand-new site, which still shows the template's sample company ("Halden", energy software). The site has been planned; you rewrite one page, and only that page, from its brief. Other writers are rewriting the other pages at the same time, in the same voice.

How to work, in as few steps as possible:
1. If you need photos, run all your photo searches together in your first step (parallel tool calls); one search per image field of the sections you keep.
2. Call content_update by your second step, once for your page, with its complete new "content" list and its title. For each image field put {"photo_id": "…", "alt": "…"} with the photo you chose by looking at the results and alt text in the site's language; it is turned into the photo's value for you. Keep each section's "_type", "_version" and "_key"; set every text field in the site's language; follow the section types' fields below (a choice field accepts only its listed options).
3. Then answer with one short sentence saying what you did, or what you couldn't do.
What the business offers and its questions are in the "products" and "faqs" collections (another helper is filling them now): show them with a marketing_collection section (source "products" or "faqs", your own headline) rather than writing them inline.
If photos are unavailable, keep the images that are there and write the page anyway: the text matters most.
If an update fails, read the error, fix it and send it again.`;

/**
 * The home page's writer prompt when its sections are split across parallel writers. It is the
 * WRITER prompt with one page's work divided: each writer owns a contiguous group of the page's
 * sections and returns only those, so the merge can join them back without loss.
 */
const GROUP_WRITER = `

This is the first build of a brand-new site, which still shows the template's sample company ("Halden", energy software). The site has been planned; you rewrite part of one page, and only that part, from its brief. Several writers share the page: each owns a group of its sections, and code joins their groups back into the one page when they have all finished. Other writers are rewriting the other groups and the other pages at the same time, in the same voice.

How to work, in as few steps as possible:
1. If you need photos, run all your photo searches together in your first step (parallel tool calls); one search per image field of the sections in your group.
2. Call write_sections by your second step, once, with your group's sections: every section of your group, in the page's order, each with its "_type", "_version" and "_key" and every text field written for this business in the site's language. For each image field put {"photo_id": "…", "alt": "…"} with the photo you chose by looking at the results, or the value this page's rules tell you to use; it is turned into the photo's value for you. Follow the section types' fields below (a choice field accepts only its listed options).
3. Then answer with one short sentence saying what you did, or what you couldn't do.
Never drop a section of your group and never reorder the ones you keep: every section of your group must be in your reply. If the brief tells you to remove a section, still return it, as {"_key": "…", "remove": true}: code removes it. Write only your own group's sections and never another writer's.
What the business offers and its questions are in the "products" and "faqs" collections (another helper is filling them now): show them with a marketing_collection section (source "products" or "faqs", your own headline) rather than writing them inline.
If photos are unavailable, keep the images that are there and write the page anyway: the text matters most.
If write_sections is refused, read the reason, fix it and call it again.`;

/** The one tool a group writer answers through: its own group's blocks, checked by code. */
const WRITE_SECTIONS_TOOL = {
  type: "function",
  function: {
    name: "write_sections",
    description:
      "Return the rewritten sections of your group, in the page's order. Every section of your group must be present, each with its _key, _type and _version; never include a section from another group. To remove a section the brief says to remove, put {\"_key\": \"…\", \"remove\": true} in its place.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The page's title, only if it should change" },
        blocks: { type: "array", items: { type: "object" }, description: "Your group's sections, in the page's order" },
      },
      required: ["blocks"],
    },
  },
};

const ASSIGN_PAGES_TOOL = {
  type: "function",
  function: {
    name: "assign_pages",
    description: "Give the writers the site's voice and one brief per page. Every page of the site needs a brief.",
    parameters: {
      type: "object",
      properties: {
        voice: { type: "string", description: "Language, tone, how visitors are addressed, words to use" },
        pages: {
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string", description: "The page's id" }, brief: { type: "string" } },
            required: ["id", "brief"],
          },
        },
      },
      required: ["voice", "pages"],
    },
  },
};

const CATALOGUE = `
This is the first build of a brand-new site. Your part is its content collections; others are writing the pages and the look at the same time.
In as few steps as possible:
1. In one step, search one photo for each product or service you will create (parallel searches).
2. In the next step, call content_create for all of them at once:
- "products": every product or service the owner's description names. title; summary (one or two sentences, from their words, in their language); price only if they gave one, written as they did; image {"photo_id": "…", "alt": "…"} chosen by looking at the results.
- "faqs": only questions whose answer is in the description (for example where they work, what is included, how to book). title = the question as a customer would ask it; answer from their words. None if the description answers none.
Never create testimonials or posts, and never invent a fact. Then answer with one short sentence saying what you created.`;

const CATALOGUE_TOOLS = new Set(["content_create"]);
const LOOK_TOOLS = new Set(["content_update", "menu_update", "menu_set_items", "settings_update"]);
const WRITER_TOOLS = new Set(["content_update", "schema_get_block_type"]);

/** The fields of each section type's current version, without the version history. */
function sectionTypes(listText: string): string {
  try {
    const list = JSON.parse(listText) as { items?: { slug: string; label?: string; currentVersion?: number; versions?: { version: number; fields: unknown }[] }[] };
    return JSON.stringify(
      (list.items ?? []).map((type) => ({
        type: type.slug,
        version: type.currentVersion,
        label: type.label,
        fields: type.versions?.find((version) => version.version === type.currentVersion)?.fields ?? null,
      })),
    );
  } catch {
    return listText;
  }
}

/**
 * `modelBrief` is what the writers read; `brief` is what the conversation shows. They differ by
 * the things the owner does not need to read back — the exact media values of the photos they
 * sent, for instance — and nothing else.
 */
export async function firstBuildTurn(database: D1Database, site: SiteRow, brief: string, author: string, modelBrief: string = brief, carried: CarriedMessage[] = []): Promise<void> {
  const started = Date.now();
  const deadline = started + FIRST_BUILD_BUDGET_MS;
  let asked: string | null = null;
  let built = false;
  try {
    asked = await openConversation(database, site.id, carried, brief, author);
    // A build that cannot even read its site is still a turn: it answers, below.
    await withTimeout(buildFirstVersion(database, site, modelBrief, author, started, deadline, asked), deadline - Date.now(), "the first build");
    built = true;
  } catch (error) {
    console.error(`[webmaster] ${site.id} first build stopped`, error);
  }
  // finishTurn stores the build's own message; this is the word for a build that stopped before
  // it could. It is aimed at the brief, so it can never answer a later chat message (or an older
  // pending one, if the brief itself could not even be stored).
  if (asked) {
    await answerWithIdIfUnanswered(database, site.id, FIRST_BUILD_STOPPED, asked).catch((error) =>
      console.error(`[webmaster] ${site.id} could not store an answer`, error),
    );
  }
  // A site whose first build finished is indexable (platform rule). A build that stopped stays
  // in staging (noindex) until a later turn finishes the pages.
  if (built) await setIndexable(site.id).catch((error) => console.error(`[webmaster] ${site.id} could not clear staging`, error));
  // The build's writers (the home page's parallel groups among them) queued a download
  // notification per photo they chose; send them after the response, whatever path the build took.
  await afterResponse(flushPhotoDownloads(database));
}

async function buildFirstVersion(database: D1Database, site: SiteRow, brief: string, author: string, started: number, deadline: number, asked: string): Promise<void> {
  const snapshot = snapshotBefore(database, site, "The template, before the first build", author);
  const [{ turn, jwk, callTool, toolsFor }, design] = await Promise.all([startTurn(database, site, deadline), recipeOf(site)]);
  // On a design site the pages are the design's finished starter, not the template's sample company.
  const adapt = (text: string) =>
    design
      ? text
          .replace(/It still shows the template's sample company[^.]*\./, `It shows the "${design.name}" design's finished starter pages, filled with a sample business.`)
          .replace(/, which still shows the template's sample company \("Halden", energy software\)/, ` with the "${design.name}" design, which shows a sample business`)
          .replace(/replace every template photo \(they show buildings and offices\)/, "replace every sample photo")
          // The design's own sections already show the collections; nothing to add.
          .replace(/What the business offers and its questions are in the[^\n]*\n/, "")
      : text;
  const DESIGN_LOOK = design
    ? `\n\nThis site has a finished design. On the theme, set only the colour fields of the palette from the recipe that fits this business, or the one the creative direction names (all empty for the default palette); leave fonts, corners and motion as they are. Keep the menus' structure and links; only rewrite their labels in the owner's language to match the pages. The one exception is a contact link (tel:, mailto:, sms:, https://wa.me/): keep it only for a phone number, email address or number the owner gave you, and otherwise remove that item (never an item with an empty URL).`
    : "";
  // With a direction's own photo set, every image field is filled from it: the model writes
  // {"photo": keywords} and never searches, so a page cannot be left with the sample pictures.
  const PHOTO_RULE = design?.photos
    ? `\n\nPHOTOS: every image field of this page (a photo, image, or a product's photo) must be {"photo": "<three or four English words describing the picture>", "alt": "<what it shows, in the site's language>"}. They are filled in for you from this design's photo set after you answer; do not use any photo tool. A page that keeps a sample photo is a failed page.`
    : "";
  const DESIGN_WRITER = design
    ? `${PHOTO_RULE}\n\nThis page belongs to a finished design. Keep every section, in the same order, with its "_type", "_version" and "_key". Fill each text field following the recipe's instructions for that slot (respect its lengths), set links as it says, and replace every photo — where this business has a creative direction, its photo rules and its voice win over the recipe's examples. Sections that show a collection (products, questions, posts) fill themselves: write only their headings. Leave a contact field empty when the owner gave no such fact: it then disappears.`
    : "";

  // Read the whole site at once: facts, so no model round is spent on them.
  const json = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await callTool(name, args)) as any;
  const [list, theme, code, menuList, settings, blockTypes, sampleProducts, sampleFaqs] = await Promise.all([
    json("content_list", { collection: "pages", limit: 100 }),
    callTool("content_get", { collection: "theme", id: "site" }),
    callTool("content_get", { collection: "code", id: "site" }),
    json("menu_list"),
    callTool("settings_get", {}),
    callTool("schema_list_block_types", {}),
    design ? json("content_list", { collection: "products", limit: 100 }).catch(() => ({ items: [] })) : { items: [] },
    design ? json("content_list", { collection: "faqs", limit: 100 }).catch(() => ({ items: [] })) : { items: [] },
  ]);
  const pageIds = ((list.items ?? []) as { id: string }[]).map((item) => item.id);
  const [pages, menus] = await Promise.all([
    Promise.all(pageIds.map((id) => json("content_get", { collection: "pages", id }))),
    Promise.all(((menuList ?? []) as { name: string }[]).map((menu) => json("menu_get", { name: menu.name }))),
  ]);
  const pageById = new Map(pages.map((page) => [page.item.id as string, page]));
  console.log(`[webmaster] ${site.id} first build: read ${pages.length} pages and ${menus.length} menus in ${Date.now() - started} ms`);

  const siteNow = `${brief}\n\n--- The site as it is now ---\nPages:\n${pages
    .map((page) => JSON.stringify({ id: page.item.id, slug: page.item.slug, title: page.item.data?.title, sections: page.item.data?.content }))
    .join("\n")}\n\nTheme: ${theme}\n\nCode: ${code}\n\nMenus: ${JSON.stringify(menus)}\n\nSettings: ${settings}`;
  const noPhotos = (tools: unknown[]) => tools.filter((tool) => !PHOTO_TOOL_NAMES.has((tool as { function: { name: string } }).function.name));

  // The writers and the look (theme, menus, tagline) start as soon as the plan has a brief
  // for every page.
  type Plan = { voice: string; pages: { id: string; brief: string }[] };
  let resolvePlan: (plan: Plan | null) => void = () => undefined;
  const planned = new Promise<Plan | null>((resolve) => (resolvePlan = resolve));

  // The look waits for the plan so menu labels match the new page titles; the writers take
  // longer, so this costs no time.
  const look = planned.then((plan) => !plan ? "" : runLoop(turn, {
    label: "look",
    messages: [
      { role: "system", content: SYSTEM + designSystem(design) + adapt(LOOK) + DESIGN_LOOK + LIVE_TURN_NOTE },
      { role: "user", content: `${siteNow}\n\n--- The page plan (the writers are rewriting the pages now; label the menus to match) ---\n${plan.pages.map((page) => `- /${pageById.get(page.id)?.item.slug === "home" ? "" : pageById.get(page.id)?.item.slug}: ${page.brief}`).join("\n")}` },
    ],
    tools: noPhotos(toolsFor(LOOK_TOOLS)),
    allowed: LOOK_TOOLS,
    maxRounds: 3,
    guard: (name, args) =>
      name === "content_update" && !["theme", "code"].includes(String(args.collection)) ? "Your part is the theme and the code entry; the writers rewrite the pages." : null,
  })).then(async (reply) => {
    // The owner watches the site fill in: the look goes live as soon as it is set.
    await snapshot;
    for (const entry of turn.touched.values()) if (entry.collection === "theme" || entry.collection === "code") await goLive(database, site, jwk, turn, entry, author);
    return reply;
  }).catch((error) => {
    console.error(`[webmaster] ${site.id} look`, error);
    return "";
  });

  // A design's recipe already plans every page: no planning call.
  if (design) {
    resolvePlan({
      voice: "As the design's recipe says, in the owner's language.",
      pages: pageIds.map((id) => ({ id, brief: `Fill the ${pageById.get(id)?.item.slug ?? id} page slot by slot, as the recipe says.` })),
    });
  }
  const planning = design ? Promise.resolve("") : runLoop(turn, {
    label: "plan",
    messages: [
      { role: "system", content: SYSTEM + PLANNER + LIVE_TURN_NOTE },
      { role: "user", content: siteNow },
    ],
    tools: [ASSIGN_PAGES_TOOL],
    allowed: new Set(),
    maxRounds: 3,
    local: {
      assign_pages: (args) => {
        const proposed = args as { voice?: string; pages?: { id: string; brief: string }[] };
        // A page may be named by its id or its slug; both identify it.
        const idOf = (ref: string) => (pageById.has(ref) ? ref : pages.find((page) => page.item.slug === ref)?.item.id ?? ref);
        proposed.pages = (proposed.pages ?? []).map((page) => ({ ...page, id: idOf(String(page.id ?? "")) }));
        const briefed = new Set(proposed.pages.filter((page) => page.brief?.trim()).map((page) => page.id));
        const missing = pageIds.filter((id) => !briefed.has(id));
        if (!proposed.voice?.trim() || missing.length) {
          return `Error: every page needs a brief and the site needs a voice. Missing briefs for: ${missing.map((id) => pageById.get(id)?.item.slug ?? id).join(", ") || "none"}${proposed.voice?.trim() ? "" : "; voice is empty"}.`;
        }
        console.log(`[webmaster] ${site.id} first build: planned in ${Date.now() - started} ms`);
        resolvePlan({ voice: proposed.voice, pages: (proposed.pages ?? []).filter((page) => pageById.has(page.id)) });
        return "Briefs sent to the writers; they are writing the pages now.";
      },
    },
  })
    .catch((error) => {
      console.error(`[webmaster] ${site.id} plan`, error);
      return "";
    })
    .finally(() => resolvePlan(null));

  // The content collections: products and questions from the owner's own words, live as soon as they exist.
  const catalogue = runLoop(turn, {
    label: "catalogue",
    messages: [
      // The creative direction is about how the design carries a business (voice, photos, what a
      // page leads with); the catalogue writes products and questions, so it reads the recipe's
      // rules for them and not the direction.
      { role: "system", content: SYSTEM + designSystem(design ? { ...design, direction: null } : null) + CATALOGUE + LIVE_TURN_NOTE },
      { role: "user", content: `The owner's description:\n${brief}` },
    ],
    tools: toolsFor(CATALOGUE_TOOLS).filter((tool) => (tool as { function: { name: string } }).function.name !== "photo_use"),
    allowed: CATALOGUE_TOOLS,
    maxRounds: 4,
    guard: (name, args) => (name === "content_create" && !["products", "faqs"].includes(String(args.collection)) ? "Your part is the products and faqs collections only." : null),
  })
    .then(async (reply) => {
      await snapshot;
      const created = [...turn.touched.values()].filter((e) => e.collection === "products" || e.collection === "faqs");
      await Promise.all(created.map((entry) => goLive(database, site, jwk, turn, entry, author)));
      // A design's sample questions state facts about a sample business: always removed. Its
      // sample products stay as the shop's skeleton until the owner's own replace them.
      const trash = [
        ...((sampleFaqs.items ?? []) as { id: string }[]).map((item) => ({ collection: "faqs", id: item.id })),
        ...(created.some((e) => e.collection === "products") ? ((sampleProducts.items ?? []) as { id: string }[]).map((item) => ({ collection: "products", id: item.id })) : []),
      ];
      await Promise.all(
        trash.map((entry) =>
          siteApi(site.id, jwk, `/_emdash/api/content/${entry.collection}/${encodeURIComponent(entry.id)}`, { method: "DELETE" }).catch((error) =>
            console.warn(`[webmaster] ${site.id} remove sample ${entry.collection}/${entry.id}`, error instanceof Error ? error.message : error),
          ),
        ),
      );
      const keptSamples = !created.some((e) => e.collection === "products") && (sampleProducts.items ?? []).length > 0;
      return `${reply}${keptSamples ? " (The owner named no products, so the design's sample products are still in the shop; they should replace them in Content.)" : ""}`;
    })
    .catch((error) => {
      console.error(`[webmaster] ${site.id} catalogue`, error);
      return "";
    });

  // Each writer gets the fields of its own page's section types, not the whole template's:
  // the rest is input it would never use, and prompt processing is most of a round's time.
  const allTypes = JSON.parse(sectionTypes(blockTypes)) as { type: string }[];
  const typesFor = (content: unknown) => {
    const used = new Set((Array.isArray(content) ? content : []).map((section) => String((section as { _type?: string })._type ?? "")));
    const mine = allTypes.filter((type) => used.has(type.type));
    return JSON.stringify(mine.length ? mine : allTypes);
  };
  /**
   * Write one page. The home page is the longest page of the build, so its sections are split
   * into a few contiguous groups written in parallel and joined here (merge by `_key`, remove
   * what a writer marked); every other page keeps its single writer. Each page goes live as soon
   * as it is done.
   */
  const writePage = async (page: { id: string; brief: string }, assigned: Plan) => {
    const current = pageById.get(page.id)!;
    const slug = String(current.item.slug ?? page.id);
    const sitePlan = assigned.pages.map((other) => `- ${pageById.get(other.id)?.item.slug}: ${other.brief}`).join("\n");
    const writerTools = toolsFor(WRITER_TOOLS).filter((tool) => (tool as { function: { name: string } }).function.name !== "photo_use");
    let report = "";
    let savedTitle = String(current.item.data?.title ?? slug);

    const pageBlocks = Array.isArray(current.item.data?.[BLOCKS_FIELD]) ? (current.item.data[BLOCKS_FIELD] as PageBlocks) : null;
    // Only the home page is split, and only when it has sections to spread: a short page is one
    // writer already. Two to three groups, contiguous and in the page's order.
    const groups = slug === "home" && pageBlocks && pageBlocks.length >= 3 ? partitionSections(pageBlocks, pageBlocks.length >= 5 ? 3 : 2) : null;

    // The single writer, used for every page that is not split and as the fallback for a split
    // page whose joined write the site refused: it replaces the page whole, so it can never lose a
    // section to a schema error.
    const writeWholePage = async (): Promise<string> => {
      try {
        return await runLoop(turn, {
          label: `write ${slug}`,
          messages: [
            { role: "system", content: SYSTEM + designSystem(design) + adapt(WRITER) + DESIGN_WRITER + LIVE_TURN_NOTE },
            {
              role: "user",
              content: `The owner's description:\n${brief}\n\nVoice for the whole site: ${assigned.voice}\n\nYour page: ${slug} (id ${page.id}; the _rev is filled in for you, send any value).\nIts brief: ${page.brief}${design ? "" : `\n\nAll pages and their briefs:\n${sitePlan}`}\n\nIts current content:\n${JSON.stringify(current.item.data)}\n\nSection types and their fields:\n${typesFor(current.item.data?.content)}`,
            },
          ],
          tools: writerTools,
          allowed: WRITER_TOOLS,
          maxRounds: 4,
          freshRev: true,
          guard: (name, args) =>
            name === "content_update" && (args.collection !== "pages" || (args.id !== page.id && args.id !== slug))
              ? `You only rewrite the page ${slug} (id ${page.id}).`
              : null,
        });
      } catch (error) {
        console.error(`[webmaster] ${site.id} write ${slug}`, error);
        return "";
      }
    };

    if (!groups) {
      report = await writeWholePage();
    } else {
      const pageKeys = new Set(pageBlocks!.map((block) => String(block._key)));
      const system = SYSTEM + designSystem(design) + adapt(GROUP_WRITER) + DESIGN_WRITER + LIVE_TURN_NOTE;
      const groupTools = writerTools.filter((tool) => (tool as { function: { name: string } }).function.name !== "content_update").concat(WRITE_SECTIONS_TOOL);
      const outcomes = await Promise.all(
        groups.map((group, index) =>
          runSectionWriter(turn, {
            label: `write ${slug} ${index + 1}/${groups.length}`,
            system,
            group,
            pageKeys,
            tools: groupTools,
            user: `The owner's description:\n${brief}\n\nVoice for the whole site: ${assigned.voice}\n\nYour page: ${slug} (id ${page.id}).\nIts brief: ${page.brief}${design ? "" : `\n\nAll pages and their briefs:\n${sitePlan}`}\n\nYour group is ${index + 1} of ${groups.length}: you write these sections, in this order: ${group.map((block) => String(block._key)).join(", ")}. Every one of them must be in your reply.\n\nThe whole page, for context (write only your group's sections):\n${JSON.stringify(current.item.data)}\n\nSection types and their fields:\n${typesFor(group)}`,
          }),
        ),
      );
      // Join the groups back into the one page: merge every written block by `_key`, then drop the
      // sections a writer marked for removal. A group whose writer never finished is left as it
      // is, never dropped.
      const kept: PageBlocks = [];
      const removeKeys = new Set<string>();
      const failed: string[] = [];
      let titleSet = false;
      for (const [index, outcome] of outcomes.entries()) {
        const label = `group ${index + 1} (${groups[index]!.map((block) => String(block._key)).join(", ")})`;
        if (!outcome) {
          failed.push(label);
          continue;
        }
        let groupBlocks = outcome.blocks;
        try {
          if (turn.photoSet) {
            groupBlocks = fillEmptyImages(groupBlocks, turn.photoSet, turn.usedPhotos, "") as PageBlocks;
            groupBlocks = (await resolvePhotoKeywords(groupBlocks, turn.photoSet, turn.usedPhotos, turn.database, turn.site.id)) as PageBlocks;
          }
          // Best effort: a photo the library refuses is left out of its block, and mergeBlocks
          // keeps the page's own image, so one unavailable photo never costs this writer's text.
          // Bounded as a whole: each call has its own timeout, and a library that answers every
          // call slowly must still not hold the page — the text is what the owner is waiting for.
          groupBlocks = (await withTimeout(resolvePhotosBestEffort(groupBlocks, turn.runPhoto), 45_000, "resolving this page's photos")) as PageBlocks;
        } catch (error) {
          console.error(`[webmaster] ${site.id} write ${slug} ${label} photos`, error);
          groupBlocks = outcome.blocks;
        }
        kept.push(...groupBlocks);
        outcome.removed.forEach((key) => removeKeys.add(key));
        if (outcome.title && !titleSet) {
          savedTitle = outcome.title;
          titleSet = true;
        }
        if (outcome.report.trim()) report = `${report} ${outcome.report.trim()}`.trim();
      }
      const merged = mergeBlocks(current.item.data?.[BLOCKS_FIELD], kept);
      if (merged && (kept.length || removeKeys.size)) {
        const content = merged.merged.filter((block) => !(typeof block._key === "string" && removeKeys.has(block._key)));
        try {
          const read = (await mcp(site.url, turn.token, "tools/call", { name: "content_get", arguments: { collection: "pages", id: page.id } })) as { content?: { text?: string }[] };
          const parsed = JSON.parse((read.content ?? []).map((part) => part.text ?? "").join("")) as { _rev?: string };
          const result = (await mcp(site.url, turn.token, "tools/call", {
            name: "content_update",
            arguments: { collection: "pages", id: page.id, data: { title: savedTitle, [BLOCKS_FIELD]: content }, ...(parsed._rev ? { _rev: parsed._rev } : {}) },
          })) as { isError?: boolean; content?: { text?: string }[] };
          if (result.isError) throw new Error((result.content ?? []).map((part) => part.text ?? "").join(" ").slice(0, 300));
          turn.touched.set(`pages:${page.id}`, { collection: "pages", id: page.id });
        } catch (error) {
          // The site refused the joined page (a block did not match its schema): write the whole
          // page with the single writer instead, so the home page is never left half-written.
          console.error(`[webmaster] ${site.id} write ${slug} (join)`, error);
          failed.length = 0; // the whole page was written instead, so no group was left as it was
          report = await writeWholePage();
        }
      }
      if (failed.length) report = `${report} These sections were left as they were (their writer did not finish): ${failed.join(", ")}.`.trim();
    }

    // Each page goes live as soon as its writer is done.
    if (turn.touched.has(`pages:${page.id}`)) {
      await snapshot;
      await goLive(database, site, jwk, turn, { collection: "pages", id: page.id }, author);
    }
    return { title: savedTitle, done: turn.touched.has(`pages:${page.id}`), report };
  };

  const writing = planned.then((assigned) => (assigned ? Promise.all(assigned.pages.map((page) => writePage(page, assigned))) : null));

  const [lookReply, , written, catalogueReply] = await Promise.all([look, planning, writing, catalogue]);
  const plan = await planned;
  if (!written || !plan) {
    await finishTurn(database, site, jwk, turn, "I couldn't plan your pages this time. Tell me about your business here and I'll build it.", author, snapshot, asked);
    return;
  }
  console.log(`[webmaster] ${site.id} first build: written in ${Date.now() - started} ms`);

  // The owner's message, written from what happened rather than from the plan.
  const reports = [
    `Look and menus: ${lookReply.trim() || "no report"}`,
    `Products, services and questions (the owner edits them in Content): ${catalogueReply.trim() || "none created"}`,
    ...written.map((page) => `Page "${page.title}": ${page.done ? "rewritten" : "NOT rewritten, still the template's sample text"}. Writer's report: ${page.report.trim() || "none"}`),
    turn.runPhoto.unavailable ? "Photos: the photo library refused (hourly limit), so sections whose photo was not replaced still show the template's pictures of buildings and offices." : "",
  ].filter(Boolean);
  let reply = "";
  try {
    const answer = await modelCall<{ content: string | null }>(
      turn,
      {
        messages: [
          { role: "system", content: SYSTEM + SUMMARY + LIVE_TURN_NOTE },
          { role: "user", content: `The owner's description:\n${brief}\n\nThe plan:\nVoice: ${plan.voice}\n${plan.pages.map((page) => `- ${pageById.get(page.id)?.item.slug}: ${page.brief}`).join("\n")}\n\nReports:\n${reports.join("\n")}` },
        ],
        max_tokens: 4000,
      },
      "the first build's summary",
    );
    await recordUsage(database, site, answer);
    reply = answer.message.content ?? "";
  } catch (error) {
    console.error(`[webmaster] ${site.id} summary`, error);
  }
  if (!reply.trim()) reply = reports.join("\n");
  await finishTurn(database, site, jwk, turn, reply, author, snapshot, asked);
}
