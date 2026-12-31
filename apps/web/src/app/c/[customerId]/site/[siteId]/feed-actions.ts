"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { claimManualOccurrence, contentJobQueue, ContentJobError, createContentJob, dispatchContentJob } from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { findingInstructionFor, topicInstructionFor } from "@/lib/research-instruction";
import { isRating, saveRating } from "@/lib/ratings";
import { forwardRating, listResearchFindings, type ResearchFinding } from "@/lib/research";
import { readSiteForCustomer } from "@/lib/sites";
import { readBindings } from "@/lib/views";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { marketResearchSiteId } from "@/lib/market-research";

/**
 * The owner's judgement about a research finding, from the feed. It is stored first, so the
 * decision is never lost; CrawlSEO is told afterwards, best effort. A forward that fails is a
 * retry on the next rating, not a reason to refuse the tap.
 */
export async function rateFindingAction(customerId: string, siteId: string, findingId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const rating = String(formData.get("rating") ?? "");
  if (!isRating(rating)) return;
  const rawReason = formData.get("reason");
  const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim().slice(0, 500) : null;

  await saveRating(database, site.id, findingId, rating, reason);

  const researchSiteId = (await readCrawlseoRefs(database, customerId)).site(site.id);
  if (researchSiteId) await forwardRating(researchSiteId, findingId, rating, reason).catch(() => false);

  revalidatePath(`/c/${customerId}/site/${siteId}`);
  revalidatePath(`/c/${customerId}/feed`);
  revalidatePath(`/c/${customerId}/updates`);
}

/**
 * The market finding as CrawlSEO currently holds it: looked up by its exact id so a news item
 * beyond the first page is found, and a missing or failed read fails closed instead of falling
 * back to form fields or another item.
 */
async function marketFindingFor(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  findingId: string,
): Promise<{ finding: ResearchFinding; researchSiteId: string } | null> {
  if (!findingId) return null;
  const researchSiteId = await marketResearchSiteId(database, customerId);
  if (!researchSiteId) return null;
  const list = await listResearchFindings(researchSiteId, { market: true, id: findingId }).catch(() => null);
  if (!list || list.failed || list.notConfigured) return null;
  const finding = list.items.find((item) => item.id === findingId) ?? null;
  return finding ? { finding, researchSiteId } : null;
}

// --- Asking the writer for an article from what was researched ---------------------------

/** The finding as the app last read it: the writer's brief is built from the record, never the form. */
async function findingFor(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  findingId: string,
): Promise<ResearchFinding | null> {
  const exact = await marketFindingFor(database, customerId, findingId);
  return exact?.finding ?? null;
}

/**
 * Turn a finding into a draft.
 *
 * The same job the Jobs screen and a recommendation make: an article with no destination, because
 * writing a page is one decision and publishing it is another. The finding is read again by id so
 * the instruction is the record's own words, not hidden form fields an owner's browser could edit.
 */
export async function writeFindingAction(customerId: string, siteId: string, findingId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const unavailable = `/c/${customerId}/updates?write=unavailable&siteId=${encodeURIComponent(site.id)}`;
  const finding = await findingFor(database, customerId, findingId);
  if (!finding || finding.verification?.status === "contradicted") {
    redirect(unavailable);
  }

  const profile = await readProfile(database, customerId);
  const spoken = profile?.language?.trim() ?? "";
  const locales = [/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/i.test(spoken) ? spoken : "en"];

  try {
    const job = await createContentJob(database, {
      customerId,
      contentKind: "article",
      instruction: findingInstructionFor(finding),
      subject: finding.theme.slice(0, 300),
      locales,
      destinationRef: "",
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "research",
    });
    const claimed = await claimManualOccurrence(database, customerId, job.id);
    if (claimed?.created) {
      await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue());
    }
    revalidatePath(`/c/${customerId}/jobs`);
    redirect(`/c/${customerId}/jobs/${job.id}?marketingSite=${encodeURIComponent(site.id)}`);
  } catch (error) {
    if (error instanceof ContentJobError) {
      redirect(unavailable);
    }
    throw error;
  }
}

/** Save, dismiss or clear the owner's view of a market finding. */
export async function marketRatingAction(
  customerId: string,
  siteId: string,
  findingId: string,
  formData: FormData,
): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const requested = String(formData.get("rating") ?? "");
  if (requested !== "relevant" && requested !== "ignored" && requested !== "clear") return;

  // Only an item the account's own market research currently serves can be rated.
  const exact = await marketFindingFor(database, customerId, findingId);
  if (!exact) return;

  if (requested === "clear") {
    await database
      .prepare("DELETE FROM research_ratings WHERE site_id = ?1 AND finding_id = ?2")
      .bind(site.id, findingId)
      .run();
  } else {
    const rawReason = formData.get("reason");
    const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim().slice(0, 500) : null;
    await saveRating(database, site.id, findingId, requested, reason);
    await forwardRating(exact.researchSiteId, findingId, requested, reason).catch(() => false);
  }

  revalidatePath(`/c/${customerId}/updates`);
  revalidatePath(`/c/${customerId}/site/${siteId}`);
  revalidatePath(`/c/${customerId}/feed`);
}

/**
 * A topic the owner names themselves — a news story or a subject the research did not find.
 *
 * The words are the owner's, so they go into the instruction as given; the writer still works
 * from the business facts in the manifest and cites what it asserts.
 */
export async function writeTopicAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const raw = formData.get("topic");
  const topic = typeof raw === "string" ? raw.trim().slice(0, 300) : "";
  if (!topic) return;

  const profile = await readProfile(database, customerId);
  const spoken = profile?.language?.trim() ?? "";
  const locales = [/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/i.test(spoken) ? spoken : "en"];
  const instruction = topicInstructionFor(topic, profile?.audience ?? null);

  try {
    const job = await createContentJob(database, {
      customerId,
      contentKind: "article",
      instruction,
      subject: topic,
      locales,
      destinationRef: "",
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "research",
    });
    const claimed = await claimManualOccurrence(database, customerId, job.id);
    if (claimed?.created) {
      await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue());
    }
    revalidatePath(`/c/${customerId}/jobs`);
    redirect(`/c/${customerId}/jobs/${job.id}?marketingSite=${encodeURIComponent(site.id)}`);
  } catch (error) {
    if (error instanceof ContentJobError) {
      redirect(`/c/${customerId}/site/${siteId}?filter=research&write=unavailable&code=${encodeURIComponent(error.code)}`);
    }
    throw error;
  }
}
