/**
 * The line between editing a website and producing a content item.
 *
 * The assistant has always written page text directly, and it still does: a hero, an About page,
 * a service page or a paragraph on an existing article is a website edit, through the site's own
 * tools, with no Editorial call. Editorial is for an identifiable content item — a new article,
 * a collection entry, a social post, a newsletter — whether asked for once or on a schedule.
 *
 * The rule is about the requested operation, not the length of the text, whether the site has a
 * CMS, or whether the result will be public. It lives here as prose for the assistant and as a
 * table the tests can pin; the model still chooses its own tool.
 */
import type { D1Database } from "./d1";
import {
  createContentJob,
  claimManualOccurrence,
  dispatchContentJob,
  ContentJobError,
  type ContentJobSend,
  type ContentJob,
} from "./content-jobs";
import { CONTENT_KINDS } from "./content-destinations";

export const CONTENT_JOB_ROUTING_RULE = `

Two operations, two owners.
- Editing the website is the website path: write, rewrite or lay out page text directly with the site tools. It makes no Editorial call. "Rewrite the homepage", "build an About page", "apply these words" and "edit a paragraph on this article page" all stay here.
- Producing a content item is the content-job path: a new article (or a new edition of one), a collection entry, a social post or a newsletter. Use content_job_create for these, including when the owner asks for one every Monday. Immediate requests are queued for Editorial; scheduled requests wait for their schedule. Return the job link without waiting for the writer. It does not write copy here.
Do not route a page edit through content_job_create, and do not refuse a page edit because the request mentions a CMS or because the page will be public. If it is genuinely unclear whether the owner wants the page changed or a separate content item made, ask one short question.`;

export const ROUTING_EXAMPLES: { request: string; operation: "assistant" | "website" | "content-job" | "data" | "not-editorial" }[] = [
  { request: "Explain this month's analytics", operation: "assistant" },
  { request: "Rewrite the homepage", operation: "website" },
  { request: "Build a services page, including its text", operation: "website" },
  { request: "Use these exact words on the About page", operation: "website" },
  { request: "Edit a paragraph on an existing article page", operation: "website" },
  { request: "Write a new article about choosing a wedding cake", operation: "content-job" },
  { request: "Regenerate last week's article edition", operation: "content-job" },
  { request: "Generate a collection entry for this case study", operation: "content-job" },
  { request: "Redesign the collection's detail-page template", operation: "website" },
  { request: "Enter the new price in the product record", operation: "data" },
  { request: "Write Monday's social post", operation: "content-job" },
  { request: "Write a newsletter about the winter menu", operation: "content-job" },
  { request: "Produce an article every Monday", operation: "content-job" },
  { request: "Schedule an analytics sync every morning", operation: "not-editorial" },
];

/** The one tool that creates a content job. It records work; it never generates or publishes. */
export const CONTENT_JOB_TOOL = {
  type: "function" as const,
  function: {
    name: "content_job_create",
    description:
      "Create a content job for an identifiable content item: a new article (or a new edition of one), a collection entry, a social post or a newsletter. Immediate requests enqueue the first run; scheduled requests wait for their schedule. Never use it to edit a page's text or layout — those stay direct website edits with the site tools. Return the job link; do not wait for generation. It does not generate copy inline or publish anything.",
    parameters: {
      type: "object",
      properties: {
        contentKind: {
          type: "string",
          enum: [...CONTENT_KINDS],
          description: "article, collection_entry, social or newsletter",
        },
        instruction: { type: "string", description: "What the owner asked for, in their words, including the subject" },
        subject: { type: "string", description: "The topic or record this content is about, if the owner named one" },
        locales: { type: "array", items: { type: "string" }, description: "Language tags, such as en or es. Defaults to en." },
        destinationRef: {
          type: "string",
          description: "The connected destination reference the owner chose. Omit or send an empty string for an artifact-only draft with no CMS write.",
        },
        target: {
          type: "object",
          description: "An existing entry to update or the collection to write into",
          properties: {
            collection: { type: "string" },
            entryId: { type: "string", description: "An existing entry id, when refreshing it" },
            baseRevision: { type: "string", description: "The revision the owner saw, when refreshing an entry" },
          },
        },
        schedule: {
          type: "object",
          description: "Omit to queue the first run now. Supply once or recurring to wait for that schedule.",
          properties: {
            kind: { type: "string", enum: ["manual", "once", "recurring"] },
            timezone: { type: "string", description: "IANA timezone, such as Europe/Paris" },
            cron: { type: "string", description: "Five fields: minute hour day-of-month month day-of-week" },
            onceAt: { type: "string", description: "ISO instant for a once job" },
          },
        },
        delivery: {
          type: "string",
          enum: ["draft", "publish"],
          description: "draft (default) keeps the result unpublished; publish still needs owner approval",
        },
      },
      required: ["contentKind", "instruction"],
    },
  },
};

export type AgentContentJobResult = { job: ContentJob } | { error: string };

/** Chat only hands off durable work. It never calls the writer in the owner's request. */
export async function queueContentJobFromAgent(
  database: D1Database,
  customerId: string,
  author: string,
  args: Record<string, unknown>,
  send: ContentJobSend | null,
  nowMs: number = Date.now(),
): Promise<AgentContentJobResult & { dispatch?: "queued" | "failed" | "scheduled" }> {
  const created = await createContentJobFromAgent(database, customerId, author, args, null, nowMs);
  if ("error" in created) return created;
  if (created.job.schedule.kind !== "manual") return { ...created, dispatch: "scheduled" };
  const claimed = await claimManualOccurrence(database, customerId, created.job.id, { now: nowMs });
  if (!claimed) return { error: "The job was recorded, but its first execution could not be claimed." };
  const dispatch = await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", send, nowMs);
  return { ...created, dispatch };
}

/**
 * Validate and create a job from an assistant tool call. The same rules as the UI apply: a
 * malformed target, an unmapped destination, an invalid timezone or a request for another
 * tenant's mapping is refused here, before any record exists.
 */
export async function createContentJobFromAgent(
  database: D1Database,
  customerId: string,
  author: string,
  args: Record<string, unknown>,
  fallbackDestination: string | null,
  nowMs: number = Date.now(),
): Promise<AgentContentJobResult> {
  try {
    const schedule = args.schedule as Record<string, unknown> | undefined;
    const target = args.target as Record<string, unknown> | undefined;
    const job = await createContentJob(
      database,
      {
        customerId,
        contentKind: String(args.contentKind ?? "") as (typeof CONTENT_KINDS)[number],
        instruction: String(args.instruction ?? ""),
        subject: args.subject === undefined ? null : String(args.subject),
        locales: args.locales as string[] | undefined,
        destinationRef: String(args.destinationRef ?? fallbackDestination ?? ""),
        target: target
          ? {
              collection: target.collection === undefined ? null : String(target.collection),
              entryId: target.entryId === undefined ? null : String(target.entryId),
              baseRevision: target.baseRevision === undefined ? null : String(target.baseRevision),
            }
          : null,
        schedule: schedule
          ? {
              kind: String(schedule.kind ?? "manual") as "manual" | "once" | "recurring",
              timezone: schedule.timezone === undefined ? "UTC" : String(schedule.timezone),
              cron: schedule.cron === undefined ? null : String(schedule.cron),
              onceAt: schedule.onceAt === undefined ? null : String(schedule.onceAt),
            }
          : null,
        delivery: (args.delivery === "publish" ? "publish" : "draft") as "draft" | "publish",
        createdBy: author,
      },
      nowMs,
    );
    return { job };
  } catch (error) {
    if (error instanceof ContentJobError) return { error: error.message };
    console.error("[content-jobs] agent create", error);
    return { error: "the job could not be saved" };
  }
}
