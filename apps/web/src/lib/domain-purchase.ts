/**
 * Buy a domain from us: Stripe Checkout (yearly), Cloudflare Registrar, then the existing
 * custom-hostname connect. The plan pays for connecting a domain the owner already owns; this
 * is the flow for a domain the owner buys from us instead.
 *
 * One registrant, the owner, from what Stripe Checkout collected (name, email, phone, billing
 * address). The webhook and the checkout return both fulfil the same purchase, so the register
 * step is idempotent: the domain name is the row's key, a DB claim lets exactly one fulfiller
 * proceed, and Cloudflare's "already registered" answer is read as success on a re-run. A failure
 * after payment is recorded on the row and shown; it is never retried silently.
 */
import {
  CloudflareError,
  pointBoughtDomain,
  registerDomain,
  registrationStatus,
  REGISTRAR_MODE,
  searchDomains,
  type Cloudflare,
  type RegistrantContact,
  type RegistrationWorkflow,
} from "@platform/sites";

import { stripe, stripeCustomerFor } from "./billing";
import type { D1Database } from "./d1";
import { first, isoMinutesAgo, nowIso } from "./db";
import { connectSiteDomain } from "./domain";
import { formatE164Phone } from "./phone";
import { readSiteById, sitesCloudflare } from "./sites";

export type DomainPurchaseStatus = "pending" | "registering" | "registered" | "connected" | "failed";

export type DomainPurchaseRow = {
  domain_name: string;
  site_id: string;
  customer_id: string;
  status: DomainPurchaseStatus;
  stripe_subscription_id: string | null;
  stripe_customer_id: string | null;
  /** The Checkout session that started this purchase: it holds what Checkout collected. */
  checkout_session_id: string | null;
  cost_cents: number | null;
  price_cents: number | null;
  registration_state: string | null;
  registrant_name: string | null;
  registrant_email: string | null;
  terms_accepted_at: string | null;
  note: string | null;
  error: string | null;
  updated_at: string;
};

export async function readDomainPurchase(database: D1Database, siteId: string): Promise<DomainPurchaseRow | null> {
  // The newest row for the site: a site may have bought one domain, disconnected it, bought
  // another. `created_at` has second precision, so `rowid` breaks the tie (insertion order).
  return first<DomainPurchaseRow>(
    database.prepare("SELECT * FROM site_domains_bought WHERE site_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(siteId),
  );
}

/**
 * The newest domain this site owns and that is not connected right now (a bought domain the owner
 * disconnected, or one a re-run is about to reconnect). Still theirs and still billed, so the
 * popover offers it back.
 */
export async function readOwnedDomain(database: D1Database, siteId: string): Promise<DomainPurchaseRow | null> {
  return first<DomainPurchaseRow>(
    database
      .prepare("SELECT * FROM site_domains_bought WHERE site_id = ?1 AND status IN ('registered','connected') ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .bind(siteId),
  );
}

/** Suggest domains for the popover's search box. */
export async function searchDomainOptions(query: string): Promise<ReturnType<typeof searchDomains>> {
  return searchDomains(await sitesCloudflare(), query, 6);
}

/**
 * A Stripe Checkout page for one bought domain: a yearly subscription item priced with
 * `price_data`, the owner's name/email/phone/billing address collected for the registrant.
 *
 * Checkout keeps what it collects on the session, not on the customer, unless the session asks it
 * to copy it over: `customer_update` is that ask, and the session id is recorded on the purchase
 * row because what Checkout collected is read back from there when the customer lacks it.
 */
export async function domainCheckoutUrl(
  database: D1Database,
  customerId: string,
  siteId: string,
  domain: string,
  costCents: number,
  priceCents: number,
  termsAcceptedAt: string,
  origin: string,
): Promise<string> {
  const back = `${origin}/c/${customerId}/site/${siteId}/edit`;
  const session = await stripe<{ id: string; url: string }>("POST", "/checkout/sessions", {
    mode: "subscription",
    customer: await stripeCustomerFor(database, customerId, siteId),
    client_reference_id: customerId,
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][product_data][name]": `Domain ${domain}`,
    "line_items[0][price_data][recurring][interval]": "year",
    "line_items[0][price_data][unit_amount]": priceCents,
    "line_items[0][quantity]": 1,
    "phone_number_collection[enabled]": true,
    billing_address_collection: "required",
    // Copy the collected name and billing address onto the customer. Stripe's `customer_update`
    // knows only address, name and shipping (not phone), so the collected phone is read from the
    // session's `customer_details` instead.
    "customer_update[address]": "auto",
    "customer_update[name]": "auto",
    "metadata[customer_id]": customerId,
    "metadata[site_id]": siteId,
    "metadata[domain]": domain,
    "metadata[kind]": "domain",
    "metadata[price_cents]": priceCents,
    "metadata[cost_cents]": costCents,
    "metadata[terms_accepted_at]": termsAcceptedAt,
    "subscription_data[metadata][customer_id]": customerId,
    "subscription_data[metadata][site_id]": siteId,
    "subscription_data[metadata][domain]": domain,
    "subscription_data[metadata][kind]": "domain",
    "subscription_data[metadata][price_cents]": priceCents,
    "subscription_data[metadata][cost_cents]": costCents,
    "subscription_data[metadata][terms_accepted_at]": termsAcceptedAt,
    success_url: `${back}?domain_bought=done&cs={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?domain_bought=cancelled`,
  });
  // The row exists before Checkout starts (buyDomainAction records the intent), so the webhook,
  // which never sees a session id, can find what Checkout collected.
  await rememberCheckoutSession(database, domain, session.id);
  return session.url;
}

/**
 * Record which Checkout session this purchase came from. Best effort: the session copy of the
 * registrant is a fallback (the session's own `customer_update` is the primary source), so a
 * database that has not had migration 0016 applied yet must not break the purchase.
 */
async function rememberCheckoutSession(database: D1Database, domain: string, checkoutSessionId: string): Promise<void> {
  try {
    await database
      .prepare("UPDATE site_domains_bought SET checkout_session_id = ?2, updated_at = ?3 WHERE domain_name = ?1")
      .bind(domain, checkoutSessionId, nowIso())
      .run();
  } catch (error) {
    console.error("[domain] could not record the checkout session (is migration 0016 applied?)", error);
  }
}

/** A Stripe subscription as the webhook or the checkout return sees it. */
type StripeSubscription = {
  id: string;
  customer: string;
  status: string;
  metadata?: Record<string, string>;
};

/** On return from the domain Checkout: fulfil now instead of waiting for the webhook. */
export async function recordDomainCheckout(database: D1Database, customerId: string, checkoutSessionId: string): Promise<void> {
  const session = await stripe<{ client_reference_id: string | null; subscription: StripeSubscription | null }>(
    "GET",
    `/checkout/sessions/${encodeURIComponent(checkoutSessionId)}`,
    { "expand[]": "subscription" },
  );
  if (session.client_reference_id !== customerId || !session.subscription) return;
  await fulfillDomainSubscription(database, session.subscription, checkoutSessionId);
}

/** A domain subscription arrived (webhook): register the domain and connect it, once. */
export async function fulfillDomainSubscription(database: D1Database, subscription: StripeSubscription, checkoutSessionId?: string): Promise<void> {
  const meta = subscription.metadata ?? {};
  if (meta.kind !== "domain") return;
  const customerId = meta.customer_id;
  const siteId = meta.site_id;
  const domain = meta.domain;
  if (!customerId || !siteId || !domain) {
    console.warn("[domain] subscription without customer/site/domain", subscription.id);
    return;
  }
  await fulfillDomainPurchase(database, {
    customerId,
    siteId,
    domain,
    stripeCustomerId: subscription.customer,
    stripeSubscriptionId: subscription.id,
    priceCents: meta.price_cents ? Number(meta.price_cents) : null,
    costCents: meta.cost_cents ? Number(meta.cost_cents) : null,
    termsAcceptedAt: meta.terms_accepted_at ?? null,
    checkoutSessionId: checkoutSessionId ?? null,
  });
}

/**
 * Re-drive a purchase left mid-flight (the popover's "Check again"). Idempotent: a done or
 * failed purchase is left alone, and the fulfil steps are safe to repeat.
 */
export async function resumeDomainPurchase(database: D1Database, customerId: string, siteId: string): Promise<void> {
  const site = await readSiteById(database, siteId);
  if (!site || site.customer_id !== customerId) return;
  const row = await readDomainPurchase(database, site.id);
  if (!row || row.status === "connected" || row.status === "failed") return;
  if (!row.stripe_customer_id || !row.stripe_subscription_id) return; // checkout not finished yet
  await fulfillDomainPurchase(database, {
    customerId,
    siteId: site.id,
    domain: row.domain_name,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    priceCents: row.price_cents,
    costCents: row.cost_cents,
    termsAcceptedAt: row.terms_accepted_at,
    checkoutSessionId: row.checkout_session_id ?? null,
  });
}

async function fulfillDomainPurchase(
  database: D1Database,
  input: {
    customerId: string;
    siteId: string;
    domain: string;
    stripeCustomerId: string;
    stripeSubscriptionId: string;
    priceCents: number | null;
    costCents: number | null;
    termsAcceptedAt: string | null;
    checkoutSessionId: string | null;
  },
): Promise<void> {
  const { customerId, siteId, domain, stripeCustomerId, stripeSubscriptionId, priceCents, costCents, termsAcceptedAt, checkoutSessionId } = input;
  const read = () => first<DomainPurchaseRow>(database.prepare("SELECT * FROM site_domains_bought WHERE domain_name = ?1").bind(domain));

  // The checkout return and the webhook can arrive in either order; record the Stripe ids first.
  await database
    .prepare(
      `UPDATE site_domains_bought
          SET stripe_subscription_id = COALESCE(stripe_subscription_id, ?2),
              stripe_customer_id = COALESCE(stripe_customer_id, ?3),
              cost_cents = COALESCE(cost_cents, ?4),
              price_cents = COALESCE(price_cents, ?5),
              terms_accepted_at = COALESCE(terms_accepted_at, ?6),
              updated_at = ?7
        WHERE domain_name = ?1`,
    )
    .bind(domain, stripeSubscriptionId, stripeCustomerId, costCents, priceCents, termsAcceptedAt, nowIso())
    .run();

  let row = await read();
  if (!row) {
    await database
      .prepare(
        `INSERT INTO site_domains_bought (domain_name, site_id, customer_id, status, stripe_subscription_id, stripe_customer_id, cost_cents, price_cents, terms_accepted_at, updated_at)
         VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(domain_name) DO NOTHING`,
      )
      .bind(domain, siteId, customerId, stripeSubscriptionId, stripeCustomerId, costCents, priceCents, termsAcceptedAt, nowIso())
      .run();
    row = await read();
  }
  if (!row) throw new Error("could not record the domain purchase");
  // The session that collected the registrant: from the caller (the checkout return), else the
  // one recorded when Checkout started (the webhook's path).
  const sessionId = checkoutSessionId ?? row.checkout_session_id ?? null;
  if (sessionId && row.checkout_session_id !== sessionId) await rememberCheckoutSession(database, domain, sessionId);

  // Never register without payment: the first invoice must be paid. The webhook, the return
  // handler and "Check again" all funnel here, so this is the single gate.
  const subscription = await stripe<{ status: string }>("GET", `/subscriptions/${encodeURIComponent(stripeSubscriptionId)}`);
  if (subscription.status !== "active") {
    if (subscription.status === "canceled") await endBoughtDomain(database, row, domain);
    return; // leave the row pending; never register an unpaid domain
  }

  if (row.status === "connected") return;
  if (row.status === "failed") return; // a failure is shown, not retried

  const cf = await sitesCloudflare();

  // Register, unless a prior run already did. The claim is exclusive: only 'pending' — or a
  // 'registering' row that has been silent for 3+ minutes (a cut-off run) — moves to
  // 'registering', so a webhook and a return firing together never both register.
  if (row.status !== "registered") {
    const claimed = await database
      .prepare(
        "UPDATE site_domains_bought SET status = 'registering', updated_at = ?2 WHERE domain_name = ?1 AND (status = 'pending' OR (status = 'registering' AND updated_at < ?3))",
      )
      .bind(domain, nowIso(), isoMinutesAgo(3))
      .run();
    if ((claimed.meta?.changes ?? 0) === 0) return; // another fulfiller owns this registration

    try {
      const contact = await readRegistrant(stripeCustomerId, sessionId, stripeSubscriptionId);
      const workflow = await registerAndPoll(cf, domain, contact);

      await database
        .prepare("UPDATE site_domains_bought SET registration_state = ?2, registrant_name = ?3, registrant_email = ?4, updated_at = ?5 WHERE domain_name = ?1")
        .bind(domain, workflow.state, contact.name, contact.email, nowIso())
        .run();

      if (workflow.state !== "succeeded") {
        await fail(database, domain, workflow.problem ?? `Domain registration did not finish (${workflow.state}).`);
        return;
      }

      await database.prepare("UPDATE site_domains_bought SET status = 'registered', updated_at = ?2 WHERE domain_name = ?1").bind(domain, nowIso()).run();
    } catch (error) {
      await fail(database, domain, error instanceof Error ? error.message : String(error));
      return;
    }
  }

  // Connect (idempotent; a re-run whose row is already 'registered' lands here directly).
  try {
    const site = await readSiteById(database, siteId);
    if (!site) throw new Error("the site for this domain is gone");
    // A re-run after a failure (the owner pressed "Check again") connects without re-registering.
    await database.prepare("UPDATE site_domains_bought SET error = NULL, updated_at = ?2 WHERE domain_name = ?1").bind(domain, nowIso()).run();
    const connected = await connectSiteDomain(database, site, domain);
    if (connected.error) throw new Error(connected.error);

    // Point the new zone's apex at the sites zone so the owner has nothing to do. Live only:
    // the sandbox has no zones. A live DNS failure is recorded as a note, not as a failed
    // purchase (the domain is already registered and connected).
    let note: string | null = null;
    if (REGISTRAR_MODE === "live") {
      try {
        await pointBoughtDomain(cf, domain);
      } catch (error) {
        note = `Your domain is registered and connected, but pointing it at your site needs attention: ${error instanceof Error ? error.message : String(error)}`;
      }
    } else {
      note = "Sandbox: the DNS step is skipped (no zone exists).";
    }

    await database
      .prepare("UPDATE site_domains_bought SET status = 'connected', note = ?2, error = NULL, updated_at = ?3 WHERE domain_name = ?1")
      .bind(domain, note, nowIso())
      .run();
  } catch (error) {
    await fail(database, domain, error instanceof Error ? error.message : String(error));
  }
}

/** The subscription ended: if the domain was already registered, say so; the Registrar API cannot change auto-renew yet. */
async function endBoughtDomain(database: D1Database, row: DomainPurchaseRow, domain: string): Promise<void> {
  const registered = row.status === "registered" || row.status === "connected" || row.registration_state === "succeeded";
  if (!registered) return;
  const note = "Plan for this domain ended: turn off auto-renew in the Cloudflare dashboard.";
  console.warn("[domain] subscription ended for a registered domain; auto-renew must be turned off in the Cloudflare dashboard", domain);
  await database
    .prepare("UPDATE site_domains_bought SET note = ?2, updated_at = ?3 WHERE domain_name = ?1")
    .bind(domain, note, nowIso())
    .run();
}

async function fail(database: D1Database, domain: string, message: string): Promise<void> {
  await database
    .prepare("UPDATE site_domains_bought SET status = 'failed', error = ?2, updated_at = ?3 WHERE domain_name = ?1")
    .bind(domain, message.slice(0, 500), nowIso())
    .run();
}

async function registerAndPoll(cf: Cloudflare, domain: string, contact: RegistrantContact): Promise<RegistrationWorkflow> {
  const started = Date.now();
  let workflow: RegistrationWorkflow;
  try {
    workflow = await registerDomain(cf, { domainName: domain, contact });
  } catch (error) {
    // A re-run after a cut-off: Cloudflare reports "already registered", which means the
    // registration already succeeded. Read where it stands instead of failing.
    if (error instanceof CloudflareError && /already registered/i.test(error.message)) return registrationStatus(cf, domain);
    throw error;
  }
  // 202 means still processing; action_required pauses for the owner; both stop polling.
  while (!workflow.completed && workflow.state !== "action_required" && Date.now() - started < 20_000) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    workflow = await registrationStatus(cf, domain);
  }
  return workflow;
}

type StripeAddress = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
};

type StripeCustomer = {
  name: string | null;
  email: string | null;
  phone: string | null;
  address?: StripeAddress | null;
};

/** What Checkout collected, on the session: the same fields, and always filled. */
type CheckoutDetails = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: StripeAddress | null;
};

type CheckoutSession = {
  id: string;
  customer_details?: CheckoutDetails | null;
};

/**
 * The registrant: what Checkout collected, from the customer when it is there and from the
 * session otherwise. Checkout keeps the collected name, phone and billing address on the session
 * (`customer_details`) and copies them onto the customer only when the session asked it to, and
 * only for name and address (not phone) — so both are read, field by field.
 *
 * The session is found by id when the return or the row has one, and by subscription otherwise
 * (the webhook never sees a session id). A field neither source has is a real failure, said in the
 * owner's words rather than registered with a guess.
 */
async function readRegistrant(stripeCustomerId: string, checkoutSessionId: string | null, stripeSubscriptionId: string): Promise<RegistrantContact> {
  const customer = await stripe<StripeCustomer>("GET", `/customers/${encodeURIComponent(stripeCustomerId)}`);
  let details: CheckoutDetails | null = null;
  const source =
    checkoutSessionId ??
    (await stripe<{ data: CheckoutSession[] }>("GET", "/checkout/sessions", { subscription: stripeSubscriptionId, limit: 1 }).catch(() => ({ data: [] }))).data[0]?.id ??
    null;
  if (source) {
    details = (await stripe<CheckoutSession>("GET", `/checkout/sessions/${encodeURIComponent(source)}`).catch(() => null))?.customer_details ?? null;
  }
  return registrantContact(customer, details);
}

/** A field from the customer, else the session; "" counts as missing. */
function pick(fromCustomer: string | null | undefined, fromSession: string | null | undefined): string {
  return (fromCustomer ?? "").trim() || (fromSession ?? "").trim();
}

function registrantContact(customer: StripeCustomer, details: CheckoutDetails | null): RegistrantContact {
  const collected = customer.address ?? {};
  const session = details?.address ?? {};
  const address: StripeAddress = {
    line1: pick(collected.line1, session.line1),
    line2: pick(collected.line2, session.line2),
    city: pick(collected.city, session.city),
    state: pick(collected.state, session.state),
    postal_code: pick(collected.postal_code, session.postal_code),
    country: pick(collected.country, session.country),
  };
  const name = pick(customer.name, details?.name);
  const email = pick(customer.email, details?.email);
  const phone = pick(customer.phone, details?.phone);
  const street = [address.line1, address.line2].filter(Boolean).join(", ");
  if (!name) throw new Error("We didn't get the owner's name from checkout, so we couldn't register the domain.");
  if (!email) throw new Error("We didn't get the owner's email from checkout, so we couldn't register the domain.");
  if (!phone) throw new Error("We didn't get the owner's phone number from checkout, so we couldn't register the domain.");
  if (!street || !address.city || !address.country || !address.postal_code) {
    throw new Error("We didn't get a full billing address from checkout, so we couldn't register the domain.");
  }
  return {
    email,
    phone: formatE164Phone(address.country, phone),
    name,
    address: {
      street,
      city: address.city,
      state: address.state ?? "",
      postal_code: address.postal_code,
      country_code: address.country.toUpperCase(),
    },
  };
}
