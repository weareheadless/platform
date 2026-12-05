#!/usr/bin/env node
/**
 * Create (or find) the plan, the webhook and the billing portal in Stripe. Idempotent:
 * the price is found by its lookup key, the webhook by its URL, the portal by its metadata.
 *
 *   STRIPE_SECRET_KEY=sk_... node apps/web/scripts/stripe-setup.mjs [amount_in_cents] [currency]
 *
 * Prints the price id (STRIPE_PRICE_ID, a var in wrangler.jsonc). When it creates the webhook
 * it writes the signing secret to the file named by WEBHOOK_SECRET_OUT (never to stdout).
 * Changing the amount makes a new price and moves the lookup key to it; existing
 * subscriptions keep their old price until changed in Stripe.
 */
import { writeFileSync } from "node:fs";

const KEY = process.env.STRIPE_SECRET_KEY;
const LOOKUP = "weareheadless_site_monthly";
const WEBHOOK_URL = "https://app.weareheadless.com/api/stripe/webhook";
const EVENTS = ["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"];
const amount = Number(process.argv[2] ?? 2900);
const currency = (process.argv[3] ?? "usd").toLowerCase();

const form = (params) =>
	Object.entries(params)
		.flatMap(([k, v]) => (Array.isArray(v) ? v.map((item, i) => [`${k}[${i}]`, item]) : [[k, v]]))
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
		.join("&");

async function stripe(method, path, params = {}) {
	const query = method === "GET" && Object.keys(params).length ? `?${form(params)}` : "";
	const response = await fetch(`https://api.stripe.com/v1${path}${query}`, {
		method,
		headers: { authorization: `Bearer ${KEY}`, "content-type": "application/x-www-form-urlencoded" },
		body: method === "POST" ? form(params) : undefined,
	});
	const body = await response.json();
	if (!response.ok) throw new Error(`${path}: ${body.error?.message}`);
	return body;
}

// The plan
let [price] = (await stripe("GET", "/prices", { "lookup_keys[]": LOOKUP, active: true, limit: 1 })).data;
if (!price || price.unit_amount !== amount || price.currency !== currency) {
	const product =
		price?.product ??
		(await stripe("POST", "/products", { name: "weareheadless site", description: "Your hosted website, the webmaster chat, photos and saved versions.", "metadata[plan]": "site" })).id;
	price = await stripe("POST", "/prices", {
		product: typeof product === "string" ? product : product.id,
		unit_amount: amount,
		currency,
		"recurring[interval]": "month",
		lookup_key: LOOKUP,
		transfer_lookup_key: true,
		nickname: "Site, monthly",
	});
	console.log(`price created: ${(amount / 100).toFixed(2)} ${currency.toUpperCase()}/month`);
}
console.log(`STRIPE_PRICE_ID=${price.id}`);

// The webhook
const hooks = (await stripe("GET", "/webhook_endpoints", { limit: 100 })).data;
const hook = hooks.find((h) => h.url === WEBHOOK_URL);
if (!hook) {
	const created = await stripe("POST", "/webhook_endpoints", { url: WEBHOOK_URL, enabled_events: EVENTS, description: "app.weareheadless.com subscriptions" });
	if (!process.env.WEBHOOK_SECRET_OUT) throw new Error("set WEBHOOK_SECRET_OUT to receive the new webhook's secret");
	writeFileSync(process.env.WEBHOOK_SECRET_OUT, created.secret, { mode: 0o600 });
	console.log("webhook created; secret written to WEBHOOK_SECRET_OUT");
} else {
	console.log("webhook exists");
}

// The billing portal: card, invoices, cancel at period end
const portals = (await stripe("GET", "/billing_portal/configurations", { limit: 100 })).data;
if (!portals.some((p) => p.metadata?.app === "weareheadless" && p.is_default)) {
	await stripe("POST", "/billing_portal/configurations", {
		"business_profile[headline]": "weareheadless: your plan",
		"features[invoice_history][enabled]": true,
		"features[payment_method_update][enabled]": true,
		"features[customer_update][enabled]": true,
		"features[customer_update][allowed_updates][0]": "email",
		"features[customer_update][allowed_updates][1]": "address",
		"features[subscription_cancel][enabled]": true,
		"features[subscription_cancel][mode]": "at_period_end",
		"metadata[app]": "weareheadless",
		default_return_url: "https://app.weareheadless.com/",
	});
	console.log("portal configured");
} else {
	console.log("portal exists");
}
