/**
 * Buy a domain for an owner through Cloudflare Registrar, and point it at their site.
 *
 * Search and check are read-only and safe in both modes. Register is the one call that costs
 * money, so it runs only through the sandbox (`registrar_sandbox`) while the platform is wired
 * up; `REGISTRAR_MODE` flips the whole module to the real registrar when we go live. Live is
 * never exercised from here.
 *
 * Cloudflare Registrar registers a domain at cost; the owner's price is cost + $10, rounded up
 * to the next whole dollar minus a cent (see ownerPrice). The domain is charged through Stripe
 * separately from the plan; this module only does the Cloudflare side.
 */
import { type Cloudflare, CloudflareError } from "./cloudflare.ts";
import { DOMAIN_TARGET } from "./domains.ts";

/**
 * Which Cloudflare Registrar API the module talks to. "sandbox" is a free, persisted test
 * environment (no billing, no real zones); "live" is the real, billable registrar. Default
 * sandbox; set "live" only when the billing and refund story is in place.
 */
export const REGISTRAR_MODE: "sandbox" | "live" = "sandbox";

/** The account-scoped prefix under /accounts/<id>; sandbox and live keep the same shapes. */
const scope = REGISTRAR_MODE === "sandbox" ? "registrar-sandbox" : "registrar";

export type DomainPricing = { currency: string; cost: number; ownerPrice: number; ownerPriceCents: number };

/** One domain the API reported: available at standard pricing, or unavailable with a reason. */
export type DomainCheck = {
	name: string;
	/** True when it can be registered now at standard pricing (not premium, not taken). */
	available: boolean;
	/** Why not, when available is false ("premium", "domain_unavailable", an extension reason…). */
	reason: string | null;
	pricing: DomainPricing | null;
};

type RawDomain = {
	name: string;
	registrable?: boolean;
	tier?: "standard" | "premium";
	reason?: string;
	pricing?: { currency: string; registration_cost: string; renewal_cost: string };
};

/**
 * The owner's price for a one-year registration: Cloudflare's at-cost price plus $10, rounded
 * up to the next whole dollar, minus one cent. 8.57 → 18.99; 10.11 → 20.99.
 */
export function ownerPriceCents(cost: number | string): number {
	const value = typeof cost === "string" ? Number(cost) : cost;
	if (!Number.isFinite(value) || value < 0) throw new Error(`bad domain cost: ${cost}`);
	return Math.ceil(value + 10) * 100 - 1;
}

/** The owner's yearly price in dollars (e.g. 18.99). */
export function ownerPrice(cost: number | string): number {
	return ownerPriceCents(cost) / 100;
}

function mapDomain(raw: RawDomain): DomainCheck {
	// Premium domains and anything the registry will not register now are skipped, but the
	// reason is kept so the UI can say why rather than silently dropping the option.
	const premium = raw.tier === "premium";
	const unavailable = raw.registrable === false;
	if (premium || unavailable) {
		return { name: raw.name, available: false, reason: premium ? "premium" : (raw.reason ?? "domain_unavailable"), pricing: null };
	}
	const cost = raw.pricing?.registration_cost != null ? Number(raw.pricing.registration_cost) : null;
	if (cost == null || !Number.isFinite(cost)) return { name: raw.name, available: false, reason: "no_price", pricing: null };
	return {
		name: raw.name,
		available: true,
		reason: null,
		pricing: {
			currency: raw.pricing?.currency ?? "USD",
			cost,
			ownerPrice: ownerPrice(cost),
			ownerPriceCents: ownerPriceCents(cost),
		},
	};
}

/** Suggest domains for a word or phrase (fast, cached; confirm with checkDomains before buying). */
export async function searchDomains(cf: Cloudflare, query: string, limit = 10): Promise<DomainCheck[]> {
	const result = await cf.call<{ domains: RawDomain[] }>(
		"GET",
		`/${scope}/domain-search?q=${encodeURIComponent(query)}&limit=${limit}`,
	);
	return (result.domains ?? []).map(mapDomain);
}

/** Real-time availability and pricing for exact names (the source of truth before registering). */
export async function checkDomains(cf: Cloudflare, domains: string[]): Promise<DomainCheck[]> {
	const result = await cf.call<{ domains: RawDomain[] }>("POST", `/${scope}/domain-check`, { domains });
	return (result.domains ?? []).map(mapDomain);
}

/** The registrant: the owner, as Stripe Checkout collected them. */
export type RegistrantContact = {
	email: string;
	/** E.164, e.g. "+1.5555555555". */
	phone: string;
	name: string;
	organization?: string;
	address: { street: string; city: string; state: string; postal_code: string; country_code: string };
};

export type RegistrationWorkflow = {
	domainName: string;
	state: "pending" | "in_progress" | "action_required" | "blocked" | "succeeded" | "failed";
	completed: boolean;
	registration: { status: string; auto_renew: boolean; expires_at: string | null; created_at: string | null } | null;
	/** A user-facing explanation when state is action_required or failed. */
	problem: string | null;
};

type RawWorkflow = {
	completed: boolean;
	state: "pending" | "in_progress" | "action_required" | "blocked" | "succeeded" | "failed";
	context?: {
		domain_name?: string;
		action?: { message?: string } | string;
		registration?: { status?: string; auto_renew?: boolean; expires_at?: string; created_at?: string };
	};
	error?: { code?: string; message?: string };
};

function workflowOf(domainName: string, raw: RawWorkflow): RegistrationWorkflow {
	const registration = raw.context?.registration;
	const action = raw.context?.action;
	const actionText = typeof action === "string" ? action : action?.message;
	return {
		domainName: raw.context?.domain_name ?? domainName,
		state: raw.state,
		completed: raw.completed,
		registration: registration
			? {
					status: registration.status ?? "",
					auto_renew: registration.auto_renew ?? false,
					expires_at: registration.expires_at ?? null,
					created_at: registration.created_at ?? null,
				}
			: null,
		problem:
			raw.state === "failed"
				? (raw.error?.message ?? "registration failed")
				: raw.state === "action_required"
					? (actionText ?? "This domain needs one more step from you.")
					: null,
	};
}

/**
 * Register a domain. Cloudflare treats domain_name as the idempotency key: repeating the call
 * returns the existing registration rather than a second one. Returns the workflow status;
 * poll registrationStatus when completed is false. auto_renew is an explicit opt-in the API
 * accepts (verified in the sandbox); we always pass it so the owner's domain keeps renewing.
 */
export async function registerDomain(
	cf: Cloudflare,
	input: { domainName: string; contact: RegistrantContact },
): Promise<RegistrationWorkflow> {
	const { domainName, contact } = input;
	const raw = await cf.call<RawWorkflow>("POST", `/${scope}/registrations`, {
		domain_name: domainName,
		auto_renew: true,
		contacts: {
			registrant: {
				email: contact.email,
				phone: contact.phone,
				postal_info: {
					name: contact.name,
					...(contact.organization ? { organization: contact.organization } : {}),
					address: {
						street: contact.address.street,
						city: contact.address.city,
						state: contact.address.state,
						postal_code: contact.address.postal_code,
						country_code: contact.address.country_code,
					},
				},
			},
		},
	});
	return workflowOf(domainName, raw);
}

/** Where a registration workflow stands now (the URL the create response's links.self points at). */
export async function registrationStatus(cf: Cloudflare, domainName: string): Promise<RegistrationWorkflow> {
	const raw = await cf.call<RawWorkflow>("GET", `/${scope}/registrations/${encodeURIComponent(domainName)}/registration-status`);
	return workflowOf(domainName, raw);
}

/**
 * Point a bought domain at the sites zone. Only meaningful for live registrations: a registered
 * domain becomes a zone in our account, and the CNAME at its apex replaces the DNS the owner
 * would otherwise add by hand. In sandbox mode no zone exists, so callers skip this.
 */
export async function pointBoughtDomain(cf: Cloudflare, hostname: string): Promise<void> {
	if (REGISTRAR_MODE !== "live") throw new Error("DNS write is live-only; no zone exists in the sandbox.");
	const zones = await cf.call<{ id: string; name: string }[]>("GET", `/zones?name=${encodeURIComponent(hostname)}`);
	const zone = zones.find((entry) => entry.name === hostname);
	if (!zone) throw new Error(`No Cloudflare zone for ${hostname} yet; try again shortly.`);
	const records = await cf.call<{ type: string; name: string; content: string }[]>("GET", `/zones/${zone.id}/dns_records?type=CNAME`);
	if (records.some((record) => record.type === "CNAME" && record.content === DOMAIN_TARGET && (record.name === "@" || record.name === hostname))) return;
	await cf.call("POST", `/zones/${zone.id}/dns_records`, { type: "CNAME", name: "@", content: DOMAIN_TARGET, proxied: true, ttl: 1 }).catch((error) => {
		// A retried fulfil: the record landed the first time. Treat "already exists" as done.
		if (error instanceof CloudflareError && /already exists/i.test(error.message)) return;
		throw error;
	});
}
