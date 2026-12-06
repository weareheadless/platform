/**
 * An owner's own domain on their site (the thing the plan pays for).
 *
 * Cloudflare for SaaS on the platform zone: the owner points their hostname at DOMAIN_TARGET
 * (a CNAME), Cloudflare issues its certificate, and the zone's catch-all route sends the
 * traffic to the dispatch Worker, which finds the site in HOSTS (KV, hostname → site id).
 * Once the hostname is active, `canonical:<id>` makes the platform address redirect to it.
 *
 * The same for every site; the per-site part is only the mapping (identity). Runs on the app
 * Worker and in Node scripts.
 */
import { type Cloudflare, CloudflareError } from "./cloudflare.ts";
import { SITE_ID, SITES_DOMAIN } from "./provision.ts";

/** The dispatch Worker's hostname map (dispatch/wrangler.jsonc binds it as HOSTS). */
export const HOSTS_KV = "b1fc281f374d454fab86853a9da358ad";
/**
 * The sites zone (weareheadless.site), with Cloudflare for SaaS: owners' hostnames are its
 * custom hostnames and its catch-all route `*\/*` sends them to the dispatcher. It must be a
 * zone used only by sites: a zone route wins over Workers Custom Domains, so a catch-all on
 * weareheadless.com took the app and the marketing site down (2026-12-06, about a minute).
 * null until the zone exists.
 */
export const SAAS_ZONE_ID: string | null = "c77da3a5e6773b9628cbf085740238cb";
/** What an owner's CNAME points at: the sites zone's fallback origin. */
export const DOMAIN_TARGET = "domains.weareheadless.site";

const OURS = ["weareheadless.com", "weareheadless.site", "workers.dev", ...(SITES_DOMAIN ? [SITES_DOMAIN] : [])];

/** A hostname an owner typed ("https://www.Example.com/about" → "www.example.com"), or an error message. */
export function normalizeHostname(input: string): { hostname: string } | { error: string } {
	const raw = input.trim().replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0]!.replace(/\.$/, "");
	let hostname: string;
	try {
		hostname = new URL(`https://${raw}`).hostname; // lower-cases and punycodes
	} catch {
		return { error: "That doesn't look like a domain. Write it like yourbusiness.com." };
	}
	if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(hostname)) {
		return { error: "That doesn't look like a domain. Write it like yourbusiness.com." };
	}
	if (OURS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) return { error: "That address belongs to weareheadless. Use a domain you own." };
	return { hostname };
}

/** KV's API finds "canonical:<id>" only with the colon as is (an encoded one misses on reads). */
const keyPath = (key: string) => encodeURIComponent(key).replace(/%3A/gi, ":");

async function kvGet(cf: Cloudflare, key: string): Promise<string | null> {
	try {
		return await cf.call<string>("GET", `/storage/kv/namespaces/${HOSTS_KV}/values/${keyPath(key)}`);
	} catch (error) {
		if (error instanceof CloudflareError && error.status === 404) return null;
		throw error;
	}
}
const kvPut = (cf: Cloudflare, key: string, value: string) => cf.call("PUT", `/storage/kv/namespaces/${HOSTS_KV}/values/${keyPath(key)}`, value, { "content-type": "text/plain" });
const kvDelete = (cf: Cloudflare, key: string) =>
	cf.call("DELETE", `/storage/kv/namespaces/${HOSTS_KV}/values/${keyPath(key)}`).catch((error) => {
		if (!(error instanceof CloudflareError && error.status === 404)) throw error;
	});

/** A DNS record the owner adds at their domain's provider. */
export type DnsRecord = { type: "CNAME" | "TXT"; name: string; value: string; why: string };

export type DomainState = {
	id: string;
	hostname: string;
	/** "active" when the hostname routes and its certificate is issued. */
	status: "pending" | "active" | "failed";
	records: DnsRecord[];
	problems: string[];
};

type CustomHostname = {
	id: string;
	hostname: string;
	status: string;
	ssl?: { status?: string; validation_records?: { txt_name?: string; txt_value?: string }[]; validation_errors?: { message: string }[] };
	ownership_verification?: { type?: string; name?: string; value?: string };
	verification_errors?: string[];
};

function stateOf(found: CustomHostname): DomainState {
	const sslActive = found.ssl?.status === "active";
	const active = found.status === "active" && sslActive;
	const records: DnsRecord[] = [{ type: "CNAME", name: found.hostname, value: DOMAIN_TARGET, why: "Points your domain at your site." }];
	if (!active && found.ownership_verification?.name && found.status !== "active") {
		records.push({ type: "TXT", name: found.ownership_verification.name, value: found.ownership_verification.value ?? "", why: "Proves the domain is yours (only needed if the CNAME can't be added yet)." });
	}
	for (const record of found.ssl?.validation_records ?? []) {
		if (!sslActive && record.txt_name) records.push({ type: "TXT", name: record.txt_name, value: record.txt_value ?? "", why: "Lets us issue your site's security certificate early." });
	}
	const failed = /blocked|moved|deleted|timed_out/.test(found.status) || /timed_out|expired/.test(found.ssl?.status ?? "");
	return {
		id: found.id,
		hostname: found.hostname,
		status: active ? "active" : failed ? "failed" : "pending",
		records,
		problems: [...(found.verification_errors ?? []), ...(found.ssl?.validation_errors ?? []).map((error) => error.message)],
	};
}

function zone(): string {
	if (!SAAS_ZONE_ID) throw new Error("Custom domains are not switched on yet (Cloudflare for SaaS).");
	return SAAS_ZONE_ID;
}

/** Start connecting a hostname to a site. Refuses one that another site holds. */
export async function connectDomain(cf: Cloudflare, siteId: string, hostname: string): Promise<DomainState> {
	if (!SITE_ID.test(siteId)) throw new Error(`invalid site id: ${siteId}`);
	const holder = await kvGet(cf, hostname);
	if (holder && holder !== siteId) throw new Error("That domain is already connected to another site.");
	let found: CustomHostname;
	try {
		found = await cf.call<CustomHostname>("POST", `/zones/${zone()}/custom_hostnames`, {
			hostname,
			ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } },
		});
	} catch (error) {
		// Already created (a retry): take the existing one.
		const list = await cf.call<CustomHostname[]>("GET", `/zones/${zone()}/custom_hostnames?hostname=${encodeURIComponent(hostname)}`);
		if (!list[0]) throw error;
		found = list[0];
	}
	await kvPut(cf, hostname, siteId);
	return stateOf(found);
}

/** Where a connection stands; once active, the platform address starts redirecting to it. */
export async function domainState(cf: Cloudflare, siteId: string, id: string): Promise<DomainState> {
	const state = stateOf(await cf.call<CustomHostname>("GET", `/zones/${zone()}/custom_hostnames/${id}`));
	if (state.status === "active" && (await kvGet(cf, `canonical:${siteId}`)) !== state.hostname) await kvPut(cf, `canonical:${siteId}`, state.hostname);
	return state;
}

/** Disconnect: the site answers only on its platform address again. */
export async function disconnectDomain(cf: Cloudflare, siteId: string, id: string, hostname: string): Promise<void> {
	if ((await kvGet(cf, `canonical:${siteId}`)) === hostname) await kvDelete(cf, `canonical:${siteId}`);
	if ((await kvGet(cf, hostname)) === siteId) await kvDelete(cf, hostname);
	await cf.call("DELETE", `/zones/${zone()}/custom_hostnames/${id}`).catch((error) => {
		if (!(error instanceof CloudflareError && error.status === 404)) throw error;
	});
}
