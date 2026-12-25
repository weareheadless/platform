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
const kvPutTtl = (cf: Cloudflare, key: string, value: string, ttlSeconds: number) => {
	if (!Number.isFinite(ttlSeconds) || ttlSeconds < 60) throw new Error(`invalid KV ttl: ${ttlSeconds}`);
	return cf.call("PUT", `/storage/kv/namespaces/${HOSTS_KV}/values/${keyPath(key)}?expiration_ttl=${Math.floor(ttlSeconds)}`, value, { "content-type": "text/plain" });
};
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

/** The Worker that fronts every platform site's hostnames through the wh-sites namespace. */
export const DISPATCH_WORKER = "wh-dispatch";

/** One Workers Custom Domain record (`/accounts/{account_id}/workers/domains`). */
export type WorkerDomain = {
	id: string;
	zone_id: string;
	zone_name: string;
	hostname: string;
	service: string;
	environment: string;
	cert_id?: string;
	previews_enabled: boolean;
	enabled: boolean;
};

export async function listWorkerDomains(cf: Cloudflare): Promise<WorkerDomain[]> {
	return cf.call<WorkerDomain[]>("GET", "/workers/domains");
}

/** Find the account zone that exactly matches the longest suffix of a hostname. */
export async function findZone(cf: Cloudflare, hostname: string): Promise<{ id: string; name: string } | null> {
	const labels = hostname.toLowerCase().replace(/\.$/, "").split(".");
	for (let start = 0; start <= labels.length - 2; start++) {
		const name = labels.slice(start).join(".");
		const zones = await cf.call<{ id: string; name: string }[]>("GET", `/zones?name=${encodeURIComponent(name)}`);
		const exact = zones.find((zone) => zone.name.toLowerCase() === name);
		if (exact) return exact;
	}
	return null;
}

/**
 * Re-point an existing Workers Custom Domain to another Worker in one request.
 *
 * PUT /workers/domains/{id} updates the record in place: same id, same certificate, same DNS
 * record, so the hostname keeps answering while the service changes. Delete-then-attach leaves
 * a window where the hostname is detached; a zero-gap probe against this call saw every request
 * answer 200 across both the move and rollback.
 */
export async function repointWorkerDomain(cf: Cloudflare, record: WorkerDomain, service: string): Promise<WorkerDomain> {
	const updated = await cf.call<WorkerDomain>("PUT", `/workers/domains/${record.id}`, {
		service,
		environment: record.environment || "production",
		enabled: record.enabled ?? true,
		previews_enabled: record.previews_enabled ?? false,
	});
	if (!updated || updated.id !== record.id || updated.hostname !== record.hostname || updated.service !== service) {
		throw new Error(`Cloudflare did not re-point ${record.hostname} (${record.id}) to ${service}`);
	}
	return updated;
}

/** Attach a Workers Custom Domain; only used on rollback when a recorded legacy record is gone. */
export async function attachWorkerDomain(
	cf: Cloudflare,
	record: Pick<WorkerDomain, "zone_id" | "zone_name" | "hostname" | "service" | "environment" | "enabled" | "previews_enabled">,
): Promise<WorkerDomain> {
	return cf.call<WorkerDomain>("PUT", "/workers/domains", {
		zone_id: record.zone_id,
		zone_name: record.zone_name,
		hostname: record.hostname,
		service: record.service,
		environment: record.environment || "production",
		enabled: record.enabled ?? true,
		previews_enabled: record.previews_enabled ?? false,
	});
}

/** Detach a Workers Custom Domain; an already absent record is considered detached. */
export async function detachWorkerDomain(cf: Cloudflare, id: string): Promise<void> {
	await cf.call("DELETE", `/workers/domains/${id}`).catch((error) => {
		if (!(error instanceof CloudflareError && error.status === 404)) throw error;
	});
}

/** Read, write or delete one wh-hosts KV value (a host key, a canonical key or an ops record). */
export const readHostKey = (cf: Cloudflare, key: string): Promise<string | null> => kvGet(cf, key);
export const writeHostKey = (cf: Cloudflare, key: string, value: string): Promise<void> => kvPut(cf, key, value).then(() => undefined);
/** Write a host key with an expiry in seconds (minimum KV TTL is 60). */
export const writeHostKeyTtl = (cf: Cloudflare, key: string, value: string, ttlSeconds: number): Promise<void> => kvPutTtl(cf, key, value, ttlSeconds).then(() => undefined);
export const deleteHostKey = (cf: Cloudflare, key: string): Promise<void> => kvDelete(cf, key).then(() => undefined);
