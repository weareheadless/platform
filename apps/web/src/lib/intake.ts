/**
 * The intake conversation: the questions a good web person asks before building anything.
 *
 * One question at a time, in the owner's language, and never a question they already answered.
 * The list below is the frame — what every tool downstream needs (the site's writer, the SEO
 * lane, social) — and the model decides what to ask next and how to phrase it, so the
 * conversation can follow the owner instead of marching through a form.
 *
 * Two calls per intake: one per answer (short, cheap) and one at the end that reads the whole
 * conversation into the structured profile. A reply that cannot be parsed falls back to the next
 * unanswered topic, so the owner is never stuck on a model failure.
 */
import { llmSession } from "./llm";
import type { BusinessProfile, IntakeMessage } from "./profile";

export type Topic = { id: string; ask: string; covers: string };

/**
 * How much of one message the intake keeps.
 *
 * An owner who pastes their whole business at once is doing the most useful thing the intake can
 * get, so the limit is far above anything a real answer runs to. What is never done is cutting
 * silence: past this the first part is kept and the reply asks for the rest.
 */
export const MESSAGE_LIMIT = 20_000;

/** An answer this long is a dump of the business, not one reply to one question. */
export function isDump(text: string): boolean {
  const body = text.trim();
  return body.length >= 400 || body.split("\n").filter((line) => line.trim()).length >= 3;
}

/** Said when the owner asks for the record but has not told us anything yet. */
export const NOTHING_YET =
  "I haven't got anything from you yet. Tell me in a line what the business is called and what it does — or paste it all at once, and I'll take it from there.";

/** Said after a message longer than the intake keeps, so nothing is dropped in silence. */
export function tooLongNote(kept: number): string {
  return `That was longer than I keep in one message, so I've taken the first ${kept.toLocaleString("en")} characters. Send the rest in another message and I'll add it.`;
}

/** What the intake must find out, in the order it makes a conversation. */
export const INTAKE_TOPICS: Topic[] = [
  { id: "what", ask: "What the business is called and what it does, in their own words", covers: "name, brief" },
  { id: "offer", ask: "What people can buy or book from them (the services or products)", covers: "services" },
  { id: "who", ask: "Who it is for", covers: "audience" },
  { id: "where", ask: "Where they work — town or area — and whether customers come to them or they go to the customer", covers: "market, facts" },
  { id: "goal", ask: "What they want the website to do for them (be found, get enquiries, take bookings, sell)", covers: "goals" },
  { id: "asks", ask: "The questions customers always ask", covers: "topics, facts" },
  { id: "voice", ask: "How they want to sound, and whether they have a logo or colours", covers: "brand_voice" },
  { id: "photos", ask: "Two or three photos of the place, the work or the products", covers: "photos" },
];

const TRANSCRIPT = (messages: IntakeMessage[]) =>
  messages.map((message) => `${message.role === "owner" ? "Owner" : "You"}: ${message.body}`).join("\n");

const SYSTEM = `You are taking a new customer's details for the website you are about to build for them.

You are also the assistant who will build that site and go on changing it for them afterwards. This conversation is the beginning of that one: what you learn here is your memory, so the owner is never asked the same thing twice — later, when they ask for a change, you will already know the business, who it is for and how it should sound.

How you talk: one question at a time, in the language the owner writes in, plain words, short — two sentences at most. You are warm but not chatty. Never invent anything about the business, and never suggest what they "probably" offer.

What you are doing: you have a list of things to find out. Ask about the first one the owner has not answered yet, skipping anything they already covered. If an answer is vague where it matters ("we do lots of things"), ask one short follow-up instead of moving on. When every item is covered, or the owner says they have nothing more to add, stop asking.

Answer as JSON only, no prose around it:
{"reply": "<what you say next: a one-line acknowledgement and the next question, or a short thank-you>", "done": false}

Set "done" to true only when the list is covered or the owner has finished. "reply" is still shown to them then.`;

const EXTRACT_SYSTEM = `Read a conversation between you and a business owner and fill in their business record.

Only what the owner actually said. If they did not give something, use null or an empty list — never a guess, never a typical value, never an example. Facts are short statements the owner made that a writer may repeat on their site (opening hours, "we don't deliver", "we come to you", "we've been here since 1998"). Do not turn a service into a fact and do not add anything they did not say.

Answer as JSON only:
{
  "name": "<business name or null>",
  "language": "<ISO 639-1 code of the language the owner wrote in — this one is always answerable from their own words>",
  "audience": "<who it is for, in their words, or null>",
  "market": "<town, area or 'online', or null>",
  "brand_voice": "<how they want to sound, in their words, or null>",
  "services": ["<what people can buy or book>"],
  "topics": ["<the questions customers ask>"],
  "goals": ["<what the site should do for them>"],
  "competitors": ["<only businesses they named>"],
  "facts": ["<a short statement they made>"],
  "brief": "<three to six sentences in the owner's voice describing the business, for someone who will write their site>"
}`;

export type IntakeTurn = { reply: string; done: boolean };

/** The first thing the owner sees: the question that starts the conversation. */
export const FIRST_QUESTION =
  "Let's get your site right. In your own words, what's the business called and what do you do? Anything you tell me here goes on the site, so nothing you'd rather leave out.";

function parseJson<T>(text: string): T | null {
  const match = text.match(/\{[\s\S]*\}/)?.[0];
  if (!match) return null;
  try {
    return JSON.parse(match) as T;
  } catch {
    return null;
  }
}

/**
 * One answer in, one reply out. A model failure is not the owner's problem: they get the next
 * unanswered question in plain words, and the conversation goes on.
 */
export async function nextIntakeTurn(messages: IntakeMessage[], profile: BusinessProfile): Promise<IntakeTurn> {
  const answered = messages.filter((message) => message.role === "owner").length;
  const fallback: IntakeTurn = {
    reply: INTAKE_TOPICS[Math.min(answered, INTAKE_TOPICS.length - 1)]!.ask.endsWith("?")
      ? INTAKE_TOPICS[Math.min(answered, INTAKE_TOPICS.length - 1)]!.ask
      : `Thank you. ${INTAKE_TOPICS[Math.min(answered, INTAKE_TOPICS.length - 1)]!.ask}?`,
    done: false,
  };
  try {
    const complete = await llmSession();
    const answer = await complete<{ content: string | null }>({
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: `The list to find out (skip what is already answered):\n${INTAKE_TOPICS.map((topic, index) => `${index + 1}. ${topic.ask}`).join("\n")}\n\nWhat the record already holds (from an earlier conversation, may be empty):\n${JSON.stringify({
            name: profile.name,
            audience: profile.audience,
            market: profile.market,
            brand_voice: profile.brand_voice,
            services: profile.services,
            topics: profile.topics,
            goals: profile.goals,
            facts: profile.facts,
            photos: profile.photos.length,
          })}\n\nThe conversation so far:\n${TRANSCRIPT(messages)}\n\nYour next message?`,
        },
      ],
      max_tokens: 1200,
    });
    const parsed = parseJson<IntakeTurn>((answer.message.content ?? "").trim());
    if (!parsed || typeof parsed.reply !== "string" || !parsed.reply.trim()) return fallback;
    return { reply: parsed.reply.trim().slice(0, 1200), done: Boolean(parsed.done) };
  } catch (error) {
    console.error("[intake] next turn failed", error);
    return fallback;
  }
}

export type ExtractedProfile = {
  name: string | null;
  language: string | null;
  audience: string | null;
  market: string | null;
  brand_voice: string | null;
  services: string[];
  topics: string[];
  goals: string[];
  competitors: string[];
  facts: string[];
  brief: string | null;
};

/**
 * What the record becomes, given what the model read and what the owner wrote.
 *
 * Two rules keep this honest. The owner's own words are always a sufficient brief, so a model that
 * returns nothing — or nothing useful — costs the owner nothing. And the brief is never empty, so
 * a record marked ready is always one a site can be built from.
 */
export function recordFrom(extracted: ExtractedProfile | null, said: string): {
  patch: Partial<ExtractedProfile>;
  brief: string;
} {
  const brief = (extracted?.brief ?? "").trim() || said.trim().slice(0, 4000);
  if (!extracted) return { patch: {}, brief };
  return {
    patch: {
      name: extracted.name,
      language: extracted.language,
      audience: extracted.audience,
      market: extracted.market,
      brand_voice: extracted.brand_voice,
      services: extracted.services,
      topics: extracted.topics,
      goals: extracted.goals,
      competitors: extracted.competitors,
      facts: extracted.facts,
    },
    brief,
  };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())) : [];
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * The record, read out of the conversation. Nothing is invented: a field the owner did not give
 * stays empty, and the caller keeps whatever it already had when this returns null.
 *
 * Twice, because the answer is long and a model that thinks for too long returns nothing at all
 * (the thinking comes out of `max_tokens`). The second try asks for the same record with less
 * prose, and the ceiling leaves room for both.
 */
export async function extractProfile(messages: IntakeMessage[]): Promise<ExtractedProfile | null> {
  for (const attempt of [0, 1]) {
    const extracted = await extractOnce(messages, attempt === 1);
    if (extracted) return extracted;
  }
  return null;
}

async function extractOnce(messages: IntakeMessage[], terse: boolean): Promise<ExtractedProfile | null> {
  try {
    const complete = await llmSession();
    const answer = await complete<{ content: string | null }>({
      messages: [
        { role: "system", content: terse ? `${EXTRACT_SYSTEM}\n\nKeep the brief to two sentences. JSON only.` : EXTRACT_SYSTEM },
        { role: "user", content: `The conversation:\n${TRANSCRIPT(messages)}` },
      ],
      max_tokens: 6000,
    });
    const content = (answer.message.content ?? "").trim();
    const parsed = parseJson<Record<string, unknown>>(content);
    if (!parsed) {
      console.error(
        `[intake] extraction returned no JSON (${content.length} chars, finish=${answer.finishReason ?? "?"}): ${content.slice(0, 200)}`,
      );
      return null;
    }
    return {
      name: text(parsed.name),
      language: text(parsed.language)?.slice(0, 16) ?? null,
      audience: text(parsed.audience),
      market: text(parsed.market),
      brand_voice: text(parsed.brand_voice),
      services: strings(parsed.services),
      topics: strings(parsed.topics),
      goals: strings(parsed.goals),
      competitors: strings(parsed.competitors),
      facts: strings(parsed.facts),
      brief: text(parsed.brief),
    };
  } catch (error) {
    console.error("[intake] extraction failed", error);
    return null;
  }
}
