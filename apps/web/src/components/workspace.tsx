import Link from "next/link";
import {
  buyDomainAction,
  checkDomainAction,
  connectDomainAction,
  deleteSiteAction,
  disconnectDomainAction,
  manageBillingAction,
  searchDomainAction,
  subscribeAction,
} from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { RefreshWhile } from "@/components/refresh-while";
import { planPrice } from "@/components/plan-note";
import { PublishProgress } from "@/components/publish-progress";
import { SiteFrame } from "@/components/site-frame";
import {
  WorkspaceStarting,
  type StartPhase,
} from "@/components/workspace-starting";
import { isWorking, WebmasterChat } from "@/components/webmaster-chat";
import {
  CopyTextButton,
  DeleteConfirmationForm,
  DisconnectDomainFlow,
  NativeSurface,
  SurfaceTrigger,
  WorkspaceSurfaces,
} from "@/components/workspace-surfaces";
import { WorkspaceToolbar } from "@/components/workspace-toolbar";
import { isPaying, type Subscription } from "@/lib/billing";
import {
  retryPublishAction,
  rollbackReleaseAction,
} from "@/app/c/[customerId]/preview/actions";
import { preparePreviewAction } from "@/lib/sandbox-actions";
import { PREPARING_PREVIEW_NOTICE } from "@/lib/change-view";
import { currentReviewForChange } from "@/lib/site-reviews";
import {
  activePublishOperationForSite,
  latestPublishOperationFor,
  latestPublishOperationForSite,
  latestPublishOperationForReview,
} from "@/lib/publish-operations";
import {
  latestRelease,
  previousRelease,
  rollbackTargetProblem,
} from "@/lib/site-release";
import { buildPublishProgress, progressNow } from "@/lib/publish-progress";
import { prepareReviewHost, prepareWorkingHost } from "@/lib/review-host";
import { isContainerPublishSite } from "@/lib/publish-grants";
import { stateNote } from "@/lib/preview-revision";
import {
  readSandbox,
  readSiteAgent,
  startReviewBuild,
} from "@/lib/site-agent-api";
import { readProposal } from "@/lib/code-proposals";
import { readReview } from "@/lib/site-reviews";
import { lastChange } from "@/lib/site-history";
import { latestReview, reviewPress } from "@/lib/site-review";
import { retryableFailedPublish } from "@/lib/site-press";
import { undoHistoryAction } from "@/app/c/[customerId]/site/[siteId]/history/actions";
import { db } from "@/lib/db";
import { readDomainPurchase, readOwnedDomain } from "@/lib/domain-purchase";
import { refreshSiteDomain } from "@/lib/domain";
import type { PublishEvent } from "@/lib/site-publish";
import type { SiteRow } from "@/lib/sites";
import type { StoredMessage } from "@/lib/webmaster";
import type { DomainCheck } from "@platform/sites";

const date = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";
const domainPrice = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: currency.toUpperCase(),
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
};

/**
 * The one screen a customer works in: the live site and conversation share a task-oriented
 * workspace. The site is online and free to change; the plan is for using their own domain.
 */
export async function Workspace({
  customerId,
  site,
  messages,
  publishes,
  subscription,
  notice,
  refused,
  domainOpen,
  domainError,
  domainSearch,
  domainResults,
  deleteNotice,
}: {
  customerId: string;
  site: SiteRow;
  messages: StoredMessage[];
  publishes: PublishEvent[];
  subscription: Subscription | null;
  notice?: "done" | "cancelled";
  refused?: string | null;
  domainOpen?: boolean;
  domainError?: string;
  domainSearch?: string | null;
  domainResults?: DomainCheck[] | null;
  deleteNotice?: "plan" | "name";
}) {
  const paying = isPaying(subscription);
  const price = paying ? null : await planPrice().catch(() => null);
  const working = isWorking(site, messages);
  /* The live site's own generation, not the conversation's: a new message is not a new site. The
     frame reloads when the site it shows actually changed (a publish), never on chat progress. */
  const database = await db();
  /* The workspace that answers this chat, and how it says it is doing. Read on the load so the
     line above the composer is right before the first message; a workspace that says nothing
     leaves no line, which is what lets this ship before the coordinator states the field. */
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  const sandbox = agent ? await readSandbox(agent).catch(() => null) : null;
  const live = site.code_repo
    ? await latestRelease(database, site.id).catch(() => null)
    : null;
  const lastVerifiedLive =
    live?.state === "succeeded"
      ? live
      : site.code_repo
        ? await previousRelease(database, site.id, live).catch(() => null)
        : null;
  const latest = await latestReview(database, site.id).catch(() => null);
  /* The operation, not whichever review is newest, owns the frame while publishing. */
  const activeOperation = await activePublishOperationForSite(
    database,
    site.id,
  ).catch(() => null);
  const activeReview =
    activeOperation?.kind === "publish" &&
    activeOperation.reviewId &&
    activeOperation.proposalId &&
    activeOperation.siteId === site.id &&
    activeOperation.customerId === customerId
      ? await readReview(database, activeOperation.reviewId).catch(() => null)
      : null;
  const activeProposal =
    activeOperation?.kind === "publish" &&
    activeOperation.proposalId &&
    activeOperation.siteId === site.id &&
    activeOperation.customerId === customerId
      ? await readProposal(database, activeOperation.proposalId).catch(() => null)
      : null;
  const lastOperation = activeOperation
    ? activeOperation
    : await latestPublishOperationForSite(database, site.id).catch(() => null);
  const lastOperationProposal =
    lastOperation?.status === "failed" || lastOperation?.status === "partial"
      ? lastOperation.proposalId
        ? await readProposal(database, lastOperation.proposalId).catch(() => null)
        : null
      : null;
  const failedLinkedReview =
    lastOperation &&
    lastOperation.status !== "queued" &&
    lastOperation.status !== "running" &&
    lastOperation.status !== "succeeded" &&
    lastOperation.reviewId &&
    lastOperation.proposalId &&
    lastOperation.siteId === site.id &&
    lastOperation.customerId === customerId
      ? await readReview(database, lastOperation.reviewId).catch(() => null)
      : null;
  const verifiedFailedReview =
    failedLinkedReview &&
    lastOperationProposal &&
    lastOperation?.kind === "publish" &&
    failedLinkedReview.status === "failed" &&
    !(
      latest &&
      latest.id !== lastOperationProposal.id &&
      latest.created_at >= lastOperationProposal.created_at
    ) &&
    !(
      live?.state === "succeeded" &&
      (live.finishedAt ?? live.createdAt) >=
        (lastOperation?.finishedAt ?? lastOperation?.createdAt ?? "")
    ) &&
    failedLinkedReview.site_id === site.id &&
    failedLinkedReview.customer_id === customerId &&
    failedLinkedReview.proposal_id === lastOperation?.proposalId &&
    lastOperationProposal.site_id === site.id &&
    lastOperationProposal.customer_id === customerId &&
    failedLinkedReview.source?.identity ===
      (lastOperationProposal.revision?.identity ?? null)
      ? failedLinkedReview
      : null;
  const activeLinkedReview =
    activeReview &&
    activeProposal &&
    activeReview.site_id === site.id &&
    activeReview.customer_id === customerId &&
    activeReview.proposal_id === activeOperation?.proposalId &&
    activeProposal.site_id === site.id &&
    activeProposal.customer_id === customerId &&
    activeProposal.id === activeOperation?.proposalId &&
    activeReview.source?.identity ===
      (activeProposal.revision?.identity ?? null) &&
    activeReview.status !== "superseded"
      ? activeReview
      : null;
  const liveSucceededForOperation = Boolean(
    live?.state === "succeeded" &&
      activeOperation &&
      (activeOperation.releaseId
        ? activeOperation.releaseId === live.id
        : activeOperation.proposalId === live.proposalId),
  );
  const activeCodePublish = Boolean(
    activeOperation?.kind === "publish" && activeOperation.proposalId,
  );
  const version =
    live?.state === "succeeded" &&
    (!activeOperation || liveSucceededForOperation)
      ? live.id
      : !activeOperation && lastVerifiedLive
        ? lastVerifiedLive.id
      : publishes[0]?.id ?? "0";
  /* One review per site, chosen once. A source change and a content change live in different
     tables, and reading them separately is what once let the window draw one while the press
     published another — or a change belonging to a different site under the same customer. A
     proposal whose release has already succeeded is finished, whatever its row still says: the
     editor shows the live site and the publish confirmation, not a preview gate. */
  const activeChosen =
    activeLinkedReview && activeProposal && !liveSucceededForOperation
      ? {
          kind: "code" as const,
          id: activeProposal.id,
          message: activeReview?.message ?? "",
          proposal: activeProposal,
          created_at: activeProposal.created_at,
          drawable: Boolean(activeProposal.revision || activeProposal.preview),
        }
      : null;
  const failedChosen =
    verifiedFailedReview && lastOperationProposal
      ? {
            kind: "code" as const,
            id: lastOperationProposal.id,
            message: verifiedFailedReview.message,
            proposal: lastOperationProposal,
            created_at: lastOperationProposal.created_at,
            drawable: Boolean(lastOperationProposal.revision || lastOperationProposal.preview),
          }
      : null;
  const fallbackReview =
    !activeCodePublish &&
    latest &&
    !(
      latest.kind === "code" &&
      live?.state === "succeeded" &&
      live.proposalId === latest.id
    )
      ? latest
      : null;
  const chosen = activeChosen ?? failedChosen ?? fallbackReview;
  /* The content half of the review this window draws: the digest stored with that review record.
     It is public (it names bytes the review renders, not a credential) and it is in the frame URL
     and the iframe's key, so content that changed under an unchanged source identity gets its own
     document instead of the previous one from a browser cache. Read from the dashboard's own
     review row, never from the workspace. */
  const storedReview =
    activeLinkedReview ??
    verifiedFailedReview ??
    (chosen?.kind === "code"
      ? await currentReviewForChange(database, site.id, {
          proposalId: chosen.id,
          identity: chosen.proposal.revision?.identity ?? null,
        }).catch(() => null)
      : null);
  const operation = storedReview
    ? await latestPublishOperationForReview(database, storedReview.id).catch(
        () => null,
      )
    : activeOperation ?? (chosen
      ? await latestPublishOperationFor(database, {
          proposalId: chosen.id,
        }).catch(() => null)
      : lastOperation);
  const publishFailed = Boolean(
    storedReview?.status === "failed" &&
    operation &&
    (operation.status === "failed" || operation.status === "partial"),
  );
  /* A rollback operation has no review or proposal link, so the site's active operation is what
     keeps the toolbar refreshing until it finishes. */
  /* A failed publish whose unfinished steps can still be retried is offered here, once: the
     site's latest publish operation, unless a newer release already succeeded. */
  const retryable = await retryableFailedPublish(database, site.id).catch(
    () => null,
  );
  /* A stored review a newer freeze replaced is not shown as the site's current review: its window
     would be rejected by the frame with 409 and its press publishes nothing. Treat it as no active
     review (the live site stays) instead. A legacy change with no stored review row is unchanged. */
  const failedWithVerifiedLive =
    publishFailed && Boolean(lastVerifiedLive);
  const review =
    storedReview?.status === "superseded" || failedWithVerifiedLive
      ? null
      : chosen;
  const waitingForRevision =
    review?.kind === "code" &&
    review.proposal.status === "proposed" &&
    !(
      storedReview &&
      (storedReview.status === "failed" || storedReview.status === "ready")
    ) &&
    (review.proposal.revision?.state === "preparing" ||
      storedReview?.status === "preparing");
  const approvalProblem = waitingForRevision ? PREPARING_PREVIEW_NOTICE : null;
  const previewProblem = waitingForRevision ? PREPARING_PREVIEW_NOTICE : null;
  const operationBusy = Boolean(
    activeOperation ||
    (operation &&
      (operation.status === "queued" || operation.status === "running")),
  );
  const operationStopped = Boolean(
    operation &&
    (operation.status === "failed" || operation.status === "partial"),
  );
  const operationNotice = operationBusy
    ? "Publishing now. The result will land here and in the conversation when it finishes."
    : operationStopped && operation?.error
      ? operation.error
      : null;
  const displayProblem = previewProblem ?? approvalProblem ?? operationNotice;
  const containerPublish = agent
    ? await isContainerPublishSite(database, site).catch(() => false)
    : false;
  const progressView = buildPublishProgress({
    containerPublish,
    release: live,
    operation,
    activeOperation,
    siteUrl: site.url ?? "",
  });
  const progress = progressView ? (
    <PublishProgress view={progressView} now={progressNow()} />
  ) : null;
  const frameReviewId =
    review &&
    storedReview &&
    storedReview.status !== "superseded" &&
    (storedReview.status !== "failed" || publishFailed)
      ? storedReview.id
      : null;
  const revision = review?.kind === "code" ? review.proposal.revision : null;
  const previewNote = stateNote(revision);
  /* The design window is the site's own dev server on its working copy, served from the site's
     own working host so root-relative assets resolve on that host with no rewriting. A staged held
     code review takes over this frame on its own host. */
  const tenantId = agent?.workspaceId ?? site.id;
  /* Only a current, ready, staged code review is eligible for its isolated review host. */
  let stagedReview: { heldIdentity: string; sha: string; tree: string } | null =
    null;
  if (
    review?.kind === "code" &&
    (storedReview?.status === "ready" ||
      (operationBusy && storedReview?.status === "publishing")) &&
    agent
  ) {
    const staged = review.proposal.staged;
    const identity = review.proposal.revision?.identity ?? null;
    const stagedSha = (staged?.sha ?? "").trim().toLowerCase();
    const stagedTree = (staged?.tree ?? "").trim().toLowerCase();
    const revisionTree = (review.proposal.revision?.tree ?? "")
      .trim()
      .toLowerCase();
    if (
      staged &&
      identity &&
      staged.revision === identity &&
      storedReview.source?.identity === identity &&
      storedReview.source?.tree?.trim().toLowerCase() === stagedTree &&
      /^[0-9a-f]{40}$/.test(stagedSha) &&
      /^[0-9a-f]{40}$/.test(stagedTree) &&
      (!revisionTree || revisionTree === stagedTree)
    ) {
      stagedReview = {
        heldIdentity: `rev-${stagedSha.slice(0, 12)}`,
        sha: staged.sha,
        tree: staged.tree,
      };
    }
  }
  let reviewHost: string | null = null;
  if (stagedReview && storedReview) {
    await startReviewBuild(
      database,
      site.id,
      { sha: stagedReview.sha, tree: stagedReview.tree },
      { retry: false },
    );
    reviewHost = await prepareReviewHost(
      storedReview.id,
      tenantId,
      stagedReview.heldIdentity,
    ).catch((error) => {
      console.error(
        `[workspace] could not prepare a review host for ${storedReview.id}`,
        error,
      );
      return null;
    });
  }
  let workingHost: string | null = null;
  const showLiveSite = Boolean(
    lastVerifiedLive &&
    (!activeOperation || liveSucceededForOperation) &&
    !review,
  );
  if (
    agent &&
    !stagedReview &&
    !showLiveSite &&
    !publishFailed &&
    !(operationBusy && activeCodePublish && !showLiveSite)
  ) {
    workingHost = await prepareWorkingHost(site.id, tenantId).catch((error) => {
      console.error(
        `[workspace] could not prepare a working host for ${site.id}`,
        error,
      );
      return null;
    });
  }
  const preview =
    reviewHost && storedReview && stagedReview
      ? {
          kind: "change" as const,
          revision: `review:${storedReview.id}:${stagedReview.heldIdentity}`,
          preparedRevision: stagedReview.heldIdentity,
          src: `https://${reviewHost}`,
          label: `${site.url.replace(/^https?:\/\//, "")}`,
        }
      : workingHost
        ? {
            kind: "working" as const,
            /* A new change or a publish is a new document; a re-minted token or a chat step is not. */
            revision: review
              ? `working:${review.id}:${review.created_at}`
              : `working:${site.id}:${version}`,
            preparedRevision: null,
            src: `https://${workingHost}`,
            label: `${site.url.replace(/^https?:\/\//, "")}`,
          }
        : null;
  /* The review host link and frame share the exact staged host; a mint failure is explicit, never
     silently replaced by a working copy or the live demo. */
  const reviewPath =
    review &&
    !publishFailed &&
    !(operationBusy && activeCodePublish && !stagedReview)
    ? reviewHost
      ? `https://${reviewHost}/`
      : stagedReview
        ? null
        : `/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(review.id)}${
            storedReview && storedReview.status === "ready"
              ? `?r=${encodeURIComponent(storedReview.id)}`
              : ""
          }`
    : null;
  /* The press, beside the window it belongs to: the same review the frame and the "Open preview"
     link were built from, bound to the exact stored review, so what is offered is exactly what is
     on screen. Nothing here publishes on its own; each button is a form that runs only when it is
     pressed. */
  /* The press carries the current ready review's id, never a failed or superseded one, so every
     stage, publish and approve form names the exact review it is showing. */
  const pressReviewId =
    review && storedReview?.status === "ready" ? storedReview.id : null;
  const press =
    approvalProblem ||
    previewProblem ||
    operationBusy ||
    operationStopped ||
    storedReview?.status === "publishing"
      ? null
      : reviewPress(review, pressReviewId);
  const previous =
    live?.state === "succeeded" && !activeOperation
      ? await previousRelease(database, site.id, live).catch(() => null)
      : null;
  /* Offer a rollback only for a verified earlier release on this site's provider path, and never
     while another publish is active or a rollback is already being built. */
  const back =
    previous && !rollbackTargetProblem(site, previous) ? previous : null;
  /* The design window is always a preview; rollback sits beside it, with the history behind it.
     The most recent change is offered as one click, whichever turn made it. */
  const last =
    site.provider !== "emdash"
      ? await lastChange(database, site.id).catch(() => null)
      : null;
  /* What the window has to say before it can show the site: the workspace itself waking. A
     review build is never prepared from this window; it is built at stage time and shown on its
     own page. */
  const startPhase: StartPhase | null = showLiveSite || (stagedReview && reviewHost)
    ? null
    : sandbox?.state === "failed"
      ? "failed"
      : sandbox && (sandbox.state === "absent" || sandbox.state === "starting")
        ? "workspace"
        : null;
  const placeholder = startPhase ? (
    <WorkspaceStarting
      phase={startPhase}
      cold={!sandbox?.warm}
      prepare={preparePreviewAction.bind(null, customerId, site.id)}
      preview={review?.message ?? null}
    />
  ) : null;
  const framePlaceholder =
    showLiveSite ? null : publishFailed && !stagedReview ? (
      <p className="notice" role="status">
        {retryable
          ? "This publish failed. Its staged review preview is unavailable; use the retry action to try the unfinished steps again."
          : "This publish failed. Its staged review preview is unavailable."}
      </p>
    ) : operationBusy && activeCodePublish && !stagedReview ? (
      <p className="notice" role="status">
        The staged review preview is unavailable while this publish is running.
      </p>
    ) : stagedReview && !reviewHost ? (
      <p className="notice" role="status">
        The staged review preview is unavailable. Refresh to retry; the working
        and live sites are not shown in its place.
      </p>
    ) : placeholder;
  const liveNotice =
    (!review || failedWithVerifiedLive) &&
    (!activeOperation || liveSucceededForOperation) &&
    lastVerifiedLive &&
    (live?.state === "succeeded" || failedWithVerifiedLive)
      ? {
          text: failedWithVerifiedLive
            ? "Showing the last verified live site; the attempted publish failed."
            : `Live now. ${
                lastVerifiedLive.kind === "rollback" ? "Rolled back" : "Released"
              } by your site's own build at ${(lastVerifiedLive.finishedAt ?? lastVerifiedLive.createdAt).slice(11, 16)} UTC.`,
          runUrl: lastVerifiedLive.runUrl,
        }
      : null;
  /* Rollback sits beside the window, together with the press and the preview link in one toolbar. */
  const rollback = back ? (
    <form
      action={rollbackReleaseAction.bind(null, customerId, site.id, back.id)}
    >
      <button
        className="workspaceToolbarButton"
        type="submit"
        title="Put the release before this one back"
      >
        Roll back
      </button>
    </form>
  ) : null;
  const retry = retryable ? (
    <form
      action={retryPublishAction.bind(
        null,
        customerId,
        site.id,
        retryable.proposalId,
        retryable.reviewId,
      )}
    >
      <button
        className="btn btn-small"
        type="submit"
        title="Try the unfinished steps of the failed publish again"
      >
        Try publishing again
      </button>
    </form>
  ) : null;

  // A connected site is somebody else's site: we did not provision it, its domain is theirs,
  // and there is no plan of ours to sell. The same screen, without the parts that would be
  // about hosting it.
  if (site.provider !== "emdash") {
    return (
      <section className="workspace">
        <h1 className="sr-only">Website editor</h1>
        {operationBusy ? <RefreshWhile ms={2000} /> : null}
        {refused ? (
          <p className="notice" role="status">
            {refused}
          </p>
        ) : null}
        {displayProblem ? (
          <p className="notice" role="status">
            {displayProblem}
          </p>
        ) : null}
        {retry}
        {liveNotice ? (
          <p className="notice" role="status">
            {liveNotice.text}
            {liveNotice.runUrl ? (
              <>
                {" "}
                <a href={liveNotice.runUrl} target="_blank" rel="noreferrer">
                  The build
                </a>
              </>
            ) : null}
          </p>
        ) : null}
        {previewNote ? (
          <p className="notice" role="status">
            {previewNote}
          </p>
        ) : null}
        <WorkspaceSurfaces
          site={
            <SiteFrame
              url={site.url}
              version={version}
              working={working}
              preview={preview}
              placeholder={framePlaceholder}
              progress={progress}
              loadingAllowed={startPhase !== "failed"}
              actions={
                <WorkspaceToolbar
                  customerId={customerId}
                  siteId={site.id}
                  press={press}
                  previewSrc={reviewPath}
                  rollback={rollback}
                  before={
                    <>
                      {last ? (
                        <form
                          action={undoHistoryAction.bind(
                            null,
                            customerId,
                            site.id,
                            last.ids.join(","),
                          )}
                        >
                          <button
                            className="workspaceToolbarButton"
                            type="submit"
                            title="Put back what the last change changed"
                          >
                            Undo last change
                          </button>
                        </form>
                      ) : null}
                      <a
                        className="workspaceToolbarButton"
                        href={`/c/${customerId}/site/${site.id}/history`}
                      >
                        History
                      </a>
                    </>
                  }
                  after={
                    <a
                      className="workspaceToolbarButton"
                      href={site.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Live site ↗
                    </a>
                  }
                />
              }
            />
          }
          conversation={
            <WebmasterChat
              customerId={customerId}
              site={site}
              messages={messages}
              sandbox={sandbox}
            />
          }
          dialogs={<></>}
        />
      </section>
    );
  }
  const domainState =
    paying && site.domain_id && site.domain_status !== "active"
      ? await refreshSiteDomain(await db(), site).catch(() => null)
      : null;
  const purchase = paying
    ? await readDomainPurchase(await db(), site.id).catch(() => null)
    : null;
  const status = domainState?.status ?? site.domain_status;
  const inFlight =
    purchase &&
    (purchase.status === "registering" ||
      purchase.status === "registered" ||
      (purchase.status === "pending" && purchase.stripe_subscription_id))
      ? purchase
      : null;
  const boughtHere =
    purchase &&
    purchase.status !== "failed" &&
    site.domain === purchase.domain_name
      ? purchase
      : null;
  const reconnect =
    paying && !site.domain
      ? purchase &&
        (purchase.status === "connected" || purchase.status === "registered")
        ? purchase
        : await readOwnedDomain(await db(), site.id).catch(() => null)
      : null;
  const availableOptions = (domainResults ?? []).filter(
    (option) => option.available && option.pricing,
  );
  const domainId = "site-domain-sheet";
  const deleteId = "delete-site-confirmation";
  const deleteName = site.name ?? site.id;
  const failure =
    purchase?.status === "failed" ? (
      <div className="workspaceSurfaceDanger">
        <p>
          <strong>Registration failed: {purchase.domain_name}</strong>
        </p>
        <p>{purchase.error}</p>
        <p className="muted small">
          You&apos;ve been charged. Your site stays online at its current
          address. We won&apos;t retry this on our own.
        </p>
      </div>
    ) : null;

  const domainContent = (
    <>
      {domainError ? (
        <p className="workspaceSurfaceError" role="alert">
          {domainError}
        </p>
      ) : null}
      {paying ? (
        <>
          {status === "active" ? (
            <section className="workspaceSurfaceSection">
              <h3>Connected</h3>
              <p>
                Your site is live at{" "}
                <a
                  href={`https://${site.domain}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {site.domain}
                </a>
                . Its weareheadless address sends visitors there.
              </p>
              {failure}
            </section>
          ) : boughtHere ? (
            <section className="workspaceSurfaceSection">
              <h3>
                {status === "failed"
                  ? "Couldn’t connect"
                  : "Connecting your domain"}
              </h3>
              <p>
                <strong>{site.domain}</strong> is registered. We&apos;re
                pointing it at your site automatically.
              </p>
              {boughtHere.note ? (
                <p className="muted small">{boughtHere.note}</p>
              ) : null}
              <p className="muted small">
                Your site stays online at its current address while this
                completes.
              </p>
              <ActionButton
                action={checkDomainAction.bind(null, customerId, site.id)}
                label="Check connection"
                busy="Checking…"
              />
            </section>
          ) : site.domain ? (
            <section className="workspaceSurfaceSection">
              <h3>Connect {site.domain}</h3>
              <p>
                At the company where you bought this domain, add the DNS record
                {(domainState?.records.length ?? 1) > 1 ? "s" : ""} below.
              </p>
              <ul className="workspaceDnsRecords">
                {(domainState?.records ?? []).map((record) => (
                  <li key={`${record.type}${record.name}`}>
                    <span className="dns-type">{record.type}</span>
                    <span>Type</span>
                    <code>{record.type}</code>
                    <span>Name</span>
                    <code>{record.name}</code>
                    <span>Value</span>
                    <code>{record.value}</code>
                    <CopyTextButton
                      value={record.value}
                      label={`${record.type} record value`}
                    />
                    <span className="muted small">{record.why}</span>
                  </li>
                ))}
              </ul>
              {domainState?.problems.length ? (
                <p className="muted small">{domainState.problems.join(" ")}</p>
              ) : null}
              <p className="muted small">
                DNS can take a few minutes, sometimes up to a day. Your current
                site address remains online in the meantime.
              </p>
              <ActionButton
                action={checkDomainAction.bind(null, customerId, site.id)}
                label="Check DNS"
                busy="Checking…"
              />
              {failure}
            </section>
          ) : inFlight ? (
            <section className="workspaceSurfaceSection">
              <h3>Registering {inFlight.domain_name}</h3>
              <p>
                Payment is recorded; registration is still in progress. Payment
                success and a working domain are separate steps.
              </p>
              {inFlight.registration_state ? (
                <p className="muted small">
                  Status: {inFlight.registration_state}.
                </p>
              ) : null}
              {inFlight.note ? (
                <p className="muted small">{inFlight.note}</p>
              ) : null}
              <ActionButton
                action={checkDomainAction.bind(null, customerId, site.id)}
                label="Check status"
                busy="Checking…"
              />
            </section>
          ) : (
            <>
              {failure}
              {reconnect ? (
                <section className="workspaceSurfaceSection">
                  <h3>Reconnect {reconnect.domain_name}</h3>
                  <p className="muted small">
                    This domain is registered and paid for, but isn&apos;t
                    connected to the site right now.
                  </p>
                  <form
                    action={connectDomainAction.bind(null, customerId, site.id)}
                    className="domain-form"
                  >
                    <input
                      type="hidden"
                      name="domain"
                      value={reconnect.domain_name}
                    />
                    <button className="btn btn-small" type="submit">
                      Reconnect existing domain
                    </button>
                  </form>
                </section>
              ) : null}
              <section className="workspaceSurfaceSection">
                <h3>Connect a domain you own</h3>
                <form
                  action={connectDomainAction.bind(null, customerId, site.id)}
                  className="workspaceDomainForm"
                >
                  <label className="workspaceDomainLabel">
                    <span>Your domain</span>
                    <input
                      name="domain"
                      placeholder="www.yourbusiness.com"
                      autoComplete="url"
                      required
                    />
                  </label>
                  <button className="btn btn-small" type="submit">
                    Connect domain
                  </button>
                </form>
              </section>
              <section className="workspaceSurfaceSection">
                <h3>Find a domain</h3>
                <form
                  action={searchDomainAction.bind(null, customerId, site.id)}
                  className="workspaceDomainForm"
                >
                  <label className="workspaceDomainLabel">
                    <span>Search a name</span>
                    <input
                      name="q"
                      placeholder="yourbusiness"
                      autoComplete="off"
                      required
                      defaultValue={domainSearch ?? ""}
                    />
                  </label>
                  <button className="btn btn-small" type="submit">
                    Search available domains
                  </button>
                </form>
                {domainSearch ? (
                  domainResults === null ? (
                    <p className="muted small" role="status">
                      Couldn&apos;t search right now. Try again in a moment.
                    </p>
                  ) : availableOptions.length ? (
                    <form
                      action={buyDomainAction.bind(null, customerId, site.id)}
                      className="workspaceDomainForm"
                    >
                      <p>
                        Available results for <strong>{domainSearch}</strong>.
                        Review the annual price before continuing to secure
                        checkout.
                      </p>
                      <ul className="workspaceDomainResults">
                        {availableOptions.map((option) => (
                          <li key={option.name}>
                            <strong>{option.name}</strong>
                            <span>
                              {domainPrice(
                                option.pricing!.ownerPrice,
                                option.pricing!.currency,
                              )}{" "}
                              / year
                            </span>
                            <button
                              className="btn btn-small"
                              type="submit"
                              name="domain"
                              value={option.name}
                            >
                              Review purchase
                            </button>
                          </li>
                        ))}
                      </ul>
                      <label className="domain-terms">
                        <input
                          type="checkbox"
                          name="agree"
                          value="yes"
                          required
                        />
                        <span>
                          I agree to the{" "}
                          <a
                            href="https://www.cloudflare.com/domain-registration-agreement/"
                            target="_blank"
                            rel="noreferrer"
                          >
                            domain registration terms
                          </a>
                          .
                        </span>
                      </label>
                    </form>
                  ) : (
                    <p className="muted small">
                      No domains available for that name. Try another word.
                    </p>
                  )
                ) : null}
              </section>
            </>
          )}
          {site.domain ? (
            <section className="workspaceSurfaceSection">
              <h3>Disconnect domain</h3>
              <p className="muted small">
                Visitors can use the site&apos;s weareheadless address again.
                Disconnecting doesn&apos;t cancel domain registration or
                billing.
              </p>
              <DisconnectDomainFlow
                domainId={domainId}
                domainName={site.domain}
                action={disconnectDomainAction.bind(null, customerId, site.id)}
              />
            </section>
          ) : null}
          <section className="workspaceSurfaceSection">
            <p className="muted small">
              Plan active
              {subscription!.cancel_at_period_end
                ? ` until ${date(subscription!.current_period_end)}`
                : subscription!.current_period_end
                  ? `; renews ${date(subscription!.current_period_end)}`
                  : ""}
              .
            </p>
            <ActionButton
              action={manageBillingAction.bind(null, customerId, site.id)}
              label="Manage billing"
              busy="Opening…"
              variant="quiet"
            />
          </section>
        </>
      ) : (
        <section className="workspaceSurfaceSection">
          <h3>Your site stays online</h3>
          <p>
            Your site is online at its weareheadless address. You can keep
            editing it here.
          </p>
          <p className="muted">
            {price
              ? `To use your own domain, the plan costs ${price} per site.`
              : "To use your own domain, review the price for this site at checkout."}
            {" "}You can check the billing terms before you confirm.
          </p>
          <ActionButton
            action={subscribeAction.bind(null, customerId, site.id)}
            label="Review plan"
            busy="Opening secure checkout…"
          />
        </section>
      )}
    </>
  );

  const deleteContent = (
    <>
      {deleteNotice === "plan" ? (
        <p className="workspaceSurfaceError" role="alert">
          This site has an active plan. Cancel it first, then you can delete the
          site.
        </p>
      ) : null}
      {deleteNotice === "name" ? (
        <p className="workspaceSurfaceError" role="alert">
          The name didn&apos;t match, so nothing was deleted.
        </p>
      ) : null}
      <p className="workspaceSurfaceDanger">
        <strong>{deleteName}</strong> and its pages and photos will be
        permanently removed. This cannot be undone.
      </p>
      <DeleteConfirmationForm
        action={deleteSiteAction.bind(null, customerId, site.id)}
        siteName={deleteName}
      />
    </>
  );

  const dialogs = (
    <>
      <NativeSurface
        id={domainId}
        title="Domain"
        description={
          site.domain
            ? `Current address: ${site.domain}`
            : "Connect a domain you own or find one to register."
        }
        initiallyOpen={domainOpen}
      >
        {domainContent}
      </NativeSurface>
      <NativeSurface
        id={deleteId}
        title={`Delete ${deleteName}`}
        kind="confirm"
        initiallyOpen={deleteNotice === "plan" || deleteNotice === "name"}
      >
        {deleteContent}
      </NativeSurface>
    </>
  );

  return (
    <section className="workspace">
      <h1 className="sr-only">Website editor</h1>
      {operationBusy ? <RefreshWhile ms={2000} /> : null}
      {notice === "done" ? (
        <p className="notice">
          Your plan is active. Connecting your domain is the next step.
        </p>
      ) : null}
      {notice === "cancelled" ? (
        <p className="notice">
          Checkout was cancelled. Your site stays online for free.
        </p>
      ) : null}
      {refused ? (
        <p className="notice" role="status">
          {refused}
        </p>
      ) : null}
      {displayProblem ? (
        <p className="notice" role="status">
          {displayProblem}
        </p>
      ) : null}
      {retry}
      {liveNotice ? (
        <p className="notice" role="status">
          {liveNotice.text}
          {liveNotice.runUrl ? (
            <>
              {" "}
              <a href={liveNotice.runUrl} target="_blank" rel="noreferrer">
                The build
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {previewNote ? (
        <p className="notice" role="status">
          {previewNote}
        </p>
      ) : null}
      <WorkspaceSurfaces
        site={
          <SiteFrame
            url={site.url}
            version={version}
            working={working}
            preview={preview}
            placeholder={framePlaceholder}
            progress={progress}
            loadingAllowed={startPhase !== "failed"}
            actions={
              <WorkspaceToolbar
                customerId={customerId}
                siteId={site.id}
                press={press}
                previewSrc={reviewPath}
                rollback={rollback}
                after={
                  <>
                    <SurfaceTrigger
                      target={domainId}
                      className="workspaceToolbarButton"
                    >
                      {site.domain || (paying ? "Domain settings" : "Domain")}
                    </SurfaceTrigger>
                    <details className="workspaceOptions">
                      <summary aria-label="Site options">Site options</summary>
                      <Link
                        href={`/c/${customerId}/site/${site.id}/settings`}
                        className="workspaceToolbarButton"
                      >
                        Site settings
                      </Link>
                      <SurfaceTrigger target={deleteId} destructive>
                        Delete site…
                      </SurfaceTrigger>
                    </details>
                  </>
                }
              />
            }
          />
        }
        conversation={
          <WebmasterChat
            customerId={customerId}
            site={site}
            messages={messages}
            sandbox={sandbox}
          />
        }
        dialogs={dialogs}
      />
    </section>
  );
}
