/**
 * One chat turn: running it, collecting it from the workspace, and recording the working copy it
 * leaves. Split out of webmaster.ts; behaviour is unchanged.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { type SigningJwk } from "@platform/sites";
import { recordMemory, recordPatch, RECORD_TOOL } from "./agent";
import { CONTENT_JOB_ROUTING_RULE, CONTENT_JOB_TOOL, queueContentJobFromAgent } from "./content-job-routing";
import { contentJobQueue } from "./content-jobs";
import { syncProfile } from "./context-sync";
import type { D1Database } from "./d1";
import { first } from "./db";
import { readProfile, createProfile, saveProfile, type BusinessProfile } from "./profile";
import { runRecordStep } from "./record-step";
import { dashboardSnapshot, readDashboardFacts } from "./dashboard-context";
import { readBriefing } from "./turn-briefing";
import { LEDGER_TOOL, readLedger } from "./ledger";
import { siteMcpToken, type SiteRow } from "./sites";
import { buildMediaContext, readMediaAnalysis, type MediaContextDeps } from "./media-context";
import { runMediaLookup } from "./media-lookup";
import { mcp } from "./site-mcp";
import { createProposal, latestWorkspaceProposal, readProposal, setProposalRevision } from "./code-proposals";
import { askSiteAgent, readAgentTurn, readCurrentPreparedRevision, readRevisionSnapshot, readSiteAgent, saveSiteAgent, type SiteAgent, type WorkingCopy } from "./site-agent-api";
import { jobElapsedMs, jobPhases, jobToolCount } from "./workspace-timings";
import { releaseLine } from "./site-release";
import { readRevision, type PreviewRevision } from "./preview-revision";
import { currentReviewForChange, recordFailedReview, recordReview, type SiteReview } from "./site-reviews";
import { workingLine } from "./working-lines";
import { firstSentence } from "./site-history";
import { type Connector } from "./site-connector";
import { CHAT_MAX_ROUNDS, type ChatMessage, HISTORY_MESSAGES, SITE_CALL_MS, stoppedReply, SYSTEM, SYSTEM_CONNECTED, TURN_BUDGET_MS, TurnTimeout, WEBMASTER_TOOLS, withTimeout } from "./webmaster-prompts";
import { answerIfUnanswered, answerWithIdIfUnanswered, changedSince, readMessages, saveMessage } from "./webmaster-messages";
import { afterResponse, designSystem, finishTurn, LOOK_TOOL, readLastRelease, recipeOf, recordUsage, runLoop, setProgress, startTurn, type Turn } from "./webmaster-loop";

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
  run: (deadline: number, asked: { id: string | null }) => Promise<{ turn: Turn; jwk: SigningJwk; reply: string; author: string }>,
): Promise<void> {
  const asked: { id: string | null } = { id: null };
  try {
    const deadline = started + budget;
    const { turn, jwk, reply, author } = await run(deadline, asked);
    await finishTurn(database, site, jwk, turn, reply, author, asked.id);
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
- When you make a page, put it where a visitor reaches it: a link from a page that leads there. The menus are the site's code and can't be changed here; if the page belongs in a menu, say that adding it needs a code change.

- Say in your answer where you linked it.`;

/** Said on an ordinary turn of a site we host: what it writes are drafts the owner publishes (rule 8). */
const HOLD_NOTE = `

What you change now does not go on the live site when you finish. It is saved as a draft in the site's content, and the owner publishes it in Content when she is happy with it. So in one or two sentences say what you changed and that the draft is ready for her to publish in Content. Never say it is done or live.`;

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
    const [listed, collections, posts, media] = await Promise.all([
      json("page_list").catch(() => ({ pages: [] })),
      json("schema_list_collections").catch(() => ({ collections: [] })),
      json("blog_list", { limit: 100 }).catch(() => ({ posts: [] })),
      json("media_list", { limit: 1 }).catch(() => ({ files: [] })),
    ]);
    return [
      "--- The site as it is now (read for you) ---",
      `Pages (${listed.pages?.length ?? 0}): ${JSON.stringify((listed.pages ?? []).slice(0, 40))}`,
      `CMS collections: ${JSON.stringify((collections.collections ?? []).map((collection: any) => collection.displayName || collection.id))}`,
      `Blog: ${posts.posts?.length ?? 0} posts; media library readable: ${media.files?.length ? "yes" : "no"}.`,
      ...(connector.capabilities.codeRead ? ["The site's source is readable here: code_tree lists its files, code_read opens one with line numbers. \"look\" shows you a page as a reader sees it — call it whenever you want to see something, including before you change it."] : []),
      "Read a page with page_read, and a collection's items with content_list. Your pages and header are built from code, so their text and layout cannot be changed here; content, posts and media can.",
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
    if (step.classification === "media_lookup") {
      // A standalone question about the library is answered from the library itself, before the
      // workspace: no checkout, no draft, no review, and no vision wait. A read that fails says
      // so in the chat instead of becoming a coding turn.
      const lookup = await runMediaLookup(siteMediaDeps(database, site), body, {
        recordUsage: (answer) => recordUsage(database, site, answer),
      });
      console.info(`[webmaster] ${site.id} media lookup: listed=${lookup.listed} read=${lookup.read} failed=${lookup.failed}`);
      await answerIfUnanswered(database, site.id, lookup.answer);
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
 * The live media library adapter: one `media_list` read, the stored analysis for the newest items,
 * and a lazy queue enqueue for anything not yet analysed. The workspace context and a standalone
 * media lookup use the same adapter, so both answer from the same read of the same library.
 */
function siteMediaDeps(database: D1Database, site: SiteRow): MediaContextDeps {
  return {
    list: async () => {
      const token = await siteMcpToken(database, site.id);
      if (!token) throw new Error("site MCP token unavailable");
      const result = await mcp(site.url, token, "tools/call", { name: "media_list", arguments: { limit: 20 } }) as {
        content?: { text?: string }[];
        isError?: boolean;
      };
      const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
      if (result.isError) throw new Error(text || "media_list failed");
      try { return JSON.parse(text); } catch { throw new Error("media_list returned unreadable data"); }
    },
    readAnalysis: (ids) => readMediaAnalysis(database, site.id, ids),
    enqueue: async (mediaId) => {
      const { env } = await getCloudflareContext({ async: true });
      const queue = (env as unknown as { SITE_JOBS?: { send(body: unknown): Promise<unknown> } }).SITE_JOBS;
      if (!queue) throw new Error("wh-site-jobs queue binding unavailable");
      await queue.send({ kind: "media-analysis", siteId: site.id, mediaId });
    },
  };
}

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
  const [profile, dashboard, briefing, released, media] = await Promise.all([
    readProfile(database, site.customer_id).catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the business record for its workspace`, error);
      return null;
    }),
    readDashboardFacts(database, site.customer_id, site.id)
      .then(dashboardSnapshot)
      .catch((error) => {
        console.error(`[webmaster] ${site.id} could not read the dashboard for its workspace`, error);
        return "";
      }),
    readBriefing(database, site.customer_id, site.id).catch((error) => {
      console.error(`[webmaster] ${site.id} could not read the briefing for its workspace`, error);
      return "";
    }),
    readLastRelease(database, site.id).catch(() => null),
    buildMediaContext(siteMediaDeps(database, site)).catch((error) => `--- Site media library ---\nmedia list unavailable: ${error instanceof Error ? error.message : String(error)}`),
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
  return [businessBlock(profile), dashboard, briefing, release, media].filter((part) => part.trim()).join("\n\n");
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


/**
 * Record one prepared revision's code review: its identity, base commit and exact tree.
 *
 * Called from the one place every recording of a working copy goes through. A repeat for the same
 * proposal and identity returns the existing row. A revision still being prepared is waited for by
 * the `review-record` job, which also moves the proposal's revision to prepared.
 */
type ProposalReviewOutcome =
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
      kind: "provenance" | "other";
      error: unknown;
      said: string;
      proposal: Awaited<ReturnType<typeof readProposal>>;
      baseCommit: string | null;
      tree: string | null;
    };

/** How long recording a review waits for a workspace revision that is still preparing. */
export const REVIEW_RECORD_MAX_ATTEMPTS = 15;
export const REVIEW_RECORD_DELAY_S = 60;

function revisionPreparingOutcome(
  proposal: Awaited<ReturnType<typeof readProposal>>,
  revision: PreviewRevision,
): Extract<ProposalReviewOutcome, { ok: false; kind: "preparing" }> {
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

async function scheduleReviewRecord(
  database: D1Database,
  siteId: string,
  proposalId: string,
  identity: string,
  attempt: number,
): Promise<void> {
  if (!proposalId || attempt > REVIEW_RECORD_MAX_ATTEMPTS) return;
  try {
    const { enqueueSiteJob } = await import("./site-jobs");
    await enqueueSiteJob(
      { kind: "review-record", siteId, proposalId, identity, attempt },
      { database, delaySeconds: REVIEW_RECORD_DELAY_S, inline: false },
    );
  } catch (error) {
    console.error(`[webmaster] ${siteId} could not schedule recording the review of revision ${identity}`, error);
  }
}

async function recordProposalReview(
  database: D1Database,
  site: SiteRow,
  identity: string,
  proposalId?: string | null,
  author?: string | null,
): Promise<ProposalReviewOutcome> {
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
         revision and record it with its base commit and tree. A terminal state is still a refusal. */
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
    const review = await recordReview(database, site, {
      message: proposal.message ?? "",
      proposalId: proposal.id,
      identity,
      baseCommit,
      tree,
      author: author ?? proposal.author ?? null,
    });
    return { ok: true, review };
  } catch (error) {
    const kind = isProvenanceError(error) ? "provenance" : "other";
    const raw = error instanceof Error ? error.message.trim() : String(error).trim();
    const said =
      raw ||
      (kind === "provenance" ? "The review's exact source could not be established." : "");
    return { ok: false, kind, error, said, proposal, baseCommit, tree };
  }
}

async function recordProposalReviewFailure(
  database: D1Database,
  site: SiteRow,
  identity: string,
  outcome: Extract<ProposalReviewOutcome, { ok: false }>,
  author?: string | null,
): Promise<void> {
  const proposal = outcome.proposal;
  const said = outcome.said;
  console.error(`[webmaster] ${site.id} could not record the exact source of revision ${identity}`, outcome.error);
  try {
    await recordFailedReview(database, site, {
      message: proposal?.message ?? "",
      proposalId: proposal?.id ?? null,
      identity,
      baseCommit: outcome.baseCommit,
      tree: outcome.tree,
      author: author ?? proposal?.author ?? null,
      error: said,
    });
  } catch (recordError) {
    console.error(`[webmaster] ${site.id} could not record the failed review of revision ${identity}`, recordError);
  }
  await saveMessage(
    database,
    site.id,
    "assistant",
    `This change's exact source could not be recorded, so it cannot be approved${
      said ? ` (${said.slice(0, 200)})` : ""
    }. Ask for the change again.`,
    [],
    "webmaster",
  ).catch((failure) => {
    console.error(`[webmaster] ${site.id} could not note that revision ${identity}'s source was not established`, failure);
  });
}

async function recordRevisionReview(
  database: D1Database,
  site: SiteRow,
  identity: string | null | undefined,
  proposalId?: string | null,
  author?: string | null,
): Promise<void> {
  if (!identity) return;
  const outcome = await recordProposalReview(database, site, identity, proposalId, author);
  if (outcome.ok) return;
  if (outcome.kind === "preparing") {
    const id = outcome.proposal?.id ?? proposalId ?? "";
    console.info(`[webmaster] ${site.id} revision ${identity}'s review is waiting for the revision to finish preparing`);
    await scheduleReviewRecord(database, site.id, id, identity, 1);
    return;
  }
  if (outcome.kind === "provenance") {
    await recordProposalReviewFailure(database, site, identity, outcome, author);
    return;
  }
  console.error(`[webmaster] ${site.id} could not record the review of revision ${identity}`, outcome.error);
}

const reviewRecordLocks = new Map<string, Promise<void>>();

/**
 * Resume recording a review whose workspace revision was still preparing when the turn finished.
 * The job retries with bounded delay; only terminal states or the spent attempts record a failure.
 * Duplicate deliveries for the same revision run one after the other, so the second sees the first
 * review and never records a second copy.
 */
export async function resumeProposalReviewRecord(
  database: D1Database,
  site: SiteRow,
  proposalId: string,
  identity: string,
  attempt: number,
): Promise<void> {
  const key = `${site.id}:${proposalId}:${identity}`;
  const previous = reviewRecordLocks.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => resumeProposalReviewRecordOnce(database, site, proposalId, identity, attempt));
  reviewRecordLocks.set(key, run);
  try {
    await run;
  } finally {
    if (reviewRecordLocks.get(key) === run) reviewRecordLocks.delete(key);
  }
}

async function resumeProposalReviewRecordOnce(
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
  const outcome = await recordProposalReview(database, site, identity, proposalId, proposal.author ?? null);
  if (outcome.ok) return;
  if (outcome.kind === "preparing") {
    if (attempt < REVIEW_RECORD_MAX_ATTEMPTS) {
      await scheduleReviewRecord(database, site.id, proposalId, identity, attempt + 1);
      return;
    }
    const minutes = Math.round((REVIEW_RECORD_MAX_ATTEMPTS * REVIEW_RECORD_DELAY_S) / 60);
    const said = `The workspace revision is still preparing after about ${minutes} minutes, so the review's exact source could not be established yet.`;
    await recordProposalReviewFailure(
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
  if (outcome.kind === "provenance") {
    await recordProposalReviewFailure(database, site, identity, outcome, proposal.author ?? null);
    return;
  }
  console.error(`[webmaster] ${site.id} could not record the review of revision ${identity}`, outcome.error);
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
       the revision it names, rather than superseding it. An unknown tree falls back to the
       ordinary recording path below. */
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
        currentTree === preparedTree
      ) {
        return;
      }
    }
    await setProposalRevision(database, previous.id, drew ? preview : previous.preview, revision ?? previous.revision);
    /* The turn's own revision is recorded against the row it belongs to, so the durable review and
       the proposal always point at the same revision. Both callers (the inline turn and the
       collecting job) come through this function, so the turn is covered as well as a window ask. */
    await recordRevisionReview(database, site, revision?.identity, previous.id, author);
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
  await recordRevisionReview(database, site, revision?.identity, created.id, author);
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
    readDashboardFacts(database, site.customer_id, site.id)
      .then(dashboardSnapshot)
      .catch((error) => {
        console.error(`[webmaster] ${site.id} could not read the dashboard`, error);
        return "";
      }),
    readBriefing(database, site.customer_id, site.id).catch((error) => {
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
    const [{ turn, jwk, toolsFor, callTool }, design] = await Promise.all([startTurn(database, site, deadline), recipeOf(site)]);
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
    };
  });
}
