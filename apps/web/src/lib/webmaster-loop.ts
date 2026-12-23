/**
 * The webmaster's tool loop: starting a turn against the site's MCP server, the model rounds, and
 * finishing a turn. Split out of webmaster.ts; behaviour is unchanged.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { type SigningJwk } from "@platform/sites";
import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { requireSetting } from "./env";
import { llmSession, type Completion } from "./llm";
import { designPhotoTools, enqueuePhotoDownload, flushPhotoDownloads, PHOTO_TOOL_NAMES, PHOTO_TOOLS, photoTools } from "./photos";
import { selectorsOf, shootPreview, type PreviewShot } from "./preview-shot";
import { readDesigns, siteMcpToken, type SiteRow } from "./sites";
import { mcp } from "./site-mcp";
import { latestProposal, readProposal } from "./code-proposals";
import { latestRelease, type SiteRelease } from "./site-release";
import { patchPage } from "./code-preview";
import { appOrigin } from "./preview-assets";
import { frameToken } from "./preview-frame-token";
import { shortIdentity } from "./preview-revision";
import { currentReviewForChange } from "./site-reviews";
import { workingLine } from "./working-lines";
import { connectorFor, type Connector } from "./site-connector";
import { type Card, type ChatMessage, DRAFT_TOOLS, MAX_IMAGES_PER_TURN, MAX_TOOL_RESULT_CHARS, MODEL_CALL_MS, PREPARE_MS, type SeenImage, SITE_CALL_MS, type ToolCall, TurnTimeout, withTimeout } from "./webmaster-prompts";
import { answerWithIdIfUnanswered } from "./webmaster-messages";
import { type Block, BLOCKS_FIELD, cardFor, confirmation, isPageEdit, mergeBlocks, type PageBlocks, touchedEntry, validateSectionGroup } from "./webmaster-blocks";

// --- The site's MCP server ----------------------------------------------------------------

type McpTool = { name: string; description?: string; inputSchema?: unknown };

// --- The tool loop -------------------------------------------------------------------------

type Complete = Awaited<ReturnType<typeof llmSession>>;
type RunPhoto = Awaited<ReturnType<typeof photoTools>>;

export type Turn = {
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
  /** The site's own tools, through its connector: the same loop serves every kind of site. */
  connector: Connector;
  /** The proposals this turn made, by id: what the owner is offered at the end of it. */
  proposals: Set<string>;
  /** Every write this turn made on a connected site, by id: the undo point of the turn. */
  writes: Set<string>;
  /** Writes held for the owner's approval instead of being made: what the preview shows. */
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
export function fillEmptyImages(value: unknown, set: NonNullable<Direction["photos"]>, used: Set<string>, fallback: string): unknown {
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

export async function resolvePhotoKeywords(value: unknown, set: NonNullable<Direction["photos"]>, used: Set<string>, database: D1Database, siteId: string): Promise<unknown> {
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

export async function recordUsage(database: D1Database, site: SiteRow, answer: { usage: { prompt_tokens: number; completion_tokens: number; cost?: number } | null; provider: string; model: string }) {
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
export async function modelCall<M>(turn: Turn, body: Record<string, unknown>, what: string): Promise<Completion<M>> {
  const left = turn.deadline - Date.now();
  if (left <= 0) throw new TurnTimeout(`${what} had no time left in this turn`);
  return withTimeout(turn.complete<M>(body), Math.min(MODEL_CALL_MS, left), what);
}

/** Whether this turn may start another round or call. A turn that is out of time answers now. */
function checkDeadline(turn: Turn, what: string) {
  if (Date.now() >= turn.deadline) throw new TurnTimeout(`${what} was stopped at the end of this turn's time`);
}

/**
 * The engine's menu writes. Menus are the site's code (SITE-STANDARD rules 1 and 2), so a menu
 * change is a code edit, never a CMS write: the call is refused before the site is touched.
 */
const MENU_WRITES = new Set(["menu_set_items", "menu_update"]);
const MENU_IS_CODE =
  "Menus are part of the site's code, not its content, so they can't be changed here. Nothing was changed: say that the menu change needs a code change to the site.";

/** Look at the page when the turn decides to, not only after it proposes. */
export const LOOK_TOOL = {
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
export async function readLastRelease(database: D1Database, siteId: string): Promise<{ title: string; release: SiteRelease } | null> {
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

export async function runLoop(turn: Turn, loop: Loop): Promise<string> {
  const { database, site, complete, runPhoto, touched } = turn;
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
          } else if (MENU_WRITES.has(call.function.name)) {
            throw new Error(MENU_IS_CODE);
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
              // A draft written on either kind of site: the card the owner publishes it from.
              const entry = touchedEntry(call.function.name, args, saved);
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
export async function runSectionWriter(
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

export async function startTurn(database: D1Database, site: SiteRow, deadline: number) {
  /* The connector reports a proposal as it is made, so the turn's card is the one this turn
     offered — never a neighbour's that happened to land in the same second. */
  const proposals = new Set<string>();
  const writes = new Set<string>();
  const connector = await withTimeout(
    connectorFor(database, site, {
      onProposal: (id) => proposals.add(id),
      onWrite: (id) => writes.add(id),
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
  const turn: Turn = { database, site, token, complete, runPhoto, touched: new Map(), photoSet: direction?.photos, usedPhotos: new Set<string>(), deadline, connector, proposals, writes };
  return { turn, jwk, callTool, toolsFor };
}

/**
 * Run work after the response has been sent, through the Worker's waitUntil, so a slow or
 * rate-limited photo-download flush never holds a turn open. Without a Worker context (a test, a
 * plain call) the work is left to run on its own; either way its failure never reaches the turn.
 */
export async function afterResponse(work: Promise<unknown>): Promise<void> {
  const settled = work.catch((error) => console.error("[webmaster] background work", error));
  try {
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(settled);
  } catch (error) {
    console.error("[webmaster] could not schedule background work", error);
    void settled;
  }
}

export async function finishTurn(
  database: D1Database,
  site: SiteRow,
  jwk: SigningJwk,
  turn: Turn,
  reply: string,
  author: string,
  askedId: string | null = null,
) {
  // The reply must be stored even if holding fails: a stored user message
  // with no answer is the one thing that leaves the chat stuck. So it is saved first, without
  // the cards, and updated with them once preparing this turn's change for approval worked.
  // Every step below is bounded, so this cannot hold the request open after the owner has read
  // the answer.
  //
  // It is stored as "the answer to the owner's last message", so a turn that was abandoned and
  // answered with a stop message before it got here cannot also claim to have finished. Its
  // change is still prepared from what it wrote: it is real, and the earlier message did not
  // know about it.
  const messageId = await answerWithIdIfUnanswered(database, site.id, reply, askedId);
  if (!messageId) console.warn(`[webmaster] ${site.id} was already answered when it finished: preparing its change without a second reply`);
  try {
    const entries = [...turn.touched.values()].sort((a, b) => Number(b.collection === "theme" || b.collection === "code") - Number(a.collection === "theme" || a.collection === "code"));
    // Unsplash asks that a chosen photo's download be pinged: send what this turn queued after the
    // response, so a slow or rate-limited library never holds the turn open.
    await afterResponse(flushPhotoDownloads(database));
    /* What the turn wrote are drafts in the site's CMS (rule 8). They are the change; the owner
       publishes them in Content (a site we host) or in Wix, and nothing is held for an approval
       press here. Nothing went live, so no Undo point is attached. */
    const drafts = site.provider === "emdash" || site.provider === "wix";
    const changed = site.provider === "wix"
      ? entries.map((entry): Card => ({ collection: entry.collection, id: entry.id, title: `${entry.collection} · ${entry.id}`, previewUrl: null, status: "draft", href: null, kind: "draft" }))
      : entries.length
      ? (
          await withTimeout(
            Promise.all(entries.map((entry) => cardFor(site.id, jwk, entry.collection, entry.id))),
            SITE_CALL_MS,
            "reading this turn's changes",
          )
        ).map((card): Card =>
          drafts ? { ...card, kind: "draft", href: `/c/${site.customer_id}/site/${site.id}/cms` } : card,
        )
      : [];
    /* Code and content are separate: content is CMS drafts the owner publishes, and code is a
       release of its own with its own proposal review(s), never a combined review. */
    const proposalIds = [...turn.proposals];
    // A proposal has no published entry to read: its own row is the card, and it links to the
    // exact stored review when one exists. Nothing about it is live, so no Undo is offered.
    const proposed = (
      await Promise.all(
        proposalIds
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
    // What this turn wrote on a connected site, in order: Undo puts exactly these back. It is
    // kept even when the turn produced no card, because a publish is a change too.
    const undoWrites = turn.writes.size ? JSON.stringify([...turn.writes]) : null;
    if (!messageId || (!cards.length && !undoWrites)) return;
    // The cards and the Undo point are what the owner needs to see what changed: attach them to
    // the message just stored. Undo reverses the recorded writes.
    await database
      .prepare("UPDATE chat_messages SET cards_json = ?2, undo_writes = ?3 WHERE id = ?1")
      .bind(messageId, cards.length ? JSON.stringify(cards) : null, undoWrites)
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

export async function recipeOf(site: SiteRow): Promise<{ id: string; name: string; recipe: string; direction: string | null; photos: Direction["photos"] | undefined } | null> {
  if (!site.design) return null;
  const design = (await readDesigns().catch(() => ({}) as Awaited<ReturnType<typeof readDesigns>>))[site.design];
  if (!design) return null;
  const direction: Direction | null = site.direction ? design.directions?.[site.direction] ?? null : null;
  return { id: site.design, name: design.name, recipe: design.recipe, direction: direction?.text ?? null, photos: direction?.photos };
}

export function designSystem(design: { id: string; name: string; recipe: string; direction?: string | null } | null): string {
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
