"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import type { D1Database } from "@/lib/d1";
import {
  approveContentJobArtifact,
  claimManualOccurrence,
  ContentJobError,
  contentJobQueue,
  createContentJob,
  dispatchContentJob,
  normalizeSchedule,
  readContentJobRunForCustomer,
  rescheduleContentJob,
  resumeGenerationObservation,
  retryContentJobDelivery,
  setContentJobState,
  validateLocales,
} from "@/lib/content-jobs";

import { withMarketingReturn } from "../marketing-return-context";

const jobPath = (customerId: string, jobId: string) => `/c/${customerId}/jobs/${jobId}`;

function jobReturnHref(href: string, customerId: string, formData?: FormData, ownerId = customerId): string {
  if (!customerId || customerId === "all" || customerId !== ownerId) return href;
  // These are navigation values, not job inputs; leave validation to the destination.
  const values = formData?.getAll("marketingSite").filter((value): value is string => typeof value === "string") ?? [];
  return withMarketingReturn(href, values);
}

type WeeklyDraftOutcome = { jobId: string } | { error: string };

/** Double-submit protection for the short window between two clicks on the same form. */
const WEEKLY_DRAFT_DUPLICATE_WINDOW_MS = 60_000;
const pendingWeeklyDrafts = new Map<string, Promise<WeeklyDraftOutcome>>();
const recentWeeklyDrafts = new WeakMap<object, Map<string, { jobId: string; at: number }>>();

function rememberedWeeklyDraft(database: D1Database, key: string, nowMs: number): string | null {
  const entries = recentWeeklyDrafts.get(database);
  if (!entries) return null;
  for (const [entryKey, entry] of entries) {
    if (nowMs - entry.at > WEEKLY_DRAFT_DUPLICATE_WINDOW_MS) entries.delete(entryKey);
  }
  return entries.get(key)?.jobId ?? null;
}

function rememberWeeklyDraft(database: D1Database, key: string, jobId: string, nowMs: number): void {
  const entries = recentWeeklyDrafts.get(database) ?? new Map<string, { jobId: string; at: number }>();
  entries.set(key, { jobId, at: nowMs });
  recentWeeklyDrafts.set(database, entries);
}

function weekdayNumber(value: unknown): number | null {
  const raw = String(value ?? "").trim().toLowerCase();
  if (/^[0-6]$/.test(raw)) return Number(raw);
  if (raw === "7") return 0;
  const names: Record<string, number> = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
  };
  return Object.prototype.hasOwnProperty.call(names, raw) ? names[raw]! : null;
}

function weeklyCron(dayRaw: unknown, timeRaw: unknown, timezoneRaw: unknown): { cron: string; timezone: string } {
  const day = weekdayNumber(dayRaw);
  if (day === null) throw new ContentJobError("invalid_schedule", "Choose a day of the week.");
  const time = String(timeRaw ?? "").trim();
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time);
  if (!match) throw new ContentJobError("invalid_schedule", "Enter a time as HH:MM.");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new ContentJobError("invalid_schedule", "Enter a time between 00:00 and 23:59.");
  return { cron: `${minute} ${hour} * * ${day}`, timezone: String(timezoneRaw ?? "").trim() };
}

function weeklyLocales(formData: FormData): string[] {
  const values = formData
    .getAll("locales")
    .flatMap((value) => String(value).split(/[,\s]+/))
    .map((value) => value.trim())
    .filter(Boolean);
  return validateLocales(values.length ? values : ["en"]);
}

/**
 * Create a weekly article draft schedule from the customer's Jobs > Schedules view.
 *
 * This is a concrete customer action: the fleet view (`all`) has no single owner to record the
 * job under and never shows the form. The job is draft-only and has no destination, so creating
 * it records the schedule and returns; it neither claims an occurrence nor enqueues a run now.
 * The schedule is normalized by the same calculation the due sweep uses, so the preview and the
 * saved cadence cannot disagree.
 */
export async function createWeeklyArticleDraftAction(customerId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  if (!customerId || customerId === "all") redirect(`/c/${customerId}/jobs?view=schedules`);

  const raw = {
    day: String(formData.get("day") ?? "").trim(),
    time: String(formData.get("time") ?? "").trim(),
    timezone: String(formData.get("timezone") ?? "").trim(),
    locales: String(formData.get("locales") ?? "").trim(),
    instruction: String(formData.get("instruction") ?? ""),
  };
  const back = new URLSearchParams({ view: "schedules" });
  for (const [key, value] of Object.entries(raw)) if (value) back.set(key, value);

  let schedule: { kind: "recurring"; timezone: string; cron: string; onceAt: null };
  let locales: string[];
  let instruction: string;
  try {
    const cadence = weeklyCron(raw.day, raw.time, raw.timezone);
    const normalized = normalizeSchedule(
      { kind: "recurring", timezone: cadence.timezone, cron: cadence.cron, onceAt: null },
      Date.now(),
    ).schedule;
    if (!normalized.cron) throw new ContentJobError("invalid_schedule", "A weekly schedule needs a day and time.");
    schedule = { kind: "recurring", timezone: normalized.timezone, cron: normalized.cron, onceAt: null };
    locales = weeklyLocales(formData);
    instruction = raw.instruction.replace(/\s+/g, " ").trim();
    if (!instruction) throw new ContentJobError("invalid_instruction", "instruction is required");
  } catch (error) {
    back.set("error", error instanceof ContentJobError ? error.message : "The weekly schedule could not be read.");
    redirect(jobReturnHref(`/c/${customerId}/jobs?${back.toString()}`, customerId, formData));
  }

  const localesJson = JSON.stringify(locales);
  const duplicateKey = `${customerId}:${JSON.stringify([instruction, localesJson, schedule.cron, schedule.timezone])}`;

  const createOnce = async (): Promise<WeeklyDraftOutcome> => {
    const nowMs = Date.now();
    const database = await db();
    const remembered = rememberedWeeklyDraft(database, duplicateKey, nowMs);
    if (remembered) return { jobId: remembered };
    const since = new Date(nowMs - WEEKLY_DRAFT_DUPLICATE_WINDOW_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
    let recent: { id: string } | null = null;
    if (database && typeof database.prepare === "function") {
      recent = await database
        .prepare(
          `SELECT id FROM content_jobs
            WHERE customer_id = ?1 AND content_kind = 'article' AND destination_ref = ''
              AND delivery = 'draft' AND schedule_kind = 'recurring'
              AND instruction = ?2 AND locales_json = ?3 AND cron = ?4 AND timezone = ?5
              AND subject IS NULL AND created_at >= ?6
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .bind(customerId, instruction, localesJson, schedule.cron, schedule.timezone, since)
        .first<{ id: string }>();
    }
    if (recent?.id) {
      rememberWeeklyDraft(database, duplicateKey, recent.id, nowMs);
      return { jobId: recent.id };
    }
    try {
      const job = await createContentJob(database, {
        customerId,
        contentKind: "article",
        instruction,
        subject: null,
        locales,
        destinationRef: "",
        target: null,
        schedule,
        delivery: "draft",
        createdBy: session.sub,
      });
      rememberWeeklyDraft(database, duplicateKey, job.id, nowMs);
      return { jobId: job.id };
    } catch (error) {
      if (error instanceof ContentJobError) return { error: error.message };
      throw error;
    }
  };

  let outcome: WeeklyDraftOutcome;
  const alreadyCreating = pendingWeeklyDrafts.get(duplicateKey);
  if (alreadyCreating) {
    outcome = await alreadyCreating;
  } else {
    const creation = createOnce();
    pendingWeeklyDrafts.set(duplicateKey, creation);
    try {
      outcome = await creation;
    } finally {
      pendingWeeklyDrafts.delete(duplicateKey);
    }
  }

  if ("error" in outcome) {
    back.set("error", outcome.error);
    redirect(jobReturnHref(`/c/${customerId}/jobs?${back.toString()}`, customerId, formData));
  }

  revalidatePath(`/c/${customerId}/jobs`);
  revalidatePath(jobPath(customerId, outcome.jobId));
  redirect(jobReturnHref(`/c/${customerId}/jobs?view=schedules&saved=1&job=${encodeURIComponent(outcome.jobId)}`, customerId, formData));
}

/**
 * Run now claims one occurrence and returns at once. The work is queued; the page links to the
 * job, which reads the execution. A second click while it runs finds the active execution, so
 * it never starts a parallel generation.
 */
export async function runContentJobNowAction(customerId: string, jobId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const claimed = await claimManualOccurrence(database, customerId, jobId);
  if (!claimed) redirect(jobReturnHref(`/c/${customerId}/jobs`, customerId, formData));
  if (claimed.created) {
    await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue());
  }
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}

export async function pauseContentJobAction(customerId: string, jobId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  await setContentJobState(await db(), customerId, jobId, "paused");
  revalidatePath(jobPath(customerId, jobId));
  revalidatePath(`/c/${customerId}/jobs`);
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}

export async function resumeContentJobAction(customerId: string, jobId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  await setContentJobState(await db(), customerId, jobId, "active");
  revalidatePath(jobPath(customerId, jobId));
  revalidatePath(`/c/${customerId}/jobs`);
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}

/**
 * Turn one schedule on or off from the list, without opening the job.
 *
 * The list may be an operator view (`customerId === "all"`), so the job's own customer is bound
 * separately: the state change is always scoped to the owner of the job, and the page you came
 * from is not. Both ids pass the one access check, so a caller cannot name their own list and
 * another owner's job. Pausing stops future slots; an execution already running is never
 * cancelled here.
 */
export async function toggleContentJobScheduleAction(
  listCustomerId: string,
  ownerId: string,
  jobId: string,
  desired: "active" | "paused",
  formData?: FormData,
): Promise<void> {
  await requireAccess(listCustomerId);
  await requireAccess(ownerId);
  const back = jobReturnHref(`/c/${listCustomerId}/jobs?view=schedules`, listCustomerId, formData, ownerId);
  if (!ownerId || ownerId === "all") redirect(back);
  if (desired !== "active" && desired !== "paused") redirect(back);
  await setContentJobState(await db(), ownerId, jobId, desired);
  revalidatePath(`/c/${listCustomerId}/jobs`);
  revalidatePath(jobPath(ownerId, jobId));
  redirect(back);
}

/**
 * Save a cadence from the Schedules view.
 *
 * The list may be an operator view, so the job's own customer is what the write binds; the page
 * you came from is not. Both ids pass the one access check. The expression is checked by the
 * same function the sweep uses, so a cadence that previews is the cadence that runs. Saving
 * resumes the job (a schedule edit schedules the next future slot; a slot missed while paused
 * is not replayed).
 */
export async function rescheduleContentJobAction(
  listCustomerId: string,
  ownerId: string,
  jobId: string,
  page: number,
  formData: FormData,
): Promise<void> {
  await requireAccess(listCustomerId);
  await requireAccess(ownerId);
  if (!ownerId || ownerId === "all") redirect(`/c/${listCustomerId}/jobs?view=schedules`);
  const cron = String(formData.get("cron") ?? "").trim();
  const timezone = String(formData.get("timezone") ?? "").trim();
  const back = new URLSearchParams({ view: "schedules", edit: jobId });
  if (page > 1) back.set("page", String(page));
  const database = await db();
  let failure: string | null = null;
  try {
    const updated = await rescheduleContentJob(database, ownerId, jobId, {
      schedule: { kind: "recurring", cron, timezone },
    });
    if (!updated) failure = "That job is no longer here.";
  } catch (error) {
    failure = error instanceof ContentJobError ? error.message : "The cadence could not be saved.";
  }
  if (failure) {
    back.set("cron", cron);
    back.set("timezone", timezone);
    back.set("error", failure);
    redirect(jobReturnHref(`/c/${listCustomerId}/jobs?${back.toString()}`, listCustomerId, formData, ownerId));
  }
  revalidatePath(`/c/${listCustomerId}/jobs`);
  revalidatePath(jobPath(ownerId, jobId));
  back.set("saved", "1");
  redirect(jobReturnHref(`/c/${listCustomerId}/jobs?${back.toString()}`, listCustomerId, formData, ownerId));
}

/**
 * Approval binds the artifact hash. Delivery then continues on the same execution; it does not
 * generate again, and a changed artifact invalidates the approval.
 */
export async function approveContentJobArtifactAction(customerId: string, jobId: string, runId: string, formData?: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const approved = await approveContentJobArtifact(database, customerId, jobId, runId, session.sub);
  if ("error" in approved) {
    redirect(jobReturnHref(`${jobPath(customerId, jobId)}?approval=${encodeURIComponent(approved.error)}`, customerId, formData));
  }
  await dispatchContentJob(database, approved.run, approved.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}

/** Check a delivery whose receipt could not be read. The same operation key means no second entry. */
export async function reconcileContentJobDeliveryAction(customerId: string, jobId: string, runId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const retried = await retryContentJobDelivery(database, customerId, jobId, runId);
  if ("error" in retried) redirect(jobReturnHref(`${jobPath(customerId, jobId)}?approval=${encodeURIComponent(retried.error)}`, customerId, formData));
  await dispatchContentJob(database, retried.run, retried.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}

/**
 * A generation that outlived its execution is still being written in Editorial. The honest
 * continuation is to keep observing the post that exists, so the page offers this instead of a
 * second "Run now" that would pay for the same article twice.
 */
export async function keepWaitingOnEditorialAction(customerId: string, jobId: string, runId: string, formData?: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const run = await readContentJobRunForCustomer(database, customerId, jobId, runId);
  const resumed = run ? await resumeGenerationObservation(database, run.id) : null;
  if (!resumed) redirect(jobReturnHref(`${jobPath(customerId, jobId)}?waiting=not_possible`, customerId, formData));
  await dispatchContentJob(database, resumed.run, resumed.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobReturnHref(jobPath(customerId, jobId), customerId, formData));
}
