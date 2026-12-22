import { notFound, redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { readChange } from "@/lib/change-view";
import { db } from "@/lib/db";
import { encodeRoute } from "@/lib/preview-route";
import { prepareReviewHost } from "@/lib/review-host";
import { readSiteAgent, startReviewBuild } from "@/lib/site-agent-api";
import {
  currentReviewForChange,
  linkedReview,
  type SiteReview,
} from "@/lib/site-reviews";
import { readSiteById } from "@/lib/sites";

const COMMIT_OR_TREE = /^[0-9a-f]{40}$/i;

/**
 * An old review/preview link, kept valid: redirect to the review's own host when its staged
 * build exists, or answer with plain status text while there is no build to show.
 *
 * The workspace owns publishing and approval; this page has no iframe, sketch, buttons or forms.
 */
export default async function PreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; proposalId: string }>;
  searchParams: Promise<{ r?: string; path?: string }>;
}) {
  const { customerId, proposalId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") notFound();

  const database = await db();
  let change = await readChange(database, proposalId);
  if (!change || change.customerId !== customerId) notFound();
  const site = await readSiteById(database, change.siteId);
  if (!site || site.customer_id !== customerId) notFound();

  const { r: askedReviewId, path: askedPath } = await searchParams;
  let storedReview: SiteReview | null = null;
  if (typeof askedReviewId === "string" && askedReviewId.trim()) {
    storedReview = await linkedReview(database, askedReviewId.trim(), {
      siteId: site.id,
      customerId,
      ...(change.kind === "code"
        ? { proposalId: change.id, identity: change.revision?.identity ?? null }
        : { changeId: change.id }),
    });
    if (!storedReview) notFound();
  } else if (change.kind === "code") {
    const current = await currentReviewForChange(database, site.id, {
      proposalId: change.id,
      identity: change.revision?.identity ?? null,
    }).catch(() => null);
    if (current) {
      storedReview = current;
      change = (await readChange(database, proposalId, current)) ?? change;
    }
  } else {
    const current = await currentReviewForChange(database, site.id, {
      changeId: change.id,
    }).catch(() => null);
    if (current) {
      storedReview = current;
      change = (await readChange(database, proposalId, current)) ?? change;
    }
  }

  const status = (message: string) => <main><p>{message}</p></main>;

  if (storedReview?.status === "superseded") {
    return status("This review has been replaced by a newer change. Reload the workspace to see what is waiting now.");
  }
  if (change.previewProblem) return status(change.previewProblem);
  if (storedReview?.status === "failed") {
    return status(`This preview could not be prepared${storedReview.error ? `: ${storedReview.error}` : "."} Ask for the change again and it will be drawn from what is there now.`);
  }
  if (!storedReview) return status("This preview has no staged build yet.");
  if (storedReview.status === "preparing") return status("This preview is still building.");

  const identity = change.kind === "code" ? (change.revision?.identity ?? null) : null;
  const sha = (change.stagedSha ?? "").trim().toLowerCase();
  const tree = (change.stagedTree ?? "").trim().toLowerCase();
  const hasBuild =
    change.kind === "code" &&
    Boolean(identity) &&
    change.stagedRevision === identity &&
    COMMIT_OR_TREE.test(sha) &&
    COMMIT_OR_TREE.test(tree) &&
    storedReview.status === "ready" &&
    storedReview.source?.identity === identity &&
    storedReview.source?.tree?.toLowerCase() === tree;
  if (!hasBuild) {
    return status(
      change.kind === "code"
        ? "This preview is still being prepared. The workspace will show the review there when its build is ready."
        : "This change has no source build to preview. Open the workspace to review it.",
    );
  }

  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (!agent) return status("The site's workspace is not configured, so this preview cannot be shown yet.");
  await startReviewBuild(database, site.id, { sha, tree }, { retry: false });
  const heldIdentity = `rev-${sha.slice(0, 12)}`;
  let host: string;
  try {
    host = await prepareReviewHost(storedReview.id, agent.workspaceId ?? site.id, heldIdentity);
  } catch {
    return status("The review's own host could not be created, so its staged build cannot be shown yet.");
  }
  const at =
    typeof askedPath === "string" && askedPath.startsWith("/") && !askedPath.startsWith("//")
      ? encodeRoute(askedPath)
      : "/";
  redirect(`https://${host}${at}`);
}
