"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { readBrief } from "@/lib/crawlseo";
import { claimManualOccurrence, contentJobQueue, ContentJobError, createContentJob, dispatchContentJob } from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { articleInstructionFor } from "@/lib/recommendation-instruction";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { withMarketingReturn } from "../marketing-return-context";

const ideaPath = (customerId: string, opportunityId: string) => `/c/${customerId}/opportunities/${opportunityId}`;
const jobPath = (customerId: string, jobId: string) => `/c/${customerId}/jobs/${jobId}`;

/**
 * Write the article a recommendation asks for, as a draft.
 *
 * The recommendation is the research: its title, its change and the searches behind it become the
 * instruction, and the job is the same job the Jobs screen makes — evidence, Editorial, ledger.
 * It has no destination on purpose. Publishing a page is a different decision from writing one,
 * so the draft lands in the account's content list and nothing reaches a site.
 */
export async function writeArticleAction(customerId: string, opportunityId: string, returnValues: string[] = []): Promise<void> {
  await requireAccess(customerId);
  const back = (href: string) => withMarketingReturn(href, returnValues);
  const database = await db();

  const projectRef = (await readCrawlseoRefs(database, customerId)).project;
  const project = projectRef ? { value: projectRef } : null;
  if (!project?.value) redirect(back(`${ideaPath(customerId, opportunityId)}?notice=no-project`));

  const brief = await readBrief(project.value, opportunityId).catch(() => null);
  if (!brief) redirect(back(`${ideaPath(customerId, opportunityId)}?notice=no-brief`));

  // What the owner asked for is the change; the recommendation's own words are the brief, so a
  // person reading the draft can tell which advice it was written from.
  const instruction = articleInstructionFor(brief);

  const profile = await readProfile(database, customerId);
  // The draft speaks the language the account's own brief is written in, when that is a tag the
  // job layer can validate; a free-text answer such as "Spanish" is not one, so it falls back.
  const spoken = profile?.language?.trim() ?? "";
  const locales = [/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/i.test(spoken) ? spoken : "en"];

  try {
    const job = await createContentJob(database, {
      customerId,
      contentKind: "article",
      instruction,
      subject: brief.title,
      locales,
      // No destination is the draft-only shape: the article is the product.
      destinationRef: "",
      target: null,
      schedule: null,
      delivery: "draft",
      createdBy: "recommendation",
    });
    const claimed = await claimManualOccurrence(database, customerId, job.id);
    if (claimed?.created) {
      await dispatchContentJob(database, claimed.run, claimed.run.leaseOwner ?? "", await contentJobQueue());
    }
    revalidatePath(`/c/${customerId}/jobs`);
    redirect(back(jobPath(customerId, job.id)));
  } catch (error) {
    if (error instanceof ContentJobError) {
      // A missing Editorial tenant mapping is a real answer, not a broken button: say which.
      redirect(back(`${ideaPath(customerId, opportunityId)}?write=unavailable&code=${encodeURIComponent(error.code)}`));
    }
    throw error;
  }
}
