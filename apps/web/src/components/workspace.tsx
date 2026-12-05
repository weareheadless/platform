import { manageBillingAction, subscribeAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { planPrice } from "@/components/plan-note";
import { SiteFrame } from "@/components/site-frame";
import { isWorking, WebmasterChat } from "@/components/webmaster-chat";
import { isPaying, type Subscription } from "@/lib/billing";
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
}: {
  customerId: string;
  site: SiteRow;
  messages: StoredMessage[];
  publishes: PublishEvent[];
  snapshots: SnapshotRow[];
  subscription: Subscription | null;
  notice?: "done" | "cancelled";
}) {
  const paying = isPaying(subscription);
  const price = paying ? null : await planPrice().catch(() => null);
  const working = isWorking(site, messages);
  // Changes the frame must show: anything that went live, any new message.
  const version = `${publishes[0]?.id ?? "0"}-${messages.length}`;
  return (
    <section className="workspace">
      <header className="ws-bar">
        <span className="ws-online" title="Anyone can visit this address">
          <span className="ws-dot" aria-hidden="true" /> Online
        </span>
        <a className="ws-address" href={site.url} target="_blank" rel="noreferrer">
          {site.url.replace(/^https:\/\//, "")}
        </a>
        <details className="ws-menu">
          <summary className="btn btn-small">{paying ? "Your domain" : "Use my own domain"}</summary>
          <div className="ws-pop">
            {paying ? (
              <>
                <p>
                  Your plan is active{subscription!.cancel_at_period_end ? ` and ends on ${date(subscription!.current_period_end)}` : subscription!.current_period_end ? `; it renews on ${date(subscription!.current_period_end)}` : ""}.
                </p>
                <p className="muted small">Connecting your domain is the next step; we&apos;ll guide you here.</p>
                <ActionButton action={manageBillingAction.bind(null, customerId)} label="Manage billing" busy="Opening…" variant="quiet" />
              </>
            ) : (
              <>
                <p>Your site is online for free at this address, and you can change it as much as you like.</p>
                <p>To use your own address, like yourbusiness.com, start your plan{price ? `: ${price}` : ""}. Cancel any time.</p>
                <ActionButton action={subscribeAction.bind(null, customerId)} label="Start my plan" busy="Opening…" />
              </>
            )}
          </div>
        </details>
        <details className="ws-menu ws-more">
          <summary className="btn-quiet" aria-label="More">•••</summary>
          <div className="ws-pop">
            <p className="muted small">The advanced editor is the full content manager behind your site: every page, photo and setting, edited by hand. It opens in a new tab.</p>
            <a className="btn-quiet" href={`/c/${customerId}/editor`} target="_blank" rel="noreferrer">
              Open the advanced editor ↗
            </a>
          </div>
        </details>
      </header>
      {notice === "done" ? <p className="ws-notice">Your plan is active. Connecting your domain is the next step.</p> : null}
      {notice === "cancelled" ? <p className="ws-notice">No payment was taken. Your site stays online for free.</p> : null}
      <div className="ws-grid">
        <WebmasterChat customerId={customerId} site={site} messages={messages} publishes={publishes} snapshots={snapshots} />
        <SiteFrame url={site.url} version={version} working={working} />
      </div>
    </section>
  );
}
