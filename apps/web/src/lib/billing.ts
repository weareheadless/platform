/**
 * Billing: one plan per site, paid in Stripe. Building and previewing a site are free; the plan
 * is what lets a site use its owner's own domain. The operator is never asked.
 *
 * Shell configuration, the same for every customer: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
 * (secrets) and STRIPE_PRICE_ID (the plan). Per account there is the mapping Stripe issued (its
 * customer id); per site there is its subscription row, in `subscriptions` (site_id).
 */
import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { requireSetting } from "./env";
import type { Session } from "./session";

export type Subscription = {
  id: string;
  /** The site this plan is for. Null only for an account row kept before any site exists. */
  site_id: string | null;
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

/** Stripe statuses after which a subscription can never charge again. */
const ENDED = new Set(["canceled", "incomplete_expired"]);

/**
 * The customer's subscriptions that Stripe still holds as live, asked of Stripe rather than read
 * from the row (a row can lag a webhook). A row without a Stripe subscription id was never a paid
 * plan. A subscription Stripe cannot confirm as ended counts as live, so deletion is refused
 * rather than leaving a paid subscription behind.
 */
export async function liveStripeSubscriptions(database: D1Database, customerId: string): Promise<string[]> {
  const rows = await database
    .prepare("SELECT stripe_subscription_id AS id, status FROM subscriptions WHERE customer_id = ?1")
    .bind(customerId)
    .all<{ id: string | null; status: string }>()
    .then((answer) => answer.results ?? []);
  const live: string[] = [];
  for (const row of rows) if (await subscriptionStillLive(row)) live.push(row.id ?? `row:${row.status}`);
  return live;
}

/** One subscription row: live unless it never was a Stripe subscription or Stripe says it ended. */
export async function subscriptionStillLive(row: { id: string | null; status: string }): Promise<boolean> {
  if (!row.id) return PAYING.has(row.status);
  const status = await stripe<{ status?: string }>("GET", `/subscriptions/${encodeURIComponent(row.id)}`)
    .then((subscription) => subscription.status ?? "unknown")
    .catch(() => "unconfirmed");
  return !ENDED.has(status);
}

/** The plan for one site. */
export async function readSiteSubscription(database: D1Database, siteId: string): Promise<Subscription | null> {
  return first<Subscription>(database.prepare("SELECT * FROM subscriptions WHERE site_id = ?1").bind(siteId));
}

/** True when this session may change this site's live site. */
export async function canGoLive(database: D1Database, session: Session, siteId: string): Promise<boolean> {
  if (session.role === "operator") return true;
  return isPaying(await readSiteSubscription(database, siteId));
}

/**
 * The account's Stripe customer. One per account, shared by its sites; read from any of the
 * account's subscription rows, and made in Stripe when the account has none yet. A new customer
 * is recorded on the site's row (status "none"), so the next checkout for any of the account's
 * sites reuses it instead of making a second one.
 */
export async function stripeCustomerFor(database: D1Database, customerId: string, siteId?: string): Promise<string> {
  const existing = await first<{ stripe_customer_id: string }>(
    database.prepare("SELECT stripe_customer_id FROM subscriptions WHERE customer_id = ?1 ORDER BY updated_at DESC LIMIT 1").bind(customerId),
  );
  if (existing) return existing.stripe_customer_id;
  const customer = await first<{ name: string }>(database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId));
  const created = await stripe<{ id: string }>("POST", "/customers", { name: customer?.name ?? customerId, "metadata[customer_id]": customerId });
  if (siteId) {
    await database
      .prepare(
        `INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, status, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'none', ?5)
         ON CONFLICT(site_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id, updated_at = excluded.updated_at`,
      )
      .bind(crypto.randomUUID(), siteId, customerId, created.id, nowIso())
      .run();
  }
  return created.id;
}

/** A Stripe Checkout page for one site's plan; it comes back to that site's workspace. */
export async function checkoutUrl(database: D1Database, customerId: string, siteId: string, origin: string): Promise<string> {
  const back = `${origin}/c/${customerId}/site/${siteId}/edit`;
  const session = await stripe<{ url: string }>("POST", "/checkout/sessions", {
    mode: "subscription",
    customer: await stripeCustomerFor(database, customerId, siteId),
    client_reference_id: customerId,
    "line_items[0][price]": await requireSetting("STRIPE_PRICE_ID"),
    "line_items[0][quantity]": 1,
    "metadata[customer_id]": customerId,
    "metadata[site_id]": siteId,
    "subscription_data[metadata][customer_id]": customerId,
    "subscription_data[metadata][site_id]": siteId,
    allow_promotion_codes: true,
    success_url: `${back}?billing=done&cs={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?billing=cancelled`,
  });
  return session.url;
}

/** Stripe's billing portal for one site's plan: change card, see invoices, cancel. */
export async function portalUrl(database: D1Database, customerId: string, siteId: string, origin: string): Promise<string | null> {
  const subscription = await readSiteSubscription(database, siteId);
  if (!subscription) return null;
  const session = await stripe<{ url: string }>("POST", "/billing_portal/sessions", {
    customer: subscription.stripe_customer_id,
    return_url: `${origin}/c/${customerId}/site/${siteId}/edit`,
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

/** Store Stripe's view of a subscription against the site it is for. */
export async function applySubscription(database: D1Database, subscription: StripeSubscription): Promise<void> {
  const periodEnd = subscription.items?.data?.[0]?.current_period_end ?? subscription.current_period_end;
  const periodEndIso = periodEnd ? new Date(periodEnd * 1000).toISOString() : null;
  const cancel = subscription.cancel_at_period_end ? 1 : 0;
  const siteId = subscription.metadata?.site_id ?? null;
  const customerId =
    subscription.metadata?.customer_id ??
    (await first<{ customer_id: string }>(database.prepare("SELECT customer_id FROM subscriptions WHERE stripe_customer_id = ?1 LIMIT 1").bind(subscription.customer)))?.customer_id;
  if (!customerId) {
    console.warn("[billing] subscription for an unknown Stripe customer", subscription.customer);
    return;
  }
  // One plan per site: the row is keyed by the site the checkout was for.
  if (siteId) {
    await database
      .prepare(
        `INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(site_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id, stripe_subscription_id = excluded.stripe_subscription_id,
           status = excluded.status, current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end, updated_at = excluded.updated_at`,
      )
      .bind(crypto.randomUUID(), siteId, customerId, subscription.customer, subscription.id, subscription.status, periodEndIso, cancel, nowIso())
      .run();
    return;
  }
  // No site named (a legacy or account-level subscription): keep the account's row in step.
  const row = await first<{ id: string }>(database.prepare("SELECT id FROM subscriptions WHERE customer_id = ?1 ORDER BY updated_at DESC LIMIT 1").bind(customerId));
  if (row) {
    await database
      .prepare("UPDATE subscriptions SET stripe_customer_id = ?2, stripe_subscription_id = ?3, status = ?4, current_period_end = ?5, cancel_at_period_end = ?6, updated_at = ?7 WHERE id = ?1")
      .bind(row.id, subscription.customer, subscription.id, subscription.status, periodEndIso, cancel, nowIso())
      .run();
    return;
  }
  await database
    .prepare(
      `INSERT INTO subscriptions (id, site_id, customer_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, cancel_at_period_end, updated_at)
       VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(crypto.randomUUID(), customerId, subscription.customer, subscription.id, subscription.status, periodEndIso, cancel, nowIso())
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
