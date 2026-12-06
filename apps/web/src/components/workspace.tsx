import { checkDomainAction, connectDomainAction, disconnectDomainAction, manageBillingAction, subscribeAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { planPrice } from "@/components/plan-note";
import { SiteFrame } from "@/components/site-frame";
import { isWorking, WebmasterChat } from "@/components/webmaster-chat";
import { isPaying, type Subscription } from "@/lib/billing";
import { db } from "@/lib/db";
import { refreshSiteDomain } from "@/lib/domain";
import type { PublishEvent } from "@/lib/site-publish";
import type { SiteRow } from "@/lib/sites";
import type { SnapshotRow } from "@/lib/snapshots";
import type { StoredMessage } from "@/lib/webmaster";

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
}) {
  const paying = isPaying(subscription);
  const price = paying ? null : await planPrice().catch(() => null);
  const working = isWorking(site, messages);
  // Changes the frame must show: anything that went live, any new message.
  const version = `${publishes[0]?.id ?? "0"}-${messages.length}`;
  // A connection in progress is checked each time the page draws (one cheap call).
  const domainState = paying && site.domain_id && site.domain_status !== "active" ? await refreshSiteDomain(await db(), site).catch(() => null) : null;
  const status = domainState?.status ?? site.domain_status;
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
                <ActionButton action={checkDomainAction.bind(null, customerId)} label="Check again" busy="Checking…" />
              </>
            ) : (
              <form action={connectDomainAction.bind(null, customerId)} className="domain-form">
                <p className="pop-eyebrow">Connect your domain</p>
                <label className="domain-label">
                  <span className="muted small">Your domain</span>
                  <input name="domain" className="chat-input" placeholder="www.yourbusiness.com" autoComplete="off" required />
                </label>
                <button className="btn btn-small" type="submit">
                  Connect
                </button>
              </form>
            )}
            {site.domain ? <ActionButton action={disconnectDomainAction.bind(null, customerId)} label="Disconnect this domain" busy="Disconnecting…" variant="quiet" /> : null}
            <p className="muted small">
              Plan active{subscription!.cancel_at_period_end ? ` until ${date(subscription!.current_period_end)}` : subscription!.current_period_end ? `; renews ${date(subscription!.current_period_end)}` : ""}.
            </p>
            <ActionButton action={manageBillingAction.bind(null, customerId)} label="Manage billing" busy="Opening…" variant="quiet" />
          </>
        ) : (
          <>
            <p className="pop-eyebrow">Free while you build</p>
            <p>Your site is online at this address and you can change it as much as you like.</p>
            <p className="muted">To use your own address, like yourbusiness.com, start your plan{price ? `: ${price}` : ""}. Cancel any time.</p>
            <ActionButton action={subscribeAction.bind(null, customerId)} label="Start my plan" busy="Opening…" />
          </>
        )}
      </div>
    </details>
  );
  return (
    <section className="workspace">
      {notice === "done" ? <p className="notice">Your plan is active. Connecting your domain is the next step.</p> : null}
      {notice === "cancelled" ? <p className="notice">No payment was taken. Your site stays online for free.</p> : null}
      <SiteFrame url={site.url} version={version} working={working} actions={domain} />
      <WebmasterChat customerId={customerId} site={site} messages={messages} publishes={publishes} snapshots={snapshots} />
    </section>
  );
}
