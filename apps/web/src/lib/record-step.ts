/**
 * The platform's record step before a chat turn reaches a workspace.
 *
 * A site with a coding workspace is answered by the workspace agent, which has the repository but
 * no record_update tool. An owner who describes their business from the assistant dock therefore
 * used to get a website-copy proposal and no change to the business record. This step runs first,
 * identically for every site with a workspace: it reads the owner's message with only the record
 * tool, saves only the facts the owner actually stated via the same recordPatch/saveProfile path
 * the built-in loop uses. Clear library reads bypass the tool-enabled step entirely.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";

import { recordMemory, recordPatch, RECORD_TOOL } from "./agent";
import { syncProfile } from "./context-sync";
import type { D1Database } from "./d1";
import { llmSession, type Completion } from "./llm";
import { createProfile, readProfile, saveProfile, type BusinessProfile } from "./profile";
import { gapSentence, recordGaps, type RecordGap } from "./record";
import type { SiteRow } from "./sites";

export type RecordClassification = "record_only" | "site_request" | "media_lookup";

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type ModelMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

type RecordField = "name" | "audience" | "market" | "brand_voice" | "services" | "topics" | "goals" | "facts";
export type SavedField = { field: RecordField; value: string | string[] };

export type RecordStepResult = {
  classification: RecordClassification;
  changes: string[];
  saved: SavedField[];
  profile: BusinessProfile | null;
  draftFilled: boolean;
  /** The assistant answer when the message was record_only. */
  answer: string | null;
  /** One-line note of what was saved, to prefix the workspace prompt. */
  workspaceNote: string | null;
};

const FIELD_ORDER: RecordField[] = ["name", "audience", "market", "brand_voice", "services", "topics", "goals", "facts"];
const FIELD_WORDS: Record<RecordField, string> = {
  name: "the business name",
  audience: "who it is for",
  market: "where you work",
  brand_voice: "how it should sound",
  services: "what you offer",
  topics: "what customers ask",
  goals: "what the site should do",
  facts: "facts you gave",
};

const RECORD_STEP_MAX_ROUNDS = 4;
const RECORD_STEP_CALL_MS = 120_000;
const RECORD_STEP_BUDGET_MS = 150_000;

class RecordStepTimeout extends Error {}

function withTimeout<T>(work: Promise<T>, ms: number, why: string): Promise<T> {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RecordStepTimeout(`${why} (${Math.round(ms / 1000)} s)`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** The same waitUntil handoff the built-in loop's record_update uses for the profile sync. */
async function afterResponse(work: Promise<unknown>): Promise<void> {
  const settled = work.catch((error) => console.error("[record-step] background work", error));
  try {
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(settled);
  } catch (error) {
    console.error("[record-step] could not schedule background work", error);
    void settled;
  }
}

async function recordUsage(
  database: D1Database,
  site: SiteRow,
  answer: Completion<unknown>,
): Promise<void> {
  if (!answer.usage) return;
  await database
    .prepare(
      "INSERT INTO model_usage (id, customer_id, purpose, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?1, ?2, 'record_step', ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(
      crypto.randomUUID(),
      site.customer_id,
      `${answer.provider.toLowerCase()}:${answer.model}`,
      answer.usage.prompt_tokens,
      answer.usage.completion_tokens,
      answer.usage.cost ?? null,
      new Date().toISOString(),
    )
    .run();
}

function recordStepPrompt(profile: BusinessProfile | null): string {
  const gaps = recordGaps(profile);
  return `You are the platform's record step. Before the owner's message goes to the site assistant, read it for facts about the business itself and save them to the business record with the record_update tool.

${recordMemory(profile).trim()}

Rules for this step:
- Save only facts the owner actually stated, in the owner's own words. Never invent, infer or add a detail they did not give. Never save a request about the website as a fact.
- Call record_update only when the message states a fact about the business that is new or corrected. If it states no business fact, do not call any tool.
- When you update a list, send the complete list, keeping every existing entry the owner has not changed.
- After saving (or when nothing is saved), classify the message and answer with only one JSON object on one line:
  {"classification":"record_only"} when the owner is only describing their business and is not asking to change the website;
  {"classification":"site_request"} when the owner asks for anything about the website, or asks a question rather than describing the business;
  {"classification":"media_lookup"} when the owner is only asking to see, check, find or list what is already in the site's media library (photos, pictures, images, files, whether uploaded today) and is not asking to change anything.
- A message that asks to add, remove, replace or otherwise change an image is site_request, never media_lookup, even when it also asks what is there.
- ${
    gaps.length
      ? `The owner's record still has gaps (${gapSentence(gaps)}); when the message is describing the business, classify it record_only unless it explicitly asks to change the website.`
      : "The owner's record has no gaps; classify the message from what the owner asked for."
  }`;
}

function parseClassification(content: string | null | undefined): RecordClassification | null {
  if (!content) return null;
  const text = content.toLowerCase();
  const explicit = text.match(/["']?classification["']?\s*[:=]\s*["']?(record_only|site_request|media_lookup)/);
  if (explicit?.[1]) return explicit[1] as RecordClassification;
  const named = text.match(/\b(record_only|site_request|media_lookup)\b/);
  if (named?.[1]) return named[1] as RecordClassification;
  return null;
}

const SITE_TERMS =
  /\b(site|website|web site|webpage|web page|page|pages|homepage|home page|about page|contact page|menu|header|footer|hero|headline|heading|title|tagline|slogan|section|layout|design|theme|colou?rs?|fonts?|logo|button|image|photo|banner|wording|navigation|nav)\b/i;
const SITE_ACTIONS =
  /\b(change|update|edit|replace|remove|delete|add|put|move|rewrite|reword|shorten|lengthen|redesign|fix|hide|show|set|make|turn|swap|draft|write|create|launch|restyle|rearrange|rename)\b/i;

/** An explicit request to change the website, not merely the owner describing the business. */
export function asksForSiteChange(text: string): boolean {
  return SITE_TERMS.test(text) && SITE_ACTIONS.test(text);
}

/**
 * The file words a library question is about. Bare "media" is deliberately absent: "what media
 * coverage do we have today?" is not a question about the site's files.
 */
const MEDIA_LOOKUP_TERMS =
  /\b(photos?|pictures?|images?|videos?|uploads?|uploaded|files?|assets?|screenshots?|illustrations?|media\s+(?:library|files?|uploads?))\b/i;
/** The shapes of a question about what is already there, rather than a request to change it. */
const MEDIA_LOOKUP_READS =
  /\b(check|checking|see|show|list|find|look|browse|view|search|which|what|when|how many|anything|any|do i have|did i|have i|are there|is there|tell me|can you)\b|\?/i;
/**
 * The words that make the question about the files themselves rather than the page they sit on:
 * "what images are on the homepage" is a question about the site, not the library.
 */
const MEDIA_LOOKUP_SCOPE =
  /\b(uploaded?|uploads?|library|libraries|media\s+(?:library|files?)|today|yesterday|recent|recently|this (morning|week|month))\b/i;
/**
 * Verbs that ask the library, or the site, to change. One of them makes the message a request,
 * not a lookup, even when it also asks what is there: "add those photos to the homepage" must
 * reach the workspace.
 */
const MEDIA_LOOKUP_CHANGES =
  /\b(add|append|insert|remove|delete|replace|update|change|edit|put|place|move|swap|upload|rename|publish|unpublish|hide|set|make|create|draft|reorder|rearrange|organi[sz]e)\b/i;
/** "What did I upload today?" questions the library; the bare verb in it is not a request. */
const MEDIA_LOOKUP_UPLOAD_QUESTION = /\b(?:did|do|have|has|had)\s+(?:i|we)\s+(?:just\s+)?upload(?:ed|s)?\b/i;

/**
 * A standalone read-only question about the site's media library: "can you check for photoshoot
 * pictures that I uploaded today?". Answered from the live library before any workspace turn,
 * because no repository, draft or review is needed to say what the library holds.
 *
 * Deliberately narrow: it needs a library term, a question shape, a library/upload context and no
 * change verb. A mixed ask ("add these photos to the homepage") keeps `site_request`, a question
 * about a page ("what images are on the homepage") is not a library read, and the model still
 * classifies the phrasings this guard does not recognise, including in another language.
 */
export function asksForMediaLookup(text: string): boolean {
  if (!MEDIA_LOOKUP_TERMS.test(text) || !MEDIA_LOOKUP_READS.test(text) || !MEDIA_LOOKUP_SCOPE.test(text)) {
    return false;
  }
  if (/\b(homepage|page|website|hero|banner|use|apply|design|build|crop|resize|save|remember|fix|redesign|write)\b/i.test(text)) return false;
  return !MEDIA_LOOKUP_CHANGES.test(text.replace(MEDIA_LOOKUP_UPLOAD_QUESTION, " "));
}

function fieldValue(profile: BusinessProfile, field: RecordField): string | string[] | null {
  const value = profile[field];
  if (Array.isArray(value)) return value.length ? value : null;
  return typeof value === "string" && value.trim() ? value : null;
}

function savedFields(profile: BusinessProfile | null, changes: string[]): SavedField[] {
  if (!profile) return [];
  const changed = new Set(changes);
  const out: SavedField[] = [];
  for (const field of FIELD_ORDER) {
    if (!changed.has(field)) continue;
    const value = fieldValue(profile, field);
    if (value === null) continue;
    out.push({ field, value });
  }
  return out;
}

function valueText(value: string | string[]): string {
  return Array.isArray(value) ? value.join("; ") : value;
}

/** The answer for a message that only filled the record; nothing was sent to the site's workspace. */
export function recordOnlyAnswer(saved: SavedField[], profile: BusinessProfile | null, draftFilled: boolean): string {
  const lines: string[] = [];
  if (saved.length) {
    lines.push("Saved to your business record:");
    for (const entry of saved) lines.push(`- ${FIELD_WORDS[entry.field]}: ${valueText(entry.value)}`);
  } else {
    lines.push("Nothing new was added to your business record.");
  }
  const gaps = recordGaps(profile);
  if (gaps.length) lines.push(`I still need ${gapSentence(gaps)}.`);
  if (draftFilled) lines.push("You can confirm the details in Settings whenever you're ready.");
  lines.push("Nothing on your site has changed.");
  return lines.join("\n");
}

function workspaceNote(saved: SavedField[], draftFilled: boolean): string | null {
  if (!saved.length) return null;
  const detail = saved.map((entry) => `${FIELD_WORDS[entry.field]}: ${valueText(entry.value)}`).join("; ");
  return `Note: these business details were just saved to the owner's record — do not re-propose them or present them as new: ${detail}.${
    draftFilled ? " Tell the owner they can confirm the details in Settings." : ""
  }`;
}

function decideClassification(
  raw: RecordClassification | null,
  text: string,
  gapsBefore: RecordGap[],
  savedCount: number,
): RecordClassification {
  // A read of the media library is answered without a workspace, so it is decided before the
  // site-change guard: "show me the photos I uploaded today" names an action but asks nothing
  // to be changed.
  if (asksForMediaLookup(text)) return "media_lookup";
  if (asksForSiteChange(text)) return "site_request";
  // In the dock's record mode (gaps exist), a message that only stated business facts stays a
  // record turn unless the owner explicitly asked for a change to the site.
  if (gapsBefore.length > 0 && savedCount > 0) return "record_only";
  if (raw) return raw;
  if (savedCount > 0) return "record_only";
  return "site_request";
}

/**
 * Read the owner's message before it is shipped to a workspace agent: save the business facts it
 * states, and say whether it was only a record update or also a request about the site.
 *
 * Fails open: if the model step cannot run, the message is treated as an ordinary site request and
 * shipped unchanged, so a model outage never drops the owner's turn.
 */
export async function runRecordStep(database: D1Database, site: SiteRow, userText: string): Promise<RecordStepResult> {
  if (asksForMediaLookup(userText)) {
    return {
      classification: "media_lookup", changes: [], saved: [], profile: null,
      draftFilled: false, answer: null, workspaceNote: null,
    };
  }
  let profile = await readProfile(database, site.customer_id).catch((error) => {
    console.error(`[record-step] ${site.id} could not read the business record`, error);
    return null;
  });
  const gapsBefore = recordGaps(profile);
  const changes: string[] = [];
  let rawClassification: RecordClassification | null = null;

  try {
    const complete = await llmSession();
    const messages: ModelMessage[] = [
      { role: "system", content: recordStepPrompt(profile) },
      { role: "user", content: userText },
    ];
    const deadline = Date.now() + RECORD_STEP_BUDGET_MS;
    for (let round = 0; round < RECORD_STEP_MAX_ROUNDS; round += 1) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const answer = await withTimeout(
        complete<{ content: string | null; tool_calls?: ToolCall[] }>({
          messages,
          tools: [RECORD_TOOL],
          max_tokens: 16_000,
        }),
        Math.min(RECORD_STEP_CALL_MS, left),
        `record step round ${round + 1}`,
      );
      await recordUsage(database, site, answer).catch((error) => console.error(`[record-step] ${site.id} could not record model usage`, error));
      const message = answer.message;
      messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
      const parsed = parseClassification(message.content);
      if (parsed) rawClassification = parsed;
      if (!message.tool_calls?.length) break;

      const results = await Promise.all(
        message.tool_calls.map(async (call): Promise<string> => {
          if (call.function.name !== "record_update") return `Error: ${call.function.name} is not available in this step.`;
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
          } catch {
            return "Error: the record_update arguments were not complete JSON. Send them again.";
          }
          const read = recordPatch(args);
          if ("error" in read) return `Refused: ${read.error}`;
          const record = profile ?? (await createProfile(database, site.customer_id));
          const saved = await saveProfile(database, record.id, read.patch);
          if (!saved) return "Refused: the record could not be saved just now.";
          profile = saved;
          for (const change of read.changes) if (!changes.includes(change)) changes.push(change);
          await afterResponse(syncProfile(database, site.customer_id, saved));
          return `Saved to the record: ${read.changes.join(", ")}. Keep these for every later turn.`;
        }),
      );
      message.tool_calls.forEach((call, index) => messages.push({ role: "tool", tool_call_id: call.id, content: results[index]! }));
    }
  } catch (error) {
    console.error(`[record-step] ${site.id} record step failed; shipping the turn unchanged`, error);
  }

  const saved = savedFields(profile, changes);
  const classification = decideClassification(rawClassification, userText, gapsBefore, saved.length);
  const draftFilled = Boolean(
    saved.length && profile && profile.status === "draft" && profile.name?.trim() && profile.services.length > 0,
  );
  return {
    classification,
    changes,
    saved,
    profile,
    draftFilled,
    answer: classification === "record_only" ? recordOnlyAnswer(saved, profile, draftFilled) : null,
    workspaceNote: classification === "site_request" ? workspaceNote(saved, draftFilled) : null,
  };
}
