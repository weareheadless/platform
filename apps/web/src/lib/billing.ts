/**
 * Billing: one plan, paid in Stripe. Building and previewing a site are free; anything that
 * changes the live site (publish, undo, restore) needs an active subscription. The operator
 * is never asked.
 *
 * Shell configuration, the same for every customer: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
 * (secrets) and STRIPE_PRICE_ID (the plan). Per customer there is only the mapping Stripe
 * issued (its customer and subscription ids), in `subscriptions`.
 */
import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { requireSetting } from "./env";
import type { Session } from "./session";

export type Subscription = {
  customer_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: number;
};

/** Stripe statuses that let a site go live. */
const PAYING = new Set(["active", "trialing"]);

export const isPaying = (subscription: Subscription | null) => Boolean(subscription && PAYING.has(subscription.status));

function form(params: Record<string, string | number | boolean | undefined>): string {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
}

export async function stripe<T>(method: "GET" | "POST", path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const key = await requireSetting("STRIPE_SECRET_KEY");
  const query = method === "GET" && Object.keys(params).length ? `?${form(params)}` : "";
  const response = await fetch(`https://api.stripe.com/v1${path}${query}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded", "stripe-version": "2025-08-27.basil" },
    body: method === "POST" ? form(params) : undefined,
  });
  const body = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(`Stripe ${path}: ${body.error?.message ?? response.status}`);
  return body;
}

export async function readSubscription(database: D1Database, customerId: string): Promise<Subscription | null> {
  return first<Subscription>(database.prepare("SELECT * FROM subscriptions WHERE customer_id = ?1").bind(customerId));
}

/** True when this session may change the live site of this customer. */
export async function canGoLive(database: D1Database, session: Session, customerId: string): Promise<boolean> {
  if (session.role === "operator") return true;
  return isPaying(await readSubscription(database, customerId));
}

export async function stripeCustomerFor(database: D1Database, customerId: string): Promise<string> {
  const existing = await readSubscription(database, customerId);
  if (existing) return existing.stripe_customer_id;
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  const created = await stripe<{ id: string }>("POST", "/customers", { name: customer?.name ?? customerId, "metadata[customer_id]": customerId });
  await database
    .prepare("INSERT INTO subscriptions (customer_id, stripe_customer_id, status, updated_at) VALUES (?1, ?2, 'none', ?3) ON CONFLICT(customer_id) DO NOTHING")
    .bind(customerId, created.id, nowIso())
    .run();
  return (await readSubscription(database, customerId))!.stripe_customer_id;
}

/** A Stripe Checkout page for the plan; it comes back to the customer's Website page. */
export async function checkoutUrl(database: D1Database, customerId: string, origin: string): Promise<string> {
  const back = `${origin}/c/${customerId}/opportunities`;
  const session = await stripe<{ url: string }>("POST", "/checkout/sessions", {
    mode: "subscription",
    customer: await stripeCustomerFor(database, customerId),
    client_reference_id: customerId,
    "line_items[0][price]": await requireSetting("STRIPE_PRICE_ID"),
    "line_items[0][quantity]": 1,
    "subscription_data[metadata][customer_id]": customerId,
    allow_promotion_codes: true,
    success_url: `${back}?billing=done&cs={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?billing=cancelled`,
  });
  return session.url;
}

/** Stripe's billing portal: change card, see invoices, cancel. */
export async function portalUrl(database: D1Database, customerId: string, origin: string): Promise<string | null> {
  const subscription = await readSubscription(database, customerId);
  if (!subscription) return null;
  const session = await stripe<{ url: string }>("POST", "/billing_portal/sessions", {
    customer: subscription.stripe_customer_id,
    return_url: `${origin}/c/${customerId}/opportunities`,
  });
  return session.url;
}

type StripeSubscription = {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end: boolean;
  metadata?: Record<string, string>;
  items?: { data?: { current_period_end?: number }[] };
  current_period_end?: number;
};

/** Store Stripe's view of a subscription on the customer it belongs to. */
export async function applySubscription(database: D1Database, subscription: StripeSubscription): Promise<void> {
  const periodEnd = subscription.items?.data?.[0]?.current_period_end ?? subscription.current_period_end;
  const row = await first<{ customer_id: string }>(
    database.prepare("SELECT customer_id FROM subscriptions WHERE stripe_customer_id = ?1").bind(subscription.customer),
  );
  const customerId = row?.customer_id ?? subscription.metadata?.customer_id;
  if (!customerId) {
    console.warn("[billing] subscription for an unknown Stripe customer", subscription.customer);
    return;
  }
  await database
    .prepare(
      `INSERT INTO subscriptions (customer_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(customer_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id, stripe_subscription_id = excluded.stripe_subscription_id,
         status = excluded.status, current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end, updated_at = excluded.updated_at`,
    )
    .bind(
      customerId,
      subscription.customer,
      subscription.id,
      subscription.status,
      periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      subscription.cancel_at_period_end ? 1 : 0,
      nowIso(),
    )
    .run();
}

/** On return from Checkout: record the subscription now instead of waiting for the webhook. */
export async function recordCheckout(database: D1Database, customerId: string, checkoutSessionId: string): Promise<void> {
  const session = await stripe<{ client_reference_id: string | null; subscription: StripeSubscription | null }>(
    "GET",
    `/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`,
    { "expand[]": "subscription" },
  );
  if (session.client_reference_id !== customerId || !session.subscription) return;
  await applySubscription(database, session.subscription);
}

/** Verify a webhook's Stripe-Signature header (HMAC-SHA-256 of "t.payload"), 5-minute tolerance. */
export async function verifyWebhook(payload: string, header: string | null): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=") as [string, string]));
  const signatures = header
    .split(",")
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3));
  const timestamp = Number(parts.t);
  if (!timestamp || !signatures.length || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(await requireSetting("STRIPE_WEBHOOK_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`)));
  const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return signatures.some((signature) => {
    if (signature.length !== expected.length) return false;
    let difference = 0;
    for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
    return difference === 0;
  });
}
