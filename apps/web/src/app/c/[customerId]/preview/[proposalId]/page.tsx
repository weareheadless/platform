import { notFound } from "next/navigation";

import { RefreshWhile } from "@/components/refresh-while";
import { requireAccess } from "@/lib/auth";
import { readChange } from "@/lib/change-view";
import { drawable, patchPage } from "@/lib/code-preview";
import { headers } from "next/headers";

import { assetPrefix } from "@/lib/preview-assets";
import { db } from "@/lib/db";
import { encodeRouteQuery } from "@/lib/preview-route";
import { frameToken } from "@/lib/preview-frame-token";
import { stateNote } from "@/lib/preview-revision";
import { currentReviewForChange, isRetryablePreviewFailure, isWixPreviewFailure, linkedReview, type SiteReview } from "@/lib/site-reviews";
import { readSiteById } from "@/lib/sites";
import { previousRelease, refreshRelease, releaseOfProposal, rollbackTargetProblem } from "@/lib/site-release";
import { activePublishOperationForSite, canRetryOperation, latestPublishOperationFor, latestPublishOperationForReview } from "@/lib/publish-operations";

import { approvePendingAction, discardPendingAction, releaseProposalAction, retryPreviewAction, retryPublishAction, rollbackReleaseAction, stageRevisionAction } from "../actions";
import "../preview.css";

/**
 * A change, shown where the owner already looks.
 *
 * The site's pages are static HTML, so the change is drawn by swapping the strings it touches in
 * the page the site serves today — no build, no wait, and nothing released. A source change is a
 * sketch and says so: the pull request's build is what proves it, and the release stays a person's
 * act. A content change is the real change, held: pressing Apply is the owner approving it, and
 * only then is it sent to the site.
 */
export default async function PreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; proposalId: string }>;
  searchParams: Promise<{ path?: string; refused?: string; r?: string }>;
}) {
  const { customerId, proposalId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") notFound();

  const database = await db();
  let change = await readChange(database, proposalId);
  if (!change || change.customerId !== customerId) notFound();
  const site = await readSiteById(database, change.siteId);
  if (!site || site.customer_id !== customerId) notFound();

  const { path: askedPath, refused, r: askedReviewId } = await searchParams;
  const wantedReviewId = typeof askedReviewId === "string" && askedReviewId.trim() ? askedReviewId.trim() : null;
  const latestCodeReview =
    change.kind === "code"
      ? await currentReviewForChange(database, site.id, {
          proposalId: change.id,
          identity: change.revision?.identity ?? null,
        }).catch(() => null)
      : null;
  /* A request that names a review loads that exact row and verifies it belongs to this customer,
     site, change and source identity. Wrong/mismatched ids are not found before any workspace or
     live read. A legacy change with no stored review keeps the sketch path without one. */
  let storedReview: SiteReview | null = null;
  if (wantedReviewId) {
    storedReview = await linkedReview(database, wantedReviewId, {
      siteId: site.id,
      customerId,
      ...(change.kind === "code"
        ? { proposalId: change.id, identity: change.revision?.identity ?? null }
        : { changeId: change.id }),
    });
    if (!storedReview) notFound();
    change = (await readChange(database, proposalId, storedReview)) ?? change;
  } else {
    /* No review was named (owners arrive from the chat and the toolbar without ?r=): bind this
       change's current review when it is ready and still names this change's source revision, so
       every press carries its id. Failed or superseded reviews are not bound. */
    const currentReview =
      change.kind === "code"
        ? latestCodeReview
        : await currentReviewForChange(database, site.id, { changeId: change.id }).catch(() => null);
    const belongs =
      change.kind === "code"
        ? currentReview?.proposal_id === change.id &&
          (currentReview.source?.identity ?? null) === (change.revision?.identity ?? null)
        : currentReview?.change_id === change.id;
    if (currentReview && currentReview.status === "ready" && belongs) {
      storedReview = currentReview;
      change = (await readChange(database, proposalId, storedReview)) ?? change;
    }
  }
  const superseded = storedReview?.status === "superseded";
  const previewProblem = change.previewProblem;
  const approvalProblem = change.approvalProblem;
  const nativePreviewUrl = !superseded && !previewProblem ? change.nativePreviewUrl : null;
  const retryableWixPreview = Boolean(
    !superseded &&
      site.provider === "wix" &&
      change.kind === "code" &&
      change.status === "proposed" &&
      latestCodeReview &&
      latestCodeReview.proposal_id === change.id &&
      latestCodeReview.status === "failed" &&
      isRetryablePreviewFailure(latestCodeReview) &&
      (latestCodeReview.source?.identity ?? null) === (change.revision?.identity ?? null),
  );
  const retryWixMessage = retryableWixPreview && latestCodeReview
    ? isWixPreviewFailure(latestCodeReview)
      ? `This change's native Wix preview could not be prepared, so it cannot be approved${
          latestCodeReview.error?.trim() ? ` (${latestCodeReview.error.trim().slice(0, 200)})` : ""
        }. Use Prepare preview again to try again.`
      : `This change's review could not be prepared yet${
          latestCodeReview.error?.trim() ? ` (${latestCodeReview.error.trim().slice(0, 200)})` : ""
        }. Use Prepare preview again to try again.`
    : null;
  const operation = storedReview
    ? await latestPublishOperationForReview(database, storedReview.id).catch(() => null)
    : await latestPublishOperationFor(
        database,
        change.kind === "pending" ? { changeId: change.id } : { proposalId: change.id },
      ).catch(() => null);
  const publishFailed = Boolean(
    storedReview?.status === "failed" && operation && (operation.status === "failed" || operation.status === "partial"),
  );
  /* The site's active operation includes a rollback, which is linked to the release being restored
     rather than to this change, so reading only the change's latest operation would miss it. */
  const activeSiteOperation = await activePublishOperationForSite(database, site.id).catch(() => null);
  const operationBusy = Boolean(
    activeSiteOperation || (operation && (operation.status === "queued" || operation.status === "running")),
  );
  const operationStopped = Boolean(operation && (operation.status === "failed" || operation.status === "partial"));
  const operationRetryable = Boolean(operation && canRetryOperation(operation) && (storedReview?.status === "failed" || !storedReview));
  /* The frame's `path` carries an encoded path (lib/preview-route.ts): `/about%2Fteam` is one
     segment, `/about/team` is two. This page is handed the value already read out of the query, so
     it puts it back in the same form rather than encoding a decoded path a second time. */
  const asked = askedPath ?? "/";
  const path = asked.startsWith("/") && !asked.startsWith("//") ? asked : "/";

  let sketch: string | null = null;
  let misses: string[] = [];
  let unreachable = false;
  /* A change that lands nowhere on the page as it is served is said plainly, not drawn as the
     live page under a "sketch" heading. See drawable(). */
  let undrawable = false;
  /* The proxy prefix has to be absolute, and this page is rendered wherever it is rendered. */
  let origin = "https://app.weareheadless.com";
  try {
    const host = (await headers()).get("host");
    if (host) origin = `https://${host}`;
  } catch {
    // Rendered outside a request (a test): the deployed host is the answer anyway.
  }
  // A revision owns the frame. Fetching a live sketch here delays it by up to five seconds.
  if (change.preview && !change.revision?.identity && !superseded && !previewProblem && !nativePreviewUrl) {
    try {
      const live = await fetch(new URL(path, site.url), {
        headers: { "user-agent": "WeAreHeadless/preview" },
        signal: AbortSignal.timeout(5_000),
        cache: "no-store",
      });
      if (live.ok) {
        const patched = patchPage(await live.text(), change.preview, site.url, assetPrefix(origin, customerId, proposalId), storedReview?.id ?? null);
        undrawable = !drawable(change.preview, patched.applied);
        sketch = undrawable ? null : patched.html;
        misses = patched.misses;
      } else {
        unreachable = true;
      }
    } catch {
      unreachable = true;
    }
  }

  /* A source change has a release of its own: the click started the site's build, and the card
     says what that build says. Read on the way in so a finished release shows without a reload. */
  let release = change.kind === "code" ? await releaseOfProposal(database, change.id) : null;
  if (release && release.state !== "succeeded" && release.state !== "failed") {
    release = await refreshRelease(database, release);
  }
  /* What a rollback from here would restore: the release that was live before this one. Read only
     when this change is live and nothing else is publishing, because that is the only time a
     rollback is offered. */
  let previous =
    change.kind === "code" && release?.state === "succeeded" && !activeSiteOperation
      ? await previousRelease(database, site.id, release)
      : null;
  if (previous && (previous.sha === release?.sha || rollbackTargetProblem(site, previous))) previous = null;

  const pending = change.kind === "pending";
  const open = change.status === "pending";
  const applied = change.status === "applied";
  const released = change.kind === "code" ? (release?.state ?? null) : null;
  /* A change the workspace prepared a revision of is shown as that revision: the frame's own
     document — the site's source, served by its own runtime — under this change's capability. */
  const revision = change.revision;
  /* The content digest this review's frame is drawn from, taken from the stored review record. It
     is carried in the frame's URL so the same source rendering different content is a different
     URL — a content-only change must not be answered from a cache with the previous review's bytes.
     No stored review means no digest, never a workspace capture. */
  const contentDigest = revision?.identity && !superseded && !previewProblem ? (storedReview?.content_digest ?? null) : null;
  const frameReviewId = storedReview && storedReview.status !== "superseded" && (storedReview.status !== "failed" || publishFailed) ? storedReview.id : null;
  const revisionUrl =
    revision?.identity && !superseded && !previewProblem && !nativePreviewUrl
      ? `${origin}/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(change.id)}/frame?k=${encodeURIComponent(
          await frameToken(customerId, change.id, frameReviewId),
        )}${frameReviewId ? `&r=${encodeURIComponent(frameReviewId)}` : ""}${
          contentDigest ? `&c=${encodeURIComponent(contentDigest)}` : ""
        }&path=${encodeRouteQuery(path)}`
      : null;
  const selfPath = storedReview && !superseded && (storedReview.status !== "failed" || publishFailed)
    ? `/c/${customerId}/preview/${change.id}?r=${encodeURIComponent(storedReview.id)}`
    : `/c/${customerId}/preview/${change.id}`;
  const boundReviewId = storedReview?.id ?? null;
  const revisionNote = stateNote(revision);
  /* The revision in the words a person says: the identity is sixteen hex characters, and the
     button has to name the build it publishes without spelling all of them. */
  const revisionShort = revision?.identity ? revision.identity.replace(/^rev-/, "").slice(0, 8) : null;
  const badge = pending
    ? applied
      ? "Live now"
      : open
        ? operationBusy
          ? "Publishing now · not live yet"
          : operationStopped
            ? operation?.status === "partial"
              ? "Partly published · check the result"
              : "Publish failed · not live"
            : "Ready for you · not live"
        : "Not applied"
    : released === "succeeded"
      ? operationStopped && operation?.status === "partial"
        ? "Partly published · check the result"
        : "Live now"
      : released === "failed"
        ? "Release failed · not live"
        : released
          ? "Releasing · not live yet"
          : operationStopped
            ? operation?.status === "partial"
              ? "Partly published · check the result"
              : "Publish failed · not live"
            : operationBusy
              ? "Publishing now · not live yet"
              : change.staged
                ? "Ready to publish · not live"
                : "In your workspace · not live";

  return (
    <main className="pv">
      {!superseded && operationBusy ? <RefreshWhile ms={5000} /> : null}
      <header className="pv-head">
        <span className="pv-badge">{badge}</span>
        <h1>{change.title}</h1>
        <p className="pv-sub">
          {site.provider === "wix" && (open || change.status === "proposed") && !released ? "Your changes aren’t live yet." : pending
            ? open
              ? "Nothing on your site has changed. Approve this to put it live, or discard it and nothing happens."
              : applied
                ? "You approved this and it is on the site now. Undo in the chat puts it back."
                : "This change was not applied, so your site is exactly as it was."
            : released === "succeeded"
              ? operationStopped && operation?.status === "partial"
                ? "The site's build published the code, but this publish did not fully finish. What is still unfinished is below."
                : "You released this and the site's build published it. What you see above was the sketch before it went out."
              : change.staged
                ? "Nothing on your site changes until this is released. What you see below is a sketch of the change."
                : revision
                  ? "This is your site's own code, prepared as one revision and served by its own runtime. Nothing on your site has changed: the edit is in the code and goes live only when a release is built from it."
                  : "This is your site's working copy, drawn on the page it serves today. Nothing on your site has changed: the edit is in the code and goes live only when a release is built from it."}
        </p>
      </header>

      {superseded ? (
        <p className="pv-miss" role="status">
          This review has been replaced by a newer change. Reload the workspace to see what is waiting now.{" "}
          <a href={`/c/${customerId}/site/${site.id}/edit`}>See the current change</a>
        </p>
      ) : previewProblem ? (
        <p className="pv-miss" role="status">
          {retryWixMessage ?? previewProblem}
        </p>
      ) : nativePreviewUrl ? (
        <div className="pv-frame">
          <div className="pv-bar">
            <span>Wix preview</span>
            <a href={nativePreviewUrl} target="_blank" rel="noreferrer">
              Open the Wix preview
            </a>
          </div>
          <iframe title="Native Wix preview of the proposed code" src={nativePreviewUrl} />
        </div>
      ) : revisionUrl ? (
        <div className="pv-frame">
          <div className="pv-bar">
            <span>{revision ? `Your site's own code, revision ${revision.identity}` : "Your site's own code"}</span>
            <a href={new URL(path, site.url).toString()} target="_blank" rel="noreferrer">
              Open the live page
            </a>
          </div>
          {revisionNote ? <p className="pv-miss">{revisionNote}</p> : null}
          {/* The revision's own document, served by the site's own runtime, under this change's
              capability. Scripts run in an opaque origin, so the site's own client scripts build
              the page (her hero is a custom element) and nothing can reach the app. */}
          <iframe title="Your site's own code, as a revision" src={revisionUrl} sandbox="allow-scripts" />
        </div>
      ) : sketch ? (
        <div className="pv-frame">
          <div className="pv-bar">
            <span>{pending ? "What it will look like" : "Sketch of the change (an approximation)"}</span>
            <a href={new URL(path, site.url).toString()} target="_blank" rel="noreferrer">
              Open the live page
            </a>
          </div>
          {misses.length ? (
            <p className="pv-miss">
              This change could not be drawn: the words it replaces are not on the page as served today. The change itself is
              below.
            </p>
          ) : null}
          {/* allow-scripts, not an empty sandbox: the page's own scripts are what build it (her
              hero is a custom element). The document still has an opaque origin, so they cannot
              reach the app, and its assets come through the proxied prefix with CORS. */}
          <iframe title="The change, drawn on the live page" srcDoc={sketch} sandbox="allow-scripts" />
        </div>
      ) : (
        <p className="pv-miss">
          {unreachable
            ? "The site could not be reached just now, so the change could not be drawn. The change itself is below."
            : undrawable
              ? "This change cannot be drawn on the page as it is served today: the words it names are not on the live page in that form. The change itself is below."
            : !change.preview && pending
              ? "This change has nothing on the page to draw — it is a new item, or a change of state. The change itself is below."
              : "This change came without a sketch, so there is nothing to show until it is built. The change itself is below."}
        </p>
      )}

      {approvalProblem && !superseded && !previewProblem ? (
        <p className="pv-miss" role="status">
          {approvalProblem}
        </p>
      ) : null}
      {!superseded && operationBusy ? (
        <p className="pv-miss" role="status">
          Publishing now. The result will land here and in the conversation when it finishes.
        </p>
      ) : null}
      {!superseded &&
      operationStopped &&
      operation?.error &&
      approvalProblem !== operation.error &&
      previewProblem !== operation.error ? (
        <p className="pv-miss" role="status">
          {operation.error}
        </p>
      ) : null}
      {refused ? <p className="pv-miss">{refused}</p> : null}

      <details className="pv-diff" open>
        <summary>The change itself</summary>
        {change.files.map((file) => (
          <div key={`${file.path}:${file.find.slice(0, 24)}`} className="pv-file">
            <span className="pv-path">{file.path}</span>
            <pre className="pv-remove">{file.find}</pre>
            <pre className="pv-add">{file.replace || "(removed)"}</pre>
          </div>
        ))}
        {change.edits.map((edit) => (
          <div key={edit.label} className="pv-file">
            <span className="pv-path">{edit.label}</span>
            {edit.before ? <pre className="pv-remove">{edit.before}</pre> : null}
            <pre className="pv-add">{edit.after || "(empty)"}</pre>
          </div>
        ))}
      </details>

      {superseded ? null : previewProblem || (!pending && approvalProblem) ? (
        <footer className="pv-actions">
          {retryableWixPreview && latestCodeReview ? (
            <form action={retryPreviewAction.bind(null, customerId, site.id, change.id, latestCodeReview.id)}>
              <button className="btn" type="submit">
                Prepare preview again
              </button>
            </form>
          ) : null}
          <a className={retryableWixPreview ? "pv-ghost" : "btn"} href={`/c/${customerId}/site/${site.id}/edit`}>
            Back to the site
          </a>
        </footer>
      ) : (
      <footer className="pv-actions">
        {pending && open ? (
          <>
            {approvalProblem || operationBusy || operationStopped ? null : (
              <form action={approvePendingAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="btn" type="submit">
                  Approve and put it live
                </button>
              </form>
            )}
            {operationRetryable ? (
              <form action={retryPublishAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="btn" type="submit">
                  Try publishing again
                </button>
              </form>
            ) : null}
            {operationBusy || operationStopped ? null : (
              <form action={discardPendingAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="pv-ghost" type="submit">
                  Discard
                </button>
              </form>
            )}
            <span className="pv-note">
              {operationBusy
                ? "Publishing is running. Your site may be updated when it finishes."
                : operationStopped
                  ? operationRetryable
                    ? "This publish did not finish. Nothing is retried unless you press Try publishing again."
                    : "This publish stopped and cannot be retried safely. Ask for the change again."
                  : "Your site is unchanged until you approve."}
            </span>
          </>
        ) : pending ? (
          <a className="btn" href={`/c/${customerId}/site/${site.id}/edit`}>
            Back to the site
          </a>
        ) : (
          <>
            {released === "succeeded" ? (
              <>
                <a className="btn" href={new URL(path, site.url).toString()} target="_blank" rel="noreferrer">
                  See it live
                </a>
                {previous ? (
                  <form action={rollbackReleaseAction.bind(null, customerId, site.id, previous.id)}>
                    <button className="pv-ghost" type="submit">
                      Roll back to the release from {previous.createdAt.slice(11, 16)} UTC
                    </button>
                  </form>
                ) : null}
              </>
            ) : released ? (
              <a className="btn" href={selfPath}>
                Check again
              </a>
            ) : operationBusy || operationStopped || publishFailed ? null : change.staged ? (
              <form action={releaseProposalAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="btn" type="submit">
                  Publish this revision{revisionShort ? ` ${revisionShort}` : ""}
                </button>
              </form>
            ) : revision?.baseCommit ? (
              <form action={stageRevisionAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="btn" type="submit">
                  Stage this revision{revisionShort ? ` ${revisionShort}` : ""}
                </button>
              </form>
            ) : null}
            {operationRetryable ? (
              <form action={retryPublishAction.bind(null, customerId, site.id, change.id, boundReviewId)}>
                <button className="btn" type="submit">
                  Try publishing again
                </button>
              </form>
            ) : null}
            <a className="pv-ghost" href={change.url ?? "#"} target="_blank" rel="noreferrer">
              {change.pullRequest ? "Open the pull request" : "Open the comparison"}
            </a>
            <span className="pv-note">
              {released === "succeeded"
                ? `Released by your site's own build at ${(release?.finishedAt ?? release?.createdAt ?? "").slice(11, 16)} UTC.${previous ? ` Rolling back puts the release from ${previous.createdAt.slice(11, 16)} UTC back, as its own release; it does not undo the change in your code.` : ""}`
                : released === "failed"
                  ? operation?.status === "partial" && operation.error
                    ? operation.error
                    : `${release?.detail ?? "The build failed."} Nothing on your site changed.`
                  : released
                    ? "Your site's build is running. Its result lands here and in the chat."
                    : operationStopped
                      ? operationRetryable
                        ? "This publish did not finish. Nothing is retried unless you press Try publishing again."
                        : "This publish stopped and cannot be retried safely. Ask for the change again."
                      : change.staged
                        ? `Publishing builds revision${revisionShort ? ` ${revisionShort}` : ""} — the page above — and takes a few minutes. Your site is unchanged until that build finishes.`
                        : revision
                          ? "This revision is prepared but not committed yet, so there is nothing to build. Staging commits it as a branch of its own; nothing is merged and nothing is live."
                          : "This change is in your site's working copy and has not been staged, so there is nothing to build yet."}
            </span>
            {release?.runUrl ? (
              <a className="pv-ghost" href={release.runUrl} target="_blank" rel="noreferrer">
                The build
              </a>
            ) : null}
          </>
        )}
      </footer>
      )}
    </main>
  );
}
