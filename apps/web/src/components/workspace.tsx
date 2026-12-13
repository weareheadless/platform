import { buyDomainAction, checkDomainAction, connectDomainAction, deleteSiteAction, disconnectDomainAction, manageBillingAction, searchDomainAction, subscribeAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { planPrice } from "@/components/plan-note";
import { SiteFrame } from "@/components/site-frame";
import { WorkspaceStarting, type StartPhase } from "@/components/workspace-starting";
import { isWorking, WebmasterChat } from "@/components/webmaster-chat";
import { CopyTextButton, DeleteConfirmationForm, DisconnectDomainFlow, NativeSurface, SurfaceTrigger, WorkspaceSurfaces } from "@/components/workspace-surfaces";
import { isPaying, type Subscription } from "@/lib/billing";
import { latestProposal, releaseBranch } from "@/lib/code-proposals";
import { publishRevisionAction, rollbackReleaseAction, stageRevisionAction } from "@/app/c/[customerId]/preview/actions";
import { preparePreviewAction } from "@/lib/sandbox-actions";
import { latestRelease, previousRelease } from "@/lib/site-release";
import { frameToken } from "@/lib/preview-frame-token";
import { stateNote } from "@/lib/preview-revision";
import { readPreviewState, readSandbox, readSiteAgent } from "@/lib/site-agent-api";
import { lastChange } from "@/lib/site-history";
import { latestPending, pendingSketch } from "@/lib/site-pending";
import { undoHistoryAction } from "@/app/c/[customerId]/site/[siteId]/history/actions";
import { db } from "@/lib/db";
import { readDomainPurchase, readOwnedDomain } from "@/lib/domain-purchase";
import { refreshSiteDomain } from "@/lib/domain";
import type { PublishEvent } from "@/lib/site-publish";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
import type { StoredMessage } from "@/lib/webmaster";
import type { DomainCheck } from "@platform/sites";

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" }) : "");
const domainPrice = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).format(amount);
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
  snapshots,
  subscription,
  notice,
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
  snapshots: SnapshotRow[];
  subscription: Subscription | null;
  notice?: "done" | "cancelled";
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
  const version = publishes[0]?.id ?? "0";
  /* Something waiting on the owner is the first thing to show: a source change to look at, or a
     content change to approve. The frame says "Preview" and offers Live. Whichever was prepared
     last wins; a record without a sketch cannot take over the frame. */
  const database = await db();
  /* The workspace that answers this chat, and how it says it is doing. Read on the load so the
     line above the composer is right before the first message; a workspace that says nothing
     leaves no line, which is what lets this ship before the coordinator states the field. */
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  const sandbox = agent ? await readSandbox(agent).catch(() => null) : null;
  const [offer, held] = await Promise.all([
    latestProposal(database, customerId).catch(() => null),
    latestPending(database, customerId).catch(() => null),
  ]);
  /* A change is shown by the window when there is something to show: a prepared revision of the
     site's own source (what the frame draws now) or, failing that, a sketch. A change that can be
     shown neither way does not take the window over: the live site stays. */
  const waiting = [
    offer && (offer.revision || offer.preview) ? { id: offer.id, at: offer.created_at, revision: offer.revision } : null,
    held && pendingSketch(held) ? { id: held.id, at: held.created_at, revision: null } : null,
  ]
    .flatMap((entry) => (entry ? [entry] : []))
    .sort((a, b) => b.at.localeCompare(a.at));
  const newest = waiting[0];
  /* The frame is sandboxed, and a sandboxed document sends no cookies: it carries a signed
     capability for this one change instead of the session. See lib/preview-frame-token.ts. */
  const preview = newest
    ? {
        /* Three identities, kept apart: what the conversation is doing, which prepared change the
           frame draws, and the credential that lets it in. The revision here is the change itself —
           its row and when it was prepared — so a re-minted token or a new message never moves the
           window; only a different prepared change does. */
        revision: `${newest.id}:${newest.at}`,
        /* The workspace's own revision identity, which the frame's document carries too: the window
           and a picture the assistant took of the same URL name one revision between them. */
        preparedRevision: newest.revision?.identity ?? null,
        src: `/c/${customerId}/preview/${newest.id}/frame?k=${encodeURIComponent(await frameToken(customerId, newest.id))}`,
        label: `${site.url.replace(/^https?:\/\//, "")}`,
      }
    : null;
  const previewNote = stateNote(newest?.revision ?? null);
  /* The press, beside the window it belongs to: what this change's revision is, whether it has been
     committed, and — once something is live — the release before it to go back to. Nothing here
     publishes on its own; each button is a form that runs only when it is pressed. */
  const shown = offer && newest?.id === offer.id && offer.revision?.identity
    ? {
        id: offer.id,
        short: offer.revision.identity.replace(/^rev-/, "").slice(0, 8),
        staged: Boolean(releaseBranch(offer)),
      }
    : null;
  const live = site.code_repo ? await latestRelease(database, site.id).catch(() => null) : null;
  const back = live?.state === "succeeded" ? await previousRelease(database, site.id, live).catch(() => null) : null;
  /* The design window is always a preview; rollback sits beside it, with the history behind it.
     The most recent change is offered as one click, whichever turn made it. */
  const last = site.provider !== "emdash" ? await lastChange(database, site.id).catch(() => null) : null;
  /* What the window has to say before it can show the change: the workspace itself waking, or the
     change's preview being built. Read from the workspace on the load, so the panel is about the
     real state and not a guess from the proposal's own row. */
  const previewState = agent && preview ? await readPreviewState(agent) : null;
  const startPhase: StartPhase | null =
    sandbox?.state === "failed"
      ? "failed"
      : sandbox && (sandbox.state === "absent" || sandbox.state === "starting")
        ? "workspace"
        : preview && newest?.revision?.identity && previewState?.identity === newest.revision.identity && previewState.state !== "prepared"
          ? "preview"
          : null;
  const placeholder = startPhase ? (
    <WorkspaceStarting
      phase={startPhase}
      cold={!sandbox?.warm}
      prepare={preparePreviewAction.bind(null, customerId, site.id)}
      preview={offer?.message ?? null}
    />
  ) : null;

  // A connected site is somebody else's site: we did not provision it, its domain is theirs,
  // and there is no plan of ours to sell. The same screen, without the parts that would be
  // about hosting it.
  if (site.provider !== "emdash") {
    return (
      <section className="workspace">
        <h1 className="sr-only">Website editor</h1>
        {previewNote ? <p className="notice" role="status">{previewNote}</p> : null}
        <WorkspaceSurfaces
          site={
            <SiteFrame
              url={site.url}
              version={version}
              working={working}
              preview={preview}
              placeholder={placeholder}
              actions={
                <div className="workspaceToolbarActions">
                  {last ? (
                    <form action={undoHistoryAction.bind(null, customerId, site.id, last.ids.join(","))}>
                      <button className="workspaceToolbarButton" type="submit" title="Put back what the last change changed">
                        Undo last change
                      </button>
                    </form>
                  ) : null}
                  <a className="workspaceToolbarButton" href={`/c/${customerId}/site/${site.id}/history`}>
                    History
                  </a>
                  {shown ? (
                    shown.staged ? (
                      <form action={publishRevisionAction.bind(null, customerId, site.id, shown.id)}>
                        <button className="workspaceToolbarButton" type="submit" title={`Publish revision ${shown.short}, the one in this window`}>
                          Publish {shown.short}
                        </button>
                      </form>
                    ) : (
                      <form action={stageRevisionAction.bind(null, customerId, site.id, shown.id)}>
                        <button className="workspaceToolbarButton" type="submit" title="Commit this revision so it can be published">
                          Stage {shown.short}
                        </button>
                      </form>
                    )
                  ) : null}
                  {back ? (
                    <form action={rollbackReleaseAction.bind(null, customerId, site.id, back.id)}>
                      <button className="workspaceToolbarButton" type="submit" title="Put the release before this one back">
                        Roll back
                      </button>
                    </form>
                  ) : null}
                  {preview ? (
                    <a
                      className="workspaceToolbarButton"
                      href={preview.src}
                      target="_blank"
                      rel="noreferrer"
                      title="Open this preview on its own page, full screen"
                    >
                      Open preview ↗
                    </a>
                  ) : null}
                  <a className="workspaceToolbarButton" href={site.url} target="_blank" rel="noreferrer">
                    Live site ↗
                  </a>
                </div>
              }
            />
          }
          conversation={<WebmasterChat customerId={customerId} site={site} messages={messages} publishes={publishes} snapshots={snapshots} sandbox={sandbox} />}
          dialogs={<></>}
        />
      </section>
    );
  }
  const domainState = paying && site.domain_id && site.domain_status !== "active" ? await refreshSiteDomain(await db(), site).catch(() => null) : null;
  const purchase = paying ? await readDomainPurchase(await db(), site.id).catch(() => null) : null;
  const status = domainState?.status ?? site.domain_status;
  const inFlight =
    purchase && (purchase.status === "registering" || purchase.status === "registered" || (purchase.status === "pending" && purchase.stripe_subscription_id)) ? purchase : null;
  const boughtHere = purchase && purchase.status !== "failed" && site.domain === purchase.domain_name ? purchase : null;
  const reconnect =
    paying && !site.domain
      ? purchase && (purchase.status === "connected" || purchase.status === "registered")
        ? purchase
        : await readOwnedDomain(await db(), site.id).catch(() => null)
      : null;
  const availableOptions = (domainResults ?? []).filter((option) => option.available && option.pricing);
  const domainId = "site-domain-sheet";
  const deleteId = "delete-site-confirmation";
  const deleteName = site.name ?? site.id;
  const failure =
    purchase?.status === "failed" ? (
      <div className="workspaceSurfaceDanger">
        <p><strong>Registration failed: {purchase.domain_name}</strong></p>
        <p>{purchase.error}</p>
        <p className="muted small">You&apos;ve been charged. Your site stays online at its current address. We won&apos;t retry this on our own.</p>
      </div>
    ) : null;

  const domainContent = (
    <>
      {domainError ? <p className="workspaceSurfaceError" role="alert">{domainError}</p> : null}
      {paying ? (
        <>
          {status === "active" ? (
            <section className="workspaceSurfaceSection">
              <h3>Connected</h3>
              <p>Your site is live at <a href={`https://${site.domain}`} target="_blank" rel="noreferrer">{site.domain}</a>. Its weareheadless address sends visitors there.</p>
              {failure}
            </section>
          ) : boughtHere ? (
            <section className="workspaceSurfaceSection">
              <h3>{status === "failed" ? "Couldn’t connect" : "Connecting your domain"}</h3>
              <p><strong>{site.domain}</strong> is registered. We&apos;re pointing it at your site automatically.</p>
              {boughtHere.note ? <p className="muted small">{boughtHere.note}</p> : null}
              <p className="muted small">Your site stays online at its current address while this completes.</p>
              <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check connection" busy="Checking…" />
            </section>
          ) : site.domain ? (
            <section className="workspaceSurfaceSection">
              <h3>Connect {site.domain}</h3>
              <p>At the company where you bought this domain, add the DNS record{(domainState?.records.length ?? 1) > 1 ? "s" : ""} below.</p>
              <ul className="workspaceDnsRecords">
                {(domainState?.records ?? []).map((record) => (
                  <li key={`${record.type}${record.name}`}>
                    <span className="dns-type">{record.type}</span>
                    <span>Type</span><code>{record.type}</code>
                    <span>Name</span><code>{record.name}</code>
                    <span>Value</span><code>{record.value}</code>
                    <CopyTextButton value={record.value} label={`${record.type} record value`} />
                    <span className="muted small">{record.why}</span>
                  </li>
                ))}
              </ul>
              {domainState?.problems.length ? <p className="muted small">{domainState.problems.join(" ")}</p> : null}
              <p className="muted small">DNS can take a few minutes, sometimes up to a day. Your current site address remains online in the meantime.</p>
              <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check DNS" busy="Checking…" />
              {failure}
            </section>
          ) : inFlight ? (
            <section className="workspaceSurfaceSection">
              <h3>Registering {inFlight.domain_name}</h3>
              <p>Payment is recorded; registration is still in progress. Payment success and a working domain are separate steps.</p>
              {inFlight.registration_state ? <p className="muted small">Status: {inFlight.registration_state}.</p> : null}
              {inFlight.note ? <p className="muted small">{inFlight.note}</p> : null}
              <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check status" busy="Checking…" />
            </section>
          ) : (
            <>
              {failure}
              {reconnect ? (
                <section className="workspaceSurfaceSection">
                  <h3>Reconnect {reconnect.domain_name}</h3>
                  <p className="muted small">This domain is registered and paid for, but isn&apos;t connected to the site right now.</p>
                  <form action={connectDomainAction.bind(null, customerId, site.id)} className="domain-form">
                    <input type="hidden" name="domain" value={reconnect.domain_name} />
                    <button className="btn btn-small" type="submit">Reconnect existing domain</button>
                  </form>
                </section>
              ) : null}
              <section className="workspaceSurfaceSection">
                <h3>Connect a domain you own</h3>
                <form action={connectDomainAction.bind(null, customerId, site.id)} className="workspaceDomainForm">
                  <label className="workspaceDomainLabel"><span>Your domain</span><input name="domain" placeholder="www.yourbusiness.com" autoComplete="url" required /></label>
                  <button className="btn btn-small" type="submit">Connect domain</button>
                </form>
              </section>
              <section className="workspaceSurfaceSection">
                <h3>Find a domain</h3>
                <form action={searchDomainAction.bind(null, customerId, site.id)} className="workspaceDomainForm">
                  <label className="workspaceDomainLabel"><span>Search a name</span><input name="q" placeholder="yourbusiness" autoComplete="off" required defaultValue={domainSearch ?? ""} /></label>
                  <button className="btn btn-small" type="submit">Search available domains</button>
                </form>
                {domainSearch ? domainResults === null ? (
                  <p className="muted small" role="status">Couldn&apos;t search right now. Try again in a moment.</p>
                ) : availableOptions.length ? (
                  <form action={buyDomainAction.bind(null, customerId, site.id)} className="workspaceDomainForm">
                    <p>Available results for <strong>{domainSearch}</strong>. Review the annual price before continuing to secure checkout.</p>
                    <ul className="workspaceDomainResults">
                      {availableOptions.map((option) => (
                        <li key={option.name}>
                          <strong>{option.name}</strong>
                          <span>{domainPrice(option.pricing!.ownerPrice, option.pricing!.currency)} / year</span>
                          <button className="btn btn-small" type="submit" name="domain" value={option.name}>Review purchase</button>
                        </li>
                      ))}
                    </ul>
                    <label className="domain-terms">
                      <input type="checkbox" name="agree" value="yes" required />
                      <span>I agree to the <a href="https://www.cloudflare.com/domain-registration-agreement/" target="_blank" rel="noreferrer">domain registration terms</a>.</span>
                    </label>
                  </form>
                ) : <p className="muted small">No domains available for that name. Try another word.</p> : null}
              </section>
            </>
          )}
          {site.domain ? (
            <section className="workspaceSurfaceSection">
              <h3>Disconnect domain</h3>
              <p className="muted small">Visitors can use the site&apos;s weareheadless address again. Disconnecting doesn&apos;t cancel domain registration or billing.</p>
              <DisconnectDomainFlow domainId={domainId} domainName={site.domain} action={disconnectDomainAction.bind(null, customerId, site.id)} />
            </section>
          ) : null}
          <section className="workspaceSurfaceSection">
            <p className="muted small">Plan active{subscription!.cancel_at_period_end ? ` until ${date(subscription!.current_period_end)}` : subscription!.current_period_end ? `; renews ${date(subscription!.current_period_end)}` : ""}.</p>
            <ActionButton action={manageBillingAction.bind(null, customerId, site.id)} label="Manage billing" busy="Opening…" variant="quiet" />
          </section>
        </>
      ) : (
        <section className="workspaceSurfaceSection">
          <h3>Your site stays online</h3>
          <p>Your site is online at its weareheadless address, and you can change it as much as you like.</p>
          <p className="muted">A plan is only needed to use your own domain{price ? ` (${price})` : ""}. The checkout shows the actual plan and billing terms before you confirm.</p>
          <ActionButton action={subscribeAction.bind(null, customerId, site.id)} label="Review plan" busy="Opening secure checkout…" />
        </section>
      )}
    </>
  );

  const deleteContent = (
    <>
      {deleteNotice === "plan" ? <p className="workspaceSurfaceError" role="alert">This site has an active plan. Cancel it first, then you can delete the site.</p> : null}
      {deleteNotice === "name" ? <p className="workspaceSurfaceError" role="alert">The name didn&apos;t match, so nothing was deleted.</p> : null}
      <p className="workspaceSurfaceDanger"><strong>{deleteName}</strong> and its pages and photos will be permanently removed. This cannot be undone.</p>
      <DeleteConfirmationForm action={deleteSiteAction.bind(null, customerId, site.id)} siteName={deleteName} />
    </>
  );

  const dialogs = (
    <>
      <NativeSurface id={domainId} title="Domain" description={site.domain ? `Current address: ${site.domain}` : "Connect a domain you own or find one to register."} initiallyOpen={domainOpen}>
        {domainContent}
      </NativeSurface>
      <NativeSurface id={deleteId} title={`Delete ${deleteName}`} kind="confirm" initiallyOpen={deleteNotice === "plan" || deleteNotice === "name"}>
        {deleteContent}
      </NativeSurface>
    </>
  );

  return (
    <section className="workspace">
      <h1 className="sr-only">Website editor</h1>
      {notice === "done" ? <p className="notice">Your plan is active. Connecting your domain is the next step.</p> : null}
      {notice === "cancelled" ? <p className="notice">Checkout was cancelled. Your site stays online for free.</p> : null}
      {previewNote ? <p className="notice" role="status">{previewNote}</p> : null}
      <WorkspaceSurfaces
        site={<SiteFrame url={site.url} version={version} working={working} preview={preview} placeholder={placeholder} actions={
          <div className="workspaceToolbarActions">
            {shown ? (
              shown.staged ? (
                <form action={publishRevisionAction.bind(null, customerId, site.id, shown.id)}>
                  <button className="workspaceToolbarButton" type="submit" title={`Publish revision ${shown.short}, the one in this window`}>
                    Publish {shown.short}
                  </button>
                </form>
              ) : (
                <form action={stageRevisionAction.bind(null, customerId, site.id, shown.id)}>
                  <button className="workspaceToolbarButton" type="submit" title="Commit this revision so it can be published">
                    Stage {shown.short}
                  </button>
                </form>
              )
            ) : null}
            {back ? (
              <form action={rollbackReleaseAction.bind(null, customerId, site.id, back.id)}>
                <button className="workspaceToolbarButton" type="submit" title="Put the release before this one back">
                  Roll back
                </button>
              </form>
            ) : null}
            {preview ? (
              <a
                className="workspaceToolbarButton"
                href={preview.src}
                target="_blank"
                rel="noreferrer"
                title="Open this preview on its own page, full screen"
              >
                Open preview ↗
              </a>
            ) : null}
            <SurfaceTrigger target={domainId} className="workspaceToolbarButton">{site.domain || (paying ? "Domain settings" : "Domain")}</SurfaceTrigger>
            <details className="workspaceOptions">
              <summary aria-label="Site options">Site options</summary>
              <SurfaceTrigger target={deleteId} destructive>Delete site…</SurfaceTrigger>
            </details>
          </div>
        } />}
        conversation={<WebmasterChat customerId={customerId} site={site} messages={messages} publishes={publishes} snapshots={snapshots} sandbox={sandbox} />}
        dialogs={dialogs}
      />
    </section>
  );
}
