import { manageBillingAction, subscribeAction } from "@/app/c/[customerId]/opportunities/site-actions";
import { ActionButton } from "@/components/action-button";
import { isPaying, stripe, type Subscription } from "@/lib/billing";
import { requireSetting } from "@/lib/env";

let priceLabel: Promise<string> | null = null;

/** The plan's price as Stripe has it, read once per isolate. */
export function planPrice(): Promise<string> {
  priceLabel ??= (async () => {
    const price = await stripe<{ unit_amount: number; currency: string; recurring?: { interval: string } }>("GET", `/prices/${await requireSetting("STRIPE_PRICE_ID")}`);
    const amount = new Intl.NumberFormat("en", { style: "currency", currency: price.currency.toUpperCase(), maximumFractionDigits: price.unit_amount % 100 ? 2 : 0 }).format(price.unit_amount / 100);
    return `${amount} ${price.currency.toUpperCase()} a ${price.recurring?.interval ?? "month"}`;
  })().catch((error) => {
    priceLabel = null;
    throw error;
  });
  return priceLabel;
}

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" }) : "");

/**
 * The site is free to build and change. The plan pays for a custom domain, not publishing.
 */
export async function PlanNote({ customerId, siteId, subscription, notice }: { customerId: string; siteId: string; subscription: Subscription | null; notice?: "done" | "cancelled" }) {
  const price = await planPrice().catch(() => null);
  if (isPaying(subscription)) {
    return (
      <section className="panel plan-note">
        {notice === "done" ? <p className="plan-note__ok">Your plan is active. You can now connect your domain.</p> : null}
        <p>
          Your plan is active{subscription!.cancel_at_period_end ? `, and ends on ${date(subscription!.current_period_end)}` : subscription!.current_period_end ? `; it renews on ${date(subscription!.current_period_end)}` : ""}.
        </p>
        <ActionButton action={manageBillingAction.bind(null, customerId, siteId)} label="Manage billing" busy="Opening…" variant="quiet" />
      </section>
    );
  }
  return (
    <section className="panel plan-note">
      {notice === "cancelled" ? <p>No payment was taken. Your site and your changes are still here.</p> : null}
      <p>
        Your site is online. {price ? `The plan for your own domain costs ${price} per site.` : "Review the price for this site at checkout before you confirm."} Cancel any time.
      </p>
      <ActionButton action={subscribeAction.bind(null, customerId, siteId)} label="Start my plan" busy="Opening…" />
    </section>
  );
}
