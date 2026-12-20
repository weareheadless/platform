/**
 * A standalone question about the media library, answered from the library itself.
 *
 * "What did I upload today?" is a read, not a request to change the site. It is answered here from
 * the same live `media_list` the workspace context is built from, before any turn reaches a
 * workspace: nothing is checked out, drafted, reviewed or published, and nothing waits for vision.
 * An item whose analysis has not finished is described as not analysed yet, because that is what
 * the record actually says.
 *
 * The answer is assembled from the inventory, so it never invents a photo or a date. A short
 * optional wording step may phrase it, but it sees only the dates and stored descriptions, has no
 * tools, is bounded, and falls back to the inventory text when it fails.
 */
import { llmSession } from "./llm";
import {
  readMediaInventory,
  type MediaContextDeps,
  type MediaInventory,
  type MediaAnalysis,
  type SiteMedia,
} from "./media-context";

/** How long the optional wording step may take; the inventory is already read. */
const SUMMARY_MS = 12_000;
const SUMMARY_TOKENS = 300;
const SUMMARY_MAX_CHARS = 1_400;
const MAX_ITEM_LINES = 8;

export type MediaLookupUsage = {
  usage: { prompt_tokens: number; completion_tokens: number; cost?: number } | null;
  provider: string;
  model: string;
};

export type MediaLookupOptions = {
  /** Record the optional wording step in the same usage ledger as every other model call. */
  recordUsage?: (answer: MediaLookupUsage) => Promise<void>;
};

export type MediaLookupResult = {
  answer: string;
  /** How many items the library reported, and how many of the newest were read in detail. */
  listed: number;
  read: number;
  /** The library could not be read at all; the answer says so instead of guessing. */
  failed: boolean;
};

/** The one honest answer when the library cannot be read, for a lookup or a failed adapter. */
export function mediaLibraryUnavailableAnswer(): string {
  return "I could not read your site's media library just now, so I can't tell you what has been uploaded. Nothing on your site has changed.";
}

/** ISO minute, UTC: the precision a chat answer needs. */
function stamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function uploadedOn(item: SiteMedia, day: string): boolean {
  const ms = item.uploadedAt ? Date.parse(item.uploadedAt) : Number.NaN;
  return Number.isFinite(ms) && dayOf(ms) === day;
}

/** What the stored record can say about one item, with no file name and no invented detail. */
function itemSummary(inventory: MediaInventory, item: SiteMedia): string {
  const analyzed: MediaAnalysis | undefined = inventory.analysis.get(item.id);
  if (inventory.analysisUnavailable) {
    return item.description?.trim() || item.alt?.trim() || "its stored analysis could not be read";
  }
  if (analyzed?.status === "done") {
    return analyzed.description?.trim() || item.description?.trim() || item.alt?.trim() || "its analysis gave no description";
  }
  if (analyzed?.status === "failed") return "analysis failed, so I can't say what it shows";
  if (analyzed?.status === "pending") return "analysis is still running";
  return "not analysed yet";
}

function notAnalyzed(inventory: MediaInventory, item: SiteMedia): boolean {
  if (inventory.analysisUnavailable) return false;
  const analyzed = inventory.analysis.get(item.id);
  return !analyzed || analyzed.status !== "done";
}

/**
 * The grounded answer, from the inventory alone: how much was read, the date range, the items that
 * answer the question, and where the record stops. This is also the fallback whenever the optional
 * wording step is unavailable.
 */
export function inventoryAnswer(inventory: MediaInventory, question: string): string {
  const { newest, listed } = inventory;
  if (!listed.length) {
    return "Your site's media library is empty: there are no photos or other files in it yet. Nothing on your site has changed.";
  }
  const lines: string[] = [];
  lines.push(
    listed.length > newest.length
      ? `I read the newest ${newest.length} of ${listed.length} items in your site's media library.`
      : `I read all ${listed.length} item${listed.length === 1 ? "" : "s"} in your site's media library.`,
  );

  const dated = newest
    .map((item) => ({ item, ms: item.uploadedAt ? Date.parse(item.uploadedAt) : Number.NaN }))
    .filter((entry) => Number.isFinite(entry.ms));
  if (dated.length) {
    const newestMs = Math.max(...dated.map((entry) => entry.ms));
    const oldestMs = Math.min(...dated.map((entry) => entry.ms));
    lines.push(`Upload dates run from ${dayOf(oldestMs)} to ${dayOf(newestMs)} (UTC).`);
  } else {
    lines.push("No upload time was recorded for these items.");
  }

  // "Today" is the one date window the answer can settle without guessing: an English question
  // that names the day is compared with UTC upload dates. Other languages are for the wording
  // step; the inventory below still shows the dates when there is no model.
  const asksToday = /\btoday\b/i.test(question);
  const asksYesterday = /\byesterday\b/i.test(question);
  if (asksToday || asksYesterday) {
    const day = asksToday ? dayOf(inventory.now.getTime()) : dayOf(inventory.now.getTime() - 86_400_000);
    const matching = newest.filter((item) => uploadedOn(item, day));
    lines.push(
      matching.length
        ? `${matching.length} of the newest ${newest.length} ${matching.length === 1 ? "was" : "were"} uploaded on ${day} (UTC).`
        : `None of the newest ${newest.length} was uploaded on ${day} (UTC).`,
    );
  }

  const shown = newest.slice(0, MAX_ITEM_LINES);
  for (const item of shown) {
    lines.push(`- ${stamp(item.uploadedAt) ?? "upload time not recorded"}: ${itemSummary(inventory, item)}`);
  }
  if (newest.length > shown.length) lines.push(`...and ${newest.length - shown.length} more among the newest ${newest.length}.`);

  const unanalysed = shown.filter((item) => notAnalyzed(inventory, item)).length;
  if (unanalysed) {
    lines.push(
      `${unanalysed} of these ${unanalysed === 1 ? "has" : "have"} not been analysed yet, so I can only say when ${unanalysed === 1 ? "it was" : "they were"} uploaded, not what ${unanalysed === 1 ? "it shows" : "they show"}.`,
    );
  }
  lines.push("I answered from the library record — upload times and the notes stored for each item — not by looking at the images themselves.");
  return lines.join("\n");
}

const SUMMARY_PROMPT = `You word one short answer about the photos and files already in the owner's site media library.

Use only the library record in the next message. Never invent an item, an upload time or a description, and never claim an item matches what the owner asked for unless the record says so. If the record does not show what was asked for, say that plainly. Do not mention file names, ids or storage keys. Do not suggest changing the site. Answer in the owner's own language, in at most three short sentences.`;

function evidence(inventory: MediaInventory): string {
  const lines = [
    `The library reports ${inventory.listed.length} item${inventory.listed.length === 1 ? "" : "s"}; the newest ${inventory.newest.length} were read.`,
    "Newest first:",
  ];
  for (const item of inventory.newest) {
    lines.push(`- ${stamp(item.uploadedAt) ?? "upload time not recorded"}: ${itemSummary(inventory, item)}`);
  }
  return lines.join("\n");
}

class LookupTimeout extends Error {}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LookupTimeout(`media lookup wording step took longer than ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * One optional phrasing pass over the same inventory. It gets no tools and no file names, and any
 * failure (no model, timeout, empty text) returns null so the inventory answer stands.
 */
async function summarize(
  question: string,
  inventory: MediaInventory,
  recordUsage: MediaLookupOptions["recordUsage"],
): Promise<string | null> {
  if (!inventory.newest.length) return null;
  const completion = await withTimeout(
    (async () => {
      const complete = await llmSession();
      return complete<{ content: string | null }>({
        messages: [
          { role: "system", content: SUMMARY_PROMPT },
          { role: "user", content: `The owner asked: ${question}\n\nWhat the library holds now:\n${evidence(inventory)}` },
        ],
        max_tokens: SUMMARY_TOKENS,
      });
    })(),
    SUMMARY_MS,
  );
  if (recordUsage) {
    await recordUsage(completion).catch((error) => console.error("[media-lookup] could not record model usage", error));
  }
  const text = (completion.message.content ?? "").trim();
  return text ? text.slice(0, SUMMARY_MAX_CHARS) : null;
}

export async function runMediaLookup(
  deps: MediaContextDeps,
  question: string,
  options: MediaLookupOptions = {},
): Promise<MediaLookupResult> {
  let inventory: MediaInventory;
  try {
    inventory = await readMediaInventory(deps);
  } catch (error) {
    console.error("[media-lookup] could not read the media library", error);
    return { answer: mediaLibraryUnavailableAnswer(), listed: 0, read: 0, failed: true };
  }
  const fallback = inventoryAnswer(inventory, question);
  const phrased = await summarize(question, inventory, options.recordUsage).catch((error) => {
    console.error("[media-lookup] could not word the answer; keeping the inventory", error);
    return null;
  });
  return {
    answer: phrased ?? fallback,
    listed: inventory.listed.length,
    read: inventory.newest.length,
    failed: false,
  };
}
