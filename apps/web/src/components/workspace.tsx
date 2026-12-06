import { buyDomainAction, checkDomainAction, connectDomainAction, deleteSiteAction, disconnectDomainAction, manageBillingAction, searchDomainAction, subscribeAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { planPrice } from "@/components/plan-note";
import { SiteFrame } from "@/components/site-frame";
import { isWorking, WebmasterChat } from "@/components/webmaster-chat";
import { isPaying, type Subscription } from "@/lib/billing";
import { db } from "@/lib/db";
import { readDomainPurchase, readOwnedDomain } from "@/lib/domain-purchase";
import { refreshSiteDomain } from "@/lib/domain";
import type { PublishEvent } from "@/lib/site-publish";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
import type { StoredMessage } from "@/lib/webmaster";
import type { DomainCheck } from "@platform/sites";

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" }) : "");

/**
 * The one screen a customer works in: the chat on the left, their live site on the right.
 * The site is online and free to change; the plan is for using their own domain.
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
  // Changes the frame must show: anything that went live, any new message.
  const version = `${publishes[0]?.id ?? "0"}-${messages.length}`;
  // A connection in progress is checked each time the page draws (one cheap call).
  const domainState = paying && site.domain_id && site.domain_status !== "active" ? await refreshSiteDomain(await db(), site).catch(() => null) : null;
  // The latest domain bought from us for this site, whatever became of it.
  const purchase = paying ? await readDomainPurchase(await db(), site.id).catch(() => null) : null;
  const status = domainState?.status ?? site.domain_status;
  // A purchase is in flight only while its row says so: registering, registered-but-not-connected,
  // or pending with Stripe's subscription recorded (paid, fulfil not finished). A pending row with
  // no subscription is a Checkout the owner abandoned, not a purchase.
  const inFlight =
    purchase && (purchase.status === "registering" || purchase.status === "registered" || (purchase.status === "pending" && purchase.stripe_subscription_id)) ? purchase : null;
  // The row describes the domain the site is on right now.
  const boughtHere = purchase && purchase.status !== "failed" && site.domain === purchase.domain_name ? purchase : null;
  // A bought domain the owner disconnected is still theirs and still billed: offer it back. The
  // newest row is usually that one; when it is not (a failed purchase for another name), the
  // last registered or connected row for this site is read instead.
  const reconnect =
    paying && !site.domain
      ? purchase && (purchase.status === "connected" || purchase.status === "registered")
        ? purchase
        : await readOwnedDomain(await db(), site.id).catch(() => null)
      : null;
  const availableOptions = (domainResults ?? []).filter((option) => option.available && option.pricing);
  // A purchase that failed after payment. It is a fact the owner must see wherever it happened,
  // so it is rendered in its own branch and again beside a live domain.
  const failure =
    purchase?.status === "failed" ? (
      <>
        <p className="pop-eyebrow">We couldn't register {purchase.domain_name}</p>
        <p className="pop-error">{purchase.error}</p>
        <p className="muted small">
          You've been charged, and we'll put it right — your site stays online at its current address. We won't retry this on our own.
        </p>
      </>
    ) : null;
  // The connect form and the buy search: the ways to a domain when the site has none connected.
  const domainForms = (
    <>
      <form action={connectDomainAction.bind(null, customerId, site.id)} className="domain-form">
        <p className="pop-eyebrow">Connect your domain</p>
        <label className="domain-label">
          <span className="muted small">Your domain</span>
          <input name="domain" className="chat-input" placeholder="www.yourbusiness.com" autoComplete="off" required />
        </label>
        <button className="btn btn-small" type="submit">
          Connect
        </button>
      </form>
      <form action={searchDomainAction.bind(null, customerId, site.id)} className="domain-form">
        <p className="pop-eyebrow">Or buy one from us</p>
        <label className="domain-label">
          <span className="muted small">A name for your business</span>
          <input name="q" className="chat-input" placeholder="yourbusiness" autoComplete="off" required defaultValue={domainSearch ?? ""} />
        </label>
        <button className="btn btn-small" type="submit">
          Search
        </button>
      </form>
      {domainSearch ? (
        domainResults === null ? (
          <p className="muted small">Couldn't search right now. Try again in a moment.</p>
        ) : availableOptions.length ? (
          <form action={buyDomainAction.bind(null, customerId, site.id)} className="domain-form">
            <ul className="domain-options">
              {availableOptions.map((option) => (
                <li key={option.name}>
                  <button className="btn btn-small" type="submit" name="domain" value={option.name}>
                    Buy {option.name} — ${option.pricing!.ownerPrice.toFixed(2)}/year
                  </button>
                </li>
              ))}
            </ul>
            <label className="domain-terms">
              <input type="checkbox" name="agree" value="yes" required />
              <span>
                I agree to the{" "}
                <a href="https://www.cloudflare.com/domain-registration-agreement/" target="_blank" rel="noreferrer">
                  domain registration terms
                </a>
                .
              </span>
            </label>
          </form>
        ) : (
          <p className="muted small">No domains available for that name. Try another word.</p>
        )
      ) : null}
    </>
  );
  const domain = (
    <details className="pop-anchor" open={domainOpen}>
      <summary className="btn btn-small">
        {status === "active" ? site.domain : paying ? "Your domain" : "Use my own domain"}
      </summary>
      <div className="pop">
        {paying ? (
          <>
            {domainError ? <p className="pop-error">{domainError}</p> : null}
            {status === "active" ? (
              <>
                <p className="pop-eyebrow">Live on your domain</p>
                <p>
                  Your site is at{" "}
                  <a href={`https://${site.domain}`} target="_blank" rel="noreferrer">
                    {site.domain}
                  </a>
                  . Its weareheadless address now sends visitors there.
                </p>
                {failure}
              </>
            ) : boughtHere ? (
              <>
                <p className="pop-eyebrow">{status === "failed" ? "Couldn't connect" : "Connecting your domain"}</p>
                <p>
                  Your domain <strong>{site.domain}</strong> is registered. We're pointing it at your site automatically.
                </p>
                {boughtHere.note ? <p className="muted small">{boughtHere.note}</p> : null}
                <p className="muted small">It usually takes a few minutes. Your site stays online at its current address meanwhile.</p>
                <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check again" busy="Checking…" />
              </>
            ) : site.domain ? (
              <>
                <p className="pop-eyebrow">{status === "failed" ? "Couldn't connect" : "Waiting for your domain"}</p>
                <p>
                  At the company where you bought <strong>{site.domain}</strong>, open its DNS settings and add {(domainState?.records.length ?? 1) > 1 ? "these records" : "this record"}:
                </p>
                <ul className="dns-records">
                  {(domainState?.records ?? []).map((record) => (
                    <li key={`${record.type}${record.name}`}>
                      <span className="dns-type">{record.type}</span>
                      <code>{record.name}</code>
                      <span className="muted">→</span>
                      <code>{record.value}</code>
                      <span className="muted small">{record.why}</span>
                    </li>
                  ))}
                </ul>
                {domainState?.problems.length ? <p className="muted small">{domainState.problems.join(" ")}</p> : null}
                <p className="muted small">It usually takes a few minutes, sometimes up to a day. Your site stays online at its current address meanwhile.</p>
                <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check again" busy="Checking…" />
                {failure ? (
                  <>
                    <p className="pop-eyebrow">{purchase!.domain_name}</p>
                    {failure}
                  </>
                ) : null}
              </>
            ) : inFlight ? (
              <>
                <p className="pop-eyebrow">Buying {inFlight.domain_name}</p>
                <p>
                  We've taken your payment and are registering <strong>{inFlight.domain_name}</strong>. This usually takes a few seconds.
                </p>
                {inFlight.registration_state ? <p className="muted small">Status: {inFlight.registration_state}.</p> : null}
                {inFlight.note ? <p className="muted small">{inFlight.note}</p> : null}
                <ActionButton action={checkDomainAction.bind(null, customerId, site.id)} label="Check again" busy="Checking…" />
              </>
            ) : (
              <>
                {failure}
                {reconnect ? (
                  <>
                    <p className="pop-eyebrow">Your domain {reconnect.domain_name}</p>
                    <p className="muted small">It's registered and paid for; it isn't connected to your site right now.</p>
                    <form action={connectDomainAction.bind(null, customerId, site.id)} className="inline-form">
                      <input type="hidden" name="domain" value={reconnect.domain_name} />
                      <button className="btn btn-small" type="submit">
                        Reconnect {reconnect.domain_name}
                      </button>
                    </form>
                  </>
                ) : null}
                {domainForms}
              </>
            )}
            {site.domain ? <ActionButton action={disconnectDomainAction.bind(null, customerId, site.id)} label="Disconnect this domain" busy="Disconnecting…" variant="quiet" /> : null}
            <p className="muted small">
              Plan active{subscription!.cancel_at_period_end ? ` until ${date(subscription!.current_period_end)}` : subscription!.current_period_end ? `; renews ${date(subscription!.current_period_end)}` : ""}.
            </p>
            <ActionButton action={manageBillingAction.bind(null, customerId, site.id)} label="Manage billing" busy="Opening…" variant="quiet" />
          </>
        ) : (
          <>
            <p className="pop-eyebrow">Free while you build</p>
            <p>Your site is online at this address and you can change it as much as you like.</p>
            <p className="muted">To use your own address, like yourbusiness.com, start your plan{price ? `: ${price}` : ""}. Cancel any time.</p>
            <ActionButton action={subscribeAction.bind(null, customerId, site.id)} label="Start my plan" busy="Opening…" />
          </>
        )}
      </div>
    </details>
  );
  // Deleting the site: the owner types its name back. A site with an active plan is refused.
  const deleteSite = (
    <details className="pop-anchor">
      <summary className="btn btn-small">Delete this site</summary>
      <div className="pop">
        {deleteNotice === "plan" ? <p className="pop-error">This site has an active plan. Cancel its plan first, then you can delete it.</p> : null}
        {deleteNotice === "name" ? <p className="pop-error">The name didn&apos;t match, so nothing was deleted.</p> : null}
        <p className="pop-eyebrow">Delete this site</p>
        <p>
          This removes <strong>{site.name ?? site.id}</strong>, its pages and its photos. It can&apos;t be undone.
        </p>
        <form action={deleteSiteAction.bind(null, customerId, site.id)} className="domain-form">
          <label className="domain-label">
            <span className="muted small">Type the site&apos;s name to confirm</span>
            <input name="confirm" className="chat-input" placeholder={site.name ?? site.id} autoComplete="off" required />
          </label>
          <button className="btn btn-small" type="submit">
            Delete permanently
          </button>
        </form>
      </div>
    </details>
  );
  return (
    <section className="workspace">
      {notice === "done" ? <p className="notice">Your plan is active. Connecting your domain is the next step.</p> : null}
      {notice === "cancelled" ? <p className="notice">No payment was taken. Your site stays online for free.</p> : null}
      <SiteFrame url={site.url} version={version} working={working} actions={<>{domain}{deleteSite}</>} />
      <WebmasterChat customerId={customerId} site={site} messages={messages} publishes={publishes} snapshots={snapshots} />
    </section>
  );
}
