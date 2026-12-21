/**
 * Autopilot's judgement on one CrawlSEO idea, before anything reaches the site.
 *
 * The engine proposes; somebody has to decide whether it is right for this business. This is
 * that decision, made the only way it can be made honestly: by giving the model the business
 * facts, the proposal and the site's own read tools, and letting it look at the site before it
 * answers.
 *
 *   accept  the change is right and the page does not already say it;
 *   adapt   the intent is right, the wording or the target is not — rewritten;
 *   hold    it cannot be written without a fact only the owner has: ask, and take the next idea
 *           while this one waits;
 *   refuse  it is already there, or it contradicts what the business sells.
 *
 * There is no keyword check on the answer and no second-guessing pass: a model that has read
 * the page can say whether the page already says something, and code that guesses from words
 * cannot. What the code does enforce is the shape of the answer, and that nothing at all is
 * sent to the site unless the decision is an accept or an adapt.
 */
import type { WorkBrief } from "@platform/contracts/brief";

import type { SiteContext } from "./crawlseo";
import type { D1Database } from "./d1";
import { llmSession } from "./llm";
import { readSiteWithTools } from "./site-reader";
import type { SiteRow } from "./sites";

export type IdeaVerdict = "accept" | "adapt" | "hold" | "refuse";

export type IdeaCheck = {
  verdict: IdeaVerdict;
  /** One or two sentences for the owner, in plain words. */
  reason: string;
  /** The message the owner would send the webmaster. Null unless accepted or adapted. */
  instruction: string | null;
  /** When held: the one thing the owner must answer before this can be written. */
  question: string | null;
  /** The words from the site or the facts that the instruction rests on, as the model quoted them. */
  sources: string[];
  model: string;
  /** The site tools the check read, so the record says what it looked at. */
  read: string[];
};

export class IdeaCheckFailed extends Error {}

/**
 * The next idea the autopilot should take: the first ready one it has not decided recently,
 * in the order the board returned (evidence class, then score — the engine's order, not ours).
 */
export function chooseIdea<T extends { id: string; decisionReady: boolean }>(items: T[], handled: Set<string>): T | null {
  return items.find((item) => item.decisionReady && !handled.has(item.id)) ?? null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The owner's own answers, as the app stores them. CrawlSEO's projection does not carry these. */
export type OwnerRecord = { market: string | null; goals: string[]; facts: string[] };

/** The business as CrawlSEO knows it, plus what the owner told the app, as lines a model reads. */
export function businessLines(context: SiteContext | null, owner?: OwnerRecord | null): string[] {
  const list = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  const one = (value: unknown): string | null => text(value);
  const lines = [
    ["Who you're talking to", one(context?.audience)],
    ["What you offer", list(context?.services).join("; ") || null],
    ["Topics you cover", list(context?.topics).join("; ") || null],
    ["Who you compete with", list(context?.competitors).join("; ") || null],
    ["How you sound", one(context?.brandVoice)],
    ["Language", one(context?.language)],
    // The owner's record is the one they filled in and can edit, and it holds the things an SEO
    // projection cannot: where they work, what the site is for, and the facts they allow to be
    // stated. A price the owner wrote here is the only price the check may use.
    ["Where they work", one(owner?.market)],
    ["What the site should do", list(owner?.goals).join("; ") || null],
    ["Facts the owner says may be stated", list(owner?.facts).join("; ") || null],
  ] as const;
  const written = lines.filter(([, value]) => value).map(([label, value]) => `- ${label}: ${value}`);
  return written.length ? written : ["Nothing is recorded about this business yet."];
}

/** What the engine proposed, as lines a model reads. */
export function proposalLines(brief: WorkBrief): string[] {
  const lines = [
    `- Title: ${brief.title}`,
    brief.summary ? `- Summary: ${brief.summary}` : null,
    brief.action ? `- What to change: ${brief.action}` : null,
    brief.outcome ? `- Outcome: ${brief.outcome}` : null,
    brief.pages?.length ? `- Pages in this initiative: ${brief.pages.join(", ")}` : null,
    brief.doneWhen ? `- Done when: ${brief.doneWhen}` : null,
    brief.successMeasure ? `- How it will be judged: ${brief.successMeasure}` : null,
    brief.reviewDate ? `- Review date: ${brief.reviewDate}` : null,
    brief.pageUrl ? `- The page: ${brief.pageUrl}` : null,
    brief.newPage ? "- It asks for a new page." : null,
    brief.rationale ? `- Why now: ${brief.rationale}` : null,
    brief.editorialRules?.length ? `- Editorial rules: ${brief.editorialRules.join(" | ")}` : null,
    brief.attachedCards?.length
      ? `- Attached cards: ${brief.attachedCards.map((card) => (card.title ? `${card.id}: ${card.title}` : card.id)).join(", ")}`
      : null,
    brief.pageQueries.length
      ? `- What that page is seen for: ${brief.pageQueries.slice(0, 8).map((row) => `"${row.query}" (${row.impressions} impressions)`).join(", ")}`
      : null,
  ];
  return lines.filter((line): line is string => Boolean(line));
}

export const SYSTEM = `You are the autopilot that runs a small business's website. An SEO system has proposed one change to the site. You decide whether it should happen, before anyone writes it.

You have the business facts below and the site's own read tools. Read what you need before you decide — usually the page it names and the settings, sometimes the pages around it. Do not guess at what the site says when you can look, and do not read the whole site to answer one question.

Decide one of:
accept — the change is right for this business, and the page does not already say it.
adapt — the intent is right but the proposal is vague, points at the wrong page or section, or asks for something that is not true of this business: rewrite it into a change that is.
hold — you cannot write it without a fact about the business that is in neither the facts below nor the site. Ask the owner the one short question that would give it to you. Holding is not failing: the idea waits for the answer and the next idea gets its turn, so hold whenever the honest answer is "I need to be told".
refuse — it is already on the page, or it contradicts what the business sells. Nothing the owner could say would make it right.

Never invent a fact. Every factual claim in the instruction must be supported by words you actually saw: the business facts above, or something you read from the site. List those words in "sources", copied exactly as they appear, one entry per claim. If a claim you want to make has no such words, you cannot make it: hold and ask the owner for it. A plausible sentence about how a business like this usually works is an invented fact, and the one thing you must never write.
Answer as JSON only: {"verdict":"accept"|"adapt"|"hold"|"refuse","reason":"one or two plain sentences the owner reads","instruction":"the message the owner would send their webmaster, empty unless accepted or adapted","question":"when holding, the one question the owner must answer, otherwise empty","sources":["exact words from the facts or the site that the instruction rests on"]}
The instruction is one short paragraph in the owner's first person, saying what to change and where. It never mentions SEO tools, scores, detectors or this decision.`;

/**
 * What this kind of site can actually be asked to change.
 *
 * A headless Wix site renders its pages from code, so page text is a release, not an edit. The
 * check must know that before it decides: an idea that needs page copy rewritten is a hold or a
 * refusal, never an instruction the webmaster will fail to carry out.
 */
export function capabilityLine(site: SiteRow): string {
  if (site.provider !== "wix") return "";
  return `\nThis site is on Wix Headless: its page text, layout and routes are built from code, so they cannot be changed from here. What can change: CMS items (create, update, publish) and their fields. Blog posts and their text can be read but not changed from here yet, and a page's SEO title and description are part of its code. An idea that needs page copy or a blog post's wording rewritten cannot be implemented — hold it with the question that would turn it into a CMS change, or refuse it if the page already says it.`;
}

export function promptFor(input: { businessName: string; context: SiteContext | null; owner?: OwnerRecord | null; brief: WorkBrief; site?: SiteRow | null }): string {
  return `The business: ${input.businessName}

What we know about it:
${businessLines(input.context, input.owner).join("\n")}

The proposal:
${proposalLines(input.brief).join("\n")}
${input.site ? capabilityLine(input.site) : ""}
Read what you need from the site, then decide and write the message.`;
}

/** The model's answer, parsed. A malformed answer is a failure, never a guess. */
export type Parsed = { verdict: IdeaVerdict; reason: string; instruction: string | null; question: string | null; sources: string[] };

/** The model's answer, parsed. A malformed answer is a failure, never a guess. */
export function parseCheck(answer: string): Parsed {
  const cleaned = answer.replace(/^```(?:json)?\s*|```$/g, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new IdeaCheckFailed("The check came back in a shape we could not read, so nothing was changed.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new IdeaCheckFailed("The check came back empty, so nothing was changed.");
  const row = parsed as Record<string, unknown>;
  const verdict = row.verdict;
  if (verdict !== "accept" && verdict !== "adapt" && verdict !== "hold" && verdict !== "refuse") {
    throw new IdeaCheckFailed("The check did not decide anything, so nothing was changed.");
  }
  const reason = text(row.reason) ?? "";
  const instruction = text(row.instruction);
  const sources = Array.isArray(row.sources) ? row.sources.map((entry) => text(entry)).filter((entry): entry is string => Boolean(entry)) : [];
  if (verdict === "refuse") return { verdict, reason, instruction: null, question: null, sources: [] };
  if (verdict === "hold") {
    // A hold is only useful if it asks something. The question may be in its own field or, if the
    // model wrote it as the reason, taken from there — never invented by us.
    const question = text(row.question) ?? (reason.includes("?") ? reason : null);
    if (!question) throw new IdeaCheckFailed("The check held the idea without asking anything, so nothing was changed.");
    return { verdict, reason, instruction: null, question, sources: [] };
  }
  if (!instruction) throw new IdeaCheckFailed("The check accepted the idea but wrote no instruction, so nothing was changed.");
  if (!sources.length) throw new IdeaCheckFailed("The check wrote an instruction without naming the words it rests on, so nothing was changed.");
  return { verdict, reason, instruction, question: null, sources };
}

/** Two texts compared the way a quote survives a copy: case, spacing and quotation marks aside. */
function flat(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d\u201e]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2026]/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

function trimQuote(value: string): string {
  return value.replace(/^[\s"'\u201c\u201d\u201e\u2018\u2019«]+|[\s"'\u201c\u201d\u201e\u2018\u2019»]+$/g, "").replace(/\.\.\.$/, "").trim();
}

/**
 * The quoted words that are not in what the model was given.
 *
 * This is not a check on what the instruction says — that is the model's judgement. It is a
 * check on whether the words exist at all: a quote that appears nowhere in the business facts
 * or in what the site returned was not read, and a sentence resting on it was written from
 * plausibility. Nothing else in this file tries to read the model's mind.
 */
export function ungrounded(sources: string[], known: string): string[] {
  const haystack = flat(known);
  return sources.filter((source) => {
    const quote = flat(trimQuote(source));
    return quote.length > 0 && !haystack.includes(quote);
  });
}

/** What to ask the owner when the instruction rested on something nobody told us. */
export function questionFor(missing: string[]): string {
  const quoted = missing.map((entry) => `"${trimQuote(entry)}"`).join(", ");
  return missing.length === 1
    ? `Your site and what we know about your business don't say ${quoted}. Is it true? If it is, tell me and I'll write it.`
    : `Your site and what we know about your business don't say ${quoted}. Are they true? If they are, tell me and I'll write them.`;
}

/**
 * A second reading of the instruction, by the same model with a narrower job.
 *
 * The quote check above only proves the words exist somewhere; it cannot tell whether they
 * support the sentence they were attached to. That is a reading, not a rule, so it is asked of
 * the model — one question per sentence, no judgement about the copy. Anything it cannot place
 * becomes a question to the owner rather than a sentence on the site.
 */
export const GROUNDING = `You are checking one thing: whether an instruction is supported by the words it was given.

You get the instruction, the quotes the writer says it rests on, and the facts and page text those quotes come from. For each sentence of the instruction, decide whether the facts or the quotes actually say it. A sentence is supported when its factual content appears in those words — not when it is plausible, usual for this kind of business, or likely to be true.

Do not rewrite anything and do not judge whether it is good copy. List only the sentences that the words do not support. An instruction made only of what the words say has an empty list.
Answer as JSON only: {"unsupported":["the sentence, copied exactly", ...]}`;

export function unsupportedIn(answer: string): string[] {
  const cleaned = answer.replace(/^```(?:json)?\s*|```$/g, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // A checker that cannot answer is not evidence that the instruction is wrong.
    return [];
  }
  const row = (parsed ?? {}) as Record<string, unknown>;
  const list = Array.isArray(row.unsupported) ? row.unsupported : [];
  return list.map((entry) => text(entry)).filter((entry): entry is string => Boolean(entry));
}

/**
 * The second look: the instruction was sent, and the webmaster says it is done.
 *
 * "Done" is the webmaster's word, and the wording it chose is not always the wording it was
 * given. So the same model that decided reads the site again with its own read tools and checks
 * two things: the change is there, and what it says is only what the business facts and the page
 * support. A wrong result gets one correction message — which is itself grounded, because a
 * correction that adds a fact is exactly the invention this whole path exists to stop.
 */
export const VERIFIER = `You are the autopilot that runs a small business's website. You asked the webmaster to make one change on the site, and it says it has. Check the result before you accept it.

Read the page the instruction names — that page, one read — and nothing else unless that page does not contain the change. Do not list collections or inventory to look around: the question is only whether this one change is on this one page.

Then check two things:
1. The change the instruction asked for is actually there: right page, right place, actually done.
2. What it says is only what the business facts and the page's own words support — nothing added, nothing promised, no fact the business never gave.

Answer "done" when both are true. Answer "wrong" when they are not, and write the correction: one short paragraph in the owner's first person, saying exactly what is wrong and what to do instead. Do not rewrite the whole page; correct the mistake.
A correction that adds a fact must quote the words it rests on in "sources", exactly as they appear in the facts or on the site. If you cannot quote them, leave "correction" empty: the owner will be asked instead of the fact being invented.
Answer as JSON only: {"verdict":"done"|"wrong","reason":"one or two plain sentences the owner reads","correction":"the message to send the webmaster, empty when done","sources":["exact words from the facts or the site that the correction rests on"]}`;

export type Verification = {
  verdict: "done" | "wrong";
  reason: string;
  /** The message to send the webmaster when wrong. Null when done, or when it could not be backed up. */
  correction: string | null;
  sources: string[];
  model: string;
  read: string[];
};

export function parseVerification(answer: string): { verdict: "done" | "wrong"; reason: string; correction: string | null; sources: string[] } {
  const cleaned = answer.replace(/^```(?:json)?\s*|```$/g, "").trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new IdeaCheckFailed("The second look came back in a shape we could not read.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new IdeaCheckFailed("The second look came back empty.");
  const row = parsed as Record<string, unknown>;
  const verdict = row.verdict;
  if (verdict !== "done" && verdict !== "wrong") throw new IdeaCheckFailed("The second look did not decide anything.");
  const reason = text(row.reason) ?? "";
  const sources = Array.isArray(row.sources) ? row.sources.map((entry) => text(entry)).filter((entry): entry is string => Boolean(entry)) : [];
  if (verdict === "done") return { verdict, reason, correction: null, sources: [] };
  // "Wrong" without a sentence is not something the owner can read or the webmaster can act on.
  if (!reason) throw new IdeaCheckFailed("The second look said the result is wrong without saying what is wrong.");
  return { verdict, reason, correction: text(row.correction), sources };
}

export async function verifyChange(input: {
  database: D1Database;
  site: SiteRow;
  businessName: string;
  context: SiteContext | null;
  owner?: OwnerRecord | null;
  instruction: string;
  /** When this is a second look after a correction, the correction that was sent. */
  correction?: string | null;
}): Promise<Verification> {
  const complete = await llmSession();
  const opening = [
    { role: "system", content: VERIFIER + capabilityLine(input.site) },
    {
      role: "user",
      content: `The business: ${input.businessName}

What we know about it:
${businessLines(input.context, input.owner).join("\n")}

The instruction you sent to the webmaster:
${input.instruction}
${
  input.correction
    ? `
Then you found a mistake and sent this correction:
${input.correction}
`
    : ""
}
Read the site and check the result.`,
    },
  ];
  const read = await readSiteWithTools(input.database, input.site, opening, { maxTokens: 8000 });
  if (!read.text.trim()) throw new IdeaCheckFailed("The second look came back empty.");
  let model = `${read.provider}:${read.model}`;
  let answer = read.text;
  let parsed: ReturnType<typeof parseVerification>;
  try {
    parsed = parseVerification(answer);
  } catch (error) {
    if (!(error instanceof IdeaCheckFailed)) throw error;
    const next = await complete<{ content?: string }>({
      messages: [...opening, { role: "assistant", content: answer }, { role: "user", content: `${error.message} Answer again as JSON only, in the shape the system message gives.` }],
      temperature: 0,
      max_tokens: 6000,
    });
    model = `${next.provider}:${next.model}`;
    answer = next.message.content ?? "";
    if (!answer.trim()) throw new IdeaCheckFailed("The second look came back empty.");
    parsed = parseVerification(answer);
  }
  console.log(`[verify] ${input.site.id} ${model} ${JSON.stringify(read.calls)} -> ${parsed.verdict} ${parsed.correction ? "(correction)" : ""}`);

  if (parsed.verdict === "done") return { ...parsed, model, read: read.calls };

  // A correction is an instruction, and an instruction may only say what the words say. If the
  // correction rests on a quote that is not in the facts or on the page, it is not sent: the
  // owner is asked instead, which is the same rule the first decision follows.
  const known = `${businessLines(input.context, input.owner).join("\n")}\n\n${read.evidence}`;
  const missing = parsed.correction ? ungrounded(parsed.sources, known) : [];
  if (missing.length) {
    return {
      verdict: "wrong",
      reason: `${parsed.reason} I did not send a correction, because it would have said something your site and your facts don't: ${missing.map((entry) => `"${trimQuote(entry)}"`).join(", ")}.`,
      correction: null,
      sources: parsed.sources,
      model,
      read: read.calls,
    };
  }
  return { ...parsed, model, read: read.calls };
}

export async function checkIdea(input: {
  database: D1Database;
  site: SiteRow;
  businessName: string;
  context: SiteContext | null;
  /** What the owner told the app: the facts a claim may rest on, the market, the site's job. */
  owner?: OwnerRecord | null;
  brief: WorkBrief;
}): Promise<IdeaCheck> {
  const complete = await llmSession();
  const opening = [
    { role: "system", content: SYSTEM },
    { role: "user", content: promptFor({ ...input, site: input.site }) },
  ];
  // This is the decision the whole lane rests on, so it gets room to think: a rewrite is a
  // paragraph, but the reasoning before it is not, and both come out of max_tokens.
  const read = await readSiteWithTools(input.database, input.site, opening, { maxTokens: 8000 });
  if (!read.text.trim()) throw new IdeaCheckFailed("The check came back empty, so nothing was changed.");

  let model = `${read.provider}:${read.model}`;
  let answer = read.text;
  const again = async (correction: string): Promise<Parsed> => {
    const next = await complete<{ content?: string }>({
      messages: [...opening, { role: "assistant", content: answer }, { role: "user", content: correction }],
      temperature: 0,
      max_tokens: 8000,
    });
    const body = next.message.content ?? "";
    if (!body.trim()) throw new IdeaCheckFailed("The check came back empty, so nothing was changed.");
    model = `${next.provider}:${next.model}`;
    answer = body;
    return parseCheck(body);
  };

  let decision: Parsed;
  try {
    decision = parseCheck(answer);
  } catch (error) {
    if (!(error instanceof IdeaCheckFailed)) throw error;
    decision = await again(`${error.message} Answer again as JSON only, in the shape the system message gives.`);
  }
  console.log(
    `[check] ${input.site.id} ${model} ${JSON.stringify(read.calls)} -> ${decision.verdict} ${JSON.stringify(decision.sources)} ` +
      `(${read.usage.completion} tokens read, ${read.usage.reasoning} thinking)`,
  );

  if (decision.verdict !== "accept" && decision.verdict !== "adapt") {
    return { ...decision, model, read: read.calls };
  }

  // The facts the owner gave, plus everything the site actually returned. The proposal itself is
  // not in here on purpose: the engine's words are not evidence about the business.
  const known = `${businessLines(input.context, input.owner).join("\n")}\n\n${read.evidence}`;

  const judge = async (candidate: Parsed): Promise<string[]> => {
    if (!candidate.instruction) return [];
    const checked = await complete<{ content?: string }>({
      messages: [
        { role: "system", content: GROUNDING },
        {
          role: "user",
          content:
            `The instruction:\n${candidate.instruction}\n\n` +
            `The quotes it says it rests on:\n${candidate.sources.map((source) => `- "${source}"`).join("\n")}\n\n` +
            `The words those come from:\n${known.slice(0, 12_000)}\n\n` +
            `List the sentences of the instruction those words do not support.`,
        },
      ],
      temperature: 0,
      max_tokens: 6000,
    });
    model = `${checked.provider}:${checked.model}`;
    return unsupportedIn(checked.message.content ?? "");
  };

  // Two things can be wrong with an instruction: the words it cites may not exist, and the words
  // may not say what the sentence says. The first is arithmetic; the second is a reading.
  let missing = ungrounded(decision.sources, known);
  let unsupported = missing.length ? [] : await judge(decision);
  if (missing.length || unsupported.length) {
    const because = missing.length
      ? `These words you cited are not in what you were given: ${missing.map((entry) => `"${trimQuote(entry)}"`).join(", ")}.`
      : `These sentences are not supported by the words you gave: ${unsupported.map((entry) => `"${entry}"`).join(", ")}.`;
    const corrected = await again(
      `${because} You may only say what the words say. Rewrite the instruction so every sentence is supported by the business facts or the site, ` +
        `or answer "hold" with the one question that would give you the missing fact. Answer as JSON only.`,
    );
    if (corrected.verdict !== "accept" && corrected.verdict !== "adapt") {
      return { ...corrected, model, read: read.calls };
    }
    missing = ungrounded(corrected.sources, known);
    unsupported = missing.length ? [] : await judge(corrected);
    if (missing.length || unsupported.length) {
      const missingFact = missing.length ? missing : unsupported;
      return {
        verdict: "hold",
        reason: "I stopped before writing it: the sentence rested on something your site and your business facts don't say.",
        instruction: null,
        question: questionFor(missingFact),
        sources: [],
        model,
        read: read.calls,
      };
    }
    return { ...corrected, model, read: read.calls };
  }
  return { ...decision, model, read: read.calls };
}
