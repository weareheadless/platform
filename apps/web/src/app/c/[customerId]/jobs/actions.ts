"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  approveContentJobArtifact,
  claimManualOccurrence,
  ContentJobError,
  contentJobQueue,
  dispatchContentJob,
  readContentJobRunForCustomer,
  rescheduleContentJob,
  resumeGenerationObservation,
  retryContentJobDelivery,
  setContentJobState,
} from "@/lib/content-jobs";

const jobPath = (customerId: string, jobId: string) => `/c/${customerId}/jobs/${jobId}`;

/**
 * Run now claims one occurrence and returns at once. The work is queued; the page links to the
 * job, which reads the execution. A second click while it runs finds the active execution, so
 * it never starts a parallel generation.
 */
export async function runContentJobNowAction(customerId: string, jobId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const claimed = await claimManualOccurrence(database, customerId, jobId);
  if (!claimed) redirect(`/c/${customerId}/jobs`);
  if (claimed.created) {
    await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue());
  }
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobPath(customerId, jobId));
}

export async function pauseContentJobAction(customerId: string, jobId: string): Promise<void> {
  await requireAccess(customerId);
  await setContentJobState(await db(), customerId, jobId, "paused");
  revalidatePath(jobPath(customerId, jobId));
  revalidatePath(`/c/${customerId}/jobs`);
  redirect(jobPath(customerId, jobId));
}

export async function resumeContentJobAction(customerId: string, jobId: string): Promise<void> {
  await requireAccess(customerId);
  await setContentJobState(await db(), customerId, jobId, "active");
  revalidatePath(jobPath(customerId, jobId));
  revalidatePath(`/c/${customerId}/jobs`);
  redirect(jobPath(customerId, jobId));
}

/**
 * Turn one schedule on or off from the list, without opening the job.
 *
 * The list may be an operator view (`customerId === "all"`), so the job's own customer is bound
 * separately: the state change is always scoped to the owner of the job, and the page you came
 * from is not. Pausing stops future slots; an execution already running is never cancelled here.
 */
export async function toggleContentJobScheduleAction(
  listCustomerId: string,
  ownerId: string,
  jobId: string,
  desired: "active" | "paused",
): Promise<void> {
  await requireAccess(listCustomerId);
  if (desired !== "active" && desired !== "paused") redirect(`/c/${listCustomerId}/jobs?view=schedules`);
  await setContentJobState(await db(), ownerId, jobId, desired);
  revalidatePath(`/c/${listCustomerId}/jobs`);
  revalidatePath(jobPath(ownerId, jobId));
  redirect(`/c/${listCustomerId}/jobs?view=schedules`);
}

/**
 * Save a cadence from the Schedules view.
 *
 * The list may be an operator view, so the job's own customer is what the write binds; the page
 * you came from is not. The expression is checked by the same function the sweep uses, so a
 * cadence that previews is the cadence that runs. Saving resumes the job (a schedule edit
 * schedules the next future slot; a slot missed while paused is not replayed).
 */
export async function rescheduleContentJobAction(
  listCustomerId: string,
  ownerId: string,
  jobId: string,
  page: number,
  formData: FormData,
): Promise<void> {
  await requireAccess(listCustomerId);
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
    redirect(`/c/${listCustomerId}/jobs?${back.toString()}`);
  }
  revalidatePath(`/c/${listCustomerId}/jobs`);
  revalidatePath(jobPath(ownerId, jobId));
  back.set("saved", "1");
  redirect(`/c/${listCustomerId}/jobs?${back.toString()}`);
}

/**
 * Approval binds the artifact hash. Delivery then continues on the same execution; it does not
 * generate again, and a changed artifact invalidates the approval.
 */
export async function approveContentJobArtifactAction(customerId: string, jobId: string, runId: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const approved = await approveContentJobArtifact(database, customerId, jobId, runId, session.sub);
  if ("error" in approved) {
    redirect(`${jobPath(customerId, jobId)}?approval=${encodeURIComponent(approved.error)}`);
  }
  await dispatchContentJob(database, approved.run, approved.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobPath(customerId, jobId));
}

/** Check a delivery whose receipt could not be read. The same operation key means no second entry. */
export async function reconcileContentJobDeliveryAction(customerId: string, jobId: string, runId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const retried = await retryContentJobDelivery(database, customerId, jobId, runId);
  if ("error" in retried) redirect(`${jobPath(customerId, jobId)}?approval=${encodeURIComponent(retried.error)}`);
  await dispatchContentJob(database, retried.run, retried.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobPath(customerId, jobId));
}

/**
 * A generation that outlived its execution is still being written in Editorial. The honest
 * continuation is to keep observing the post that exists, so the page offers this instead of a
 * second "Run now" that would pay for the same article twice.
 */
export async function keepWaitingOnEditorialAction(customerId: string, jobId: string, runId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const run = await readContentJobRunForCustomer(database, customerId, jobId, runId);
  const resumed = run ? await resumeGenerationObservation(database, run.id) : null;
  if (!resumed) redirect(`${jobPath(customerId, jobId)}?waiting=not_possible`);
  await dispatchContentJob(database, resumed.run, resumed.leaseOwner, await contentJobQueue());
  revalidatePath(jobPath(customerId, jobId));
  redirect(jobPath(customerId, jobId));
}
