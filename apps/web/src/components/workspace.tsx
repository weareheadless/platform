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
  const domain = (
    <details className="pop-anchor">
      <summary className="btn btn-small">
        {paying ? "Your domain" : "Use my own domain"}
      </summary>
      <div className="pop">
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
