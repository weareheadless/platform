/**
 * The webmaster's conversation in D1: storing messages, answering a turn once, and reading the
 * conversation back. Split out of webmaster.ts; behaviour is unchanged.
 */
import { type CarriedMessage } from "./agent";
import type { D1Database } from "./d1";
import { all, first } from "./db";
import { turnTiming, type JobTimings, type TurnTiming } from "./workspace-timings";
import { type Card, FIRST_BUILD_BUDGET_MS, type StoredMessage, TURN_BUDGET_MS } from "./webmaster-prompts";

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

export async function saveMessage(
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
export async function answerWithIdIfUnanswered(database: D1Database, siteId: string, body: string, forMessageId: string | null = null): Promise<string | null> {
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

/**
 * How many entries this turn actually published: the honest word when a turn stopped early. Only
 * publishes count: an undo or a discard is not "the change that was asked for".
 */
export async function changedSince(database: D1Database, siteId: string, since: number): Promise<number> {
  const row = await first<{ count: number }>(
    database
      .prepare("SELECT COUNT(*) AS count FROM site_publishes WHERE site_id = ?1 AND action = 'publish' AND created_at >= ?2")
      .bind(siteId, new Date(since).toISOString()),
  );
  return row?.count ?? 0;
}
