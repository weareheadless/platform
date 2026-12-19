/**
 * Site mail forwarding: a site's own-domain addresses (`hello@<domain>` and any others the owner
 * lists) forward to the owner's real inbox through Cloudflare Email Routing on the site's zone.
 *
 * The owner sets the forward-to address on the site's settings. The platform ensures the owner's
 * address exists as a Cloudflare destination address (Cloudflare sends the owner the verification
 * email), ensures an enabled literal routing rule per forwarding address that forwards to it, and
 * reads the live verification state back for the settings screen.
 *
 * Only identity lives here: the site's domain and the owner's address/address list, recorded on
 * the existing owner-driven `mail_forward:<siteId>` provisioning row (the same pattern as
 * `google:<siteId>`). No new table or per-tenant flag. The Cloudflare token is one account token
 * (`CLOUDFLARE_EMAIL_ROUTING_TOKEN`) with Email Routing Addresses Write, Email Routing Rules
 * Write and Zone Read. It deliberately does not enable Email Routing on a zone that has none:
 * that needs DNS write, which this token does not have and this feature does not do.
 */
import { cloudflare } from "@platform/sites";

import type { D1Database } from "./d1";
import { all, db, first, nowIso } from "./db";
import { requireSetting } from "./env";

export const MAIL_FORWARD_STEP_PREFIX = "mail_forward:";
export const mailForwardStep = (siteId: string): string => `${MAIL_FORWARD_STEP_PREFIX}${siteId}`;
/** Name prefix on the routing rules this platform manages, so sync only touches its own rules. */
export const MAIL_FORWARD_RULE_PREFIX = "Site mail ";
export const DEFAULT_MAIL_LOCAL_PART = "hello";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const LOCAL_PART_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const MAX_FORWARD_ADDRESSES = 20;

export type MailForwardingState = "pending" | "done" | "failed" | "blocked";

export type DestinationAddress = {
  id: string;
  email: string;
  verified: string | null;
  status?: string | null;
};

export type RoutingRuleMatcher = { type: string; field?: string; value?: string };
export type RoutingRuleAction = { type: string; value?: string[] };
export type RoutingRule = {
  id: string;
  name?: string;
  enabled?: boolean;
  priority?: number;
  matchers?: RoutingRuleMatcher[];
  actions?: RoutingRuleAction[];
};

export type RoutingRuleInput = {
  name: string;
  enabled: boolean;
  matchers: RoutingRuleMatcher[];
  actions: RoutingRuleAction[];
};

export type ZoneRouting = { enabled: boolean; status?: string | null };

export type MailForwardingApi = {
  findZone(domain: string): Promise<{ id: string; name: string } | null>;
  routing(zoneId: string): Promise<ZoneRouting>;
  listDestinations(): Promise<DestinationAddress[]>;
  createDestination(email: string): Promise<DestinationAddress>;
  listRules(zoneId: string): Promise<RoutingRule[]>;
  createRule(zoneId: string, rule: RoutingRuleInput): Promise<RoutingRule>;
  updateRule(zoneId: string, ruleId: string, rule: RoutingRuleInput): Promise<RoutingRule>;
  deleteRule(zoneId: string, ruleId: string): Promise<void>;
};

/** The real Cloudflare Email Routing API, on the one platform token. */
export async function emailRoutingApi(): Promise<MailForwardingApi> {
  const accountId = await requireSetting("CLOUDFLARE_ACCOUNT_ID");
  const apiToken = await requireSetting("CLOUDFLARE_EMAIL_ROUTING_TOKEN");
  const cf = cloudflare({ accountId, apiToken });
  const PAGE = 100;

  async function allPages<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 100; page += 1) {
      const batch = await cf.call<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`);
      if (!Array.isArray(batch) || !batch.length) break;
      items.push(...batch);
      if (batch.length < PAGE) break;
    }
    return items;
  }

  return {
    async findZone(domain) {
      const zones = await cf.call<Array<{ id: string; name: string }>>("GET", `/zones?name=${encodeURIComponent(domain)}`);
      const zone = zones.find((entry) => entry.name.toLowerCase() === domain.toLowerCase()) ?? null;
      return zone ? { id: zone.id, name: zone.name } : null;
    },
    async routing(zoneId) {
      return cf.call<ZoneRouting>("GET", `/zones/${encodeURIComponent(zoneId)}/email/routing`);
    },
    listDestinations() {
      return allPages<DestinationAddress>("/email/routing/addresses");
    },
    createDestination(email) {
      return cf.call<DestinationAddress>("POST", "/email/routing/addresses", { email });
    },
    listRules(zoneId) {
      return allPages<RoutingRule>(`/zones/${encodeURIComponent(zoneId)}/email/routing/rules`);
    },
    createRule(zoneId, rule) {
      return cf.call<RoutingRule>("POST", `/zones/${encodeURIComponent(zoneId)}/email/routing/rules`, rule);
    },
    updateRule(zoneId, ruleId, rule) {
      return cf.call<RoutingRule>("PUT", `/zones/${encodeURIComponent(zoneId)}/email/routing/rules/${encodeURIComponent(ruleId)}`, rule);
    },
    async deleteRule(zoneId, ruleId) {
      await cf.call<unknown>("DELETE", `/zones/${encodeURIComponent(zoneId)}/email/routing/rules/${encodeURIComponent(ruleId)}`);
    },
  };
}

export function normalizeDomain(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim().toLowerCase();
  if (!raw) return null;
  let host = raw;
  try {
    if (raw.includes("://")) host = new URL(raw).hostname;
  } catch {
    return null;
  }
  host = host.split("/")[0]!.split(":")[0]!.replace(/\.$/, "");
  return DOMAIN_RE.test(host) ? host : null;
}

export function cleanEmail(value: unknown): string | null {
  const email = String(value ?? "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

export function emailDomain(address: string): string | null {
  const email = cleanEmail(address);
  if (!email) return null;
  return email.slice(email.indexOf("@") + 1);
}

export function isSameDomain(address: string, domain: string): boolean {
  const d = normalizeDomain(domain);
  return Boolean(d && emailDomain(address) === d);
}

/**
 * The addresses that forward for this site: `hello@<domain>` always, plus anything else the
 * owner lists (a local part is taken on the site's domain; a full address must be on that same
 * domain). Deduplicated, lower-case, in order.
 */
export function parseForwardingAddresses(domainInput: string, extra?: unknown): string[] {
  const domain = normalizeDomain(domainInput);
  if (!domain) throw new Error("This site does not have a valid domain yet.");
  const raw = Array.isArray(extra) ? extra.join(", ") : String(extra ?? "");
  const seen = new Set<string>();
  const addresses: string[] = [];
  const add = (address: string) => {
    if (seen.has(address)) return;
    seen.add(address);
    addresses.push(address);
  };
  add(`${DEFAULT_MAIL_LOCAL_PART}@${domain}`);
  for (const token of raw.split(/[\s,;]+/)) {
    const entry = token.trim().toLowerCase();
    if (!entry) continue;
    let address: string;
    if (entry.includes("@")) {
      const email = cleanEmail(entry);
      if (!email) throw new Error(`"${entry.slice(0, 80)}" is not a valid email address.`);
      if (emailDomain(email) !== domain) throw new Error(`Forwarding addresses must be on ${domain}: "${entry.slice(0, 80)}".`);
      address = email;
    } else {
      if (!LOCAL_PART_RE.test(entry) || entry.length > 64) throw new Error(`"${entry.slice(0, 80)}" is not a valid email address on ${domain}.`);
      address = `${entry}@${domain}`;
    }
    add(address);
  }
  if (addresses.length > MAX_FORWARD_ADDRESSES) throw new Error(`List at most ${MAX_FORWARD_ADDRESSES} forwarding addresses.`);
  return addresses;
}

/** A rule's literal `to` address, lower-case, or null when it is not a literal address rule. */
export function literalRuleAddress(rule: RoutingRule): string | null {
  for (const matcher of rule.matchers ?? []) {
    if (matcher.type === "literal" && matcher.field === "to" && typeof matcher.value === "string" && matcher.value.trim()) {
      return matcher.value.trim().toLowerCase();
    }
  }
  return null;
}

export function ruleForwardsAddress(rule: RoutingRule, address: string, forwardTo: string): boolean {
  if (rule.enabled === false) return false;
  if (literalRuleAddress(rule) !== address.toLowerCase()) return false;
  return (rule.actions ?? []).some(
    (action) => action.type === "forward" && (action.value ?? []).some((value) => value.trim().toLowerCase() === forwardTo.toLowerCase()),
  );
}

/** Whether any enabled rule matching the address (literal or catch-all) sends it to a Worker. */
export function rulesRouteAddressToWorker(rules: RoutingRule[], address: string): boolean {
  const target = address.trim().toLowerCase();
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    const matches = (rule.matchers ?? []).some((matcher) => {
      if (matcher.type === "all") return true;
      if (matcher.type === "literal" && matcher.field === "to" && typeof matcher.value === "string") {
        return matcher.value.trim().toLowerCase() === target;
      }
      return false;
    });
    if (!matches) continue;
    if ((rule.actions ?? []).some((action) => action.type === "worker")) return true;
  }
  return false;
}

export function destinationVerified(destination: DestinationAddress | null | undefined): boolean {
  if (!destination) return false;
  if (destination.status && destination.status.toLowerCase() === "verified") return true;
  return Boolean(destination.verified);
}

export type MailForwardingRecord = {
  forwardTo: string | null;
  addresses: string[];
  zoneId: string | null;
  destinationId: string | null;
  state: MailForwardingState | null;
  lastError: string | null;
  updatedAt: string | null;
};

type StoredDetail = {
  forwardTo?: unknown;
  addresses?: unknown;
  zoneId?: unknown;
  destinationId?: unknown;
};

export function parseMailForwardingDetail(detail: string | null | undefined): {
  forwardTo: string | null;
  addresses: string[];
  zoneId: string | null;
  destinationId: string | null;
} {
  if (!detail) return { forwardTo: null, addresses: [], zoneId: null, destinationId: null };
  try {
    const parsed = JSON.parse(detail) as StoredDetail;
    if (!parsed || typeof parsed !== "object") return { forwardTo: null, addresses: [], zoneId: null, destinationId: null };
    const forwardTo = cleanEmail(parsed.forwardTo);
    const addresses = Array.isArray(parsed.addresses)
      ? parsed.addresses.map((entry) => cleanEmail(entry)).filter((entry): entry is string => Boolean(entry))
      : [];
    return {
      forwardTo,
      addresses: [...new Set(addresses)],
      zoneId: typeof parsed.zoneId === "string" && parsed.zoneId ? parsed.zoneId : null,
      destinationId: typeof parsed.destinationId === "string" && parsed.destinationId ? parsed.destinationId : null,
    };
  } catch {
    return { forwardTo: null, addresses: [], zoneId: null, destinationId: null };
  }
}

export async function readMailForwardingRecord(database: D1Database, customerId: string, siteId: string): Promise<MailForwardingRecord> {
  const row = await first<{ state: MailForwardingState; last_error: string | null; detail: string | null; updated_at: string | null }>(
    database
      .prepare("SELECT state, last_error, detail, updated_at FROM tenant_provisioning WHERE customer_id = ?1 AND step = ?2")
      .bind(customerId, mailForwardStep(siteId)),
  );
  if (!row) {
    return { forwardTo: null, addresses: [], zoneId: null, destinationId: null, state: null, lastError: null, updatedAt: null };
  }
  return {
    ...parseMailForwardingDetail(row.detail),
    state: row.state,
    lastError: row.last_error,
    updatedAt: row.updated_at ?? null,
  };
}

export type MailForwardingStatus = "unset" | "pending" | "active" | "error";

export type SiteMailForwardingView = {
  domain: string | null;
  forwardTo: string | null;
  addresses: string[];
  status: MailForwardingStatus;
  /** The destination address the owner still has to verify before the swap can happen. */
  waitingFor: string | null;
  error: string | null;
  state: MailForwardingState | null;
};

/** Enable one forward rule per address, replacing any existing literal rule for that address. */
async function applyForwardingRules(api: MailForwardingApi, zoneId: string, addresses: string[], forwardTo: string): Promise<void> {
  const rules = await api.listRules(zoneId);
  for (const address of addresses) {
    const rule: RoutingRuleInput = {
      name: `${MAIL_FORWARD_RULE_PREFIX}${address}`,
      enabled: true,
      matchers: [{ type: "literal", field: "to", value: address }],
      actions: [{ type: "forward", value: [forwardTo] }],
    };
    const existing = rules.filter((entry) => literalRuleAddress(entry) === address);
    if (existing.length) {
      for (const entry of existing) await api.updateRule(zoneId, entry.id, rule);
    } else {
      await api.createRule(zoneId, rule);
    }
  }
  // Remove rules this feature created for addresses the owner has since removed.
  for (const rule of rules) {
    const address = literalRuleAddress(rule);
    if (!address || addresses.includes(address)) continue;
    if (typeof rule.name === "string" && rule.name.startsWith(MAIL_FORWARD_RULE_PREFIX)) {
      await api.deleteRule(zoneId, rule.id);
    }
  }
}

async function markForwardingDone(database: D1Database, customerId: string, siteId: string): Promise<void> {
  await database
    .prepare("UPDATE tenant_provisioning SET state = 'done', last_error = NULL, updated_at = ?3 WHERE customer_id = ?1 AND step = ?2 AND state = 'pending'")
    .bind(customerId, mailForwardStep(siteId), nowIso())
    .run();
}

async function siteRow(database: D1Database, siteId: string, customerId?: string): Promise<{ id: string; customer_id: string; domain: string | null } | null> {
  if (customerId) {
    return first<{ id: string; customer_id: string; domain: string | null }>(
      database.prepare("SELECT id, customer_id, domain FROM sites WHERE id = ?1 AND customer_id = ?2").bind(siteId, customerId),
    );
  }
  return first<{ id: string; customer_id: string; domain: string | null }>(
    database.prepare("SELECT id, customer_id, domain FROM sites WHERE id = ?1").bind(siteId),
  );
}

function describeCloudflareError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Read a site's forwarding record and, when a forward-to is set, the live destination verification
 * and rule state from Cloudflare. A Cloudflare check failure falls back to the stored state with a
 * readable error instead of failing the settings page.
 */
export async function readSiteMailForwarding(
  database: D1Database,
  customerId: string,
  siteId: string,
  deps: { api?: MailForwardingApi } = {},
): Promise<SiteMailForwardingView> {
  const site = await siteRow(database, siteId, customerId);
  const domain = normalizeDomain(site?.domain ?? null);
  if (!site) return { domain: null, forwardTo: null, addresses: [], status: "unset", waitingFor: null, error: "That site was not found.", state: null };
  const record = await readMailForwardingRecord(database, customerId, siteId);
  if (!record.forwardTo) {
    return { domain, forwardTo: null, addresses: [], status: "unset", waitingFor: null, error: null, state: record.state };
  }
  if (record.state === "failed" || record.state === "blocked") {
    return {
      domain,
      forwardTo: record.forwardTo,
      addresses: record.addresses,
      status: "error",
      waitingFor: null,
      error: record.lastError ?? "Mail forwarding could not be configured.",
      state: record.state,
    };
  }
  if (!domain) {
    return {
      domain,
      forwardTo: record.forwardTo,
      addresses: record.addresses,
      status: "error",
      waitingFor: null,
      error: "This site has no domain to forward mail from.",
      state: record.state,
    };
  }
  const forwardTo = record.forwardTo;
  const addresses = record.addresses.length ? record.addresses : [`${DEFAULT_MAIL_LOCAL_PART}@${domain}`];
  const storedPending = record.state === "done" ? "active" : "pending";
  try {
    const api = deps.api ?? (await emailRoutingApi());
    const zoneId = record.zoneId ?? (await api.findZone(domain))?.id ?? null;
    if (!zoneId) {
      return {
        domain,
        forwardTo,
        addresses,
        status: "error",
        waitingFor: null,
        error: `Cloudflare does not have a zone for ${domain}.`,
        state: record.state,
      };
    }
    const routing = await api.routing(zoneId);
    if (!routing.enabled || (routing.status && routing.status !== "ready")) {
      return {
        domain,
        forwardTo,
        addresses,
        status: "error",
        waitingFor: null,
        error: `Cloudflare Email Routing is not ready on ${domain}${routing.status ? ` (${routing.status})` : ""}.`,
        state: record.state,
      };
    }
    const destinations = await api.listDestinations();
    let destination = destinations.find((entry) => entry.email.trim().toLowerCase() === forwardTo) ?? null;
    if (!destination) destination = await api.createDestination(forwardTo);
    if (!destinationVerified(destination)) {
      // Never point a live rule at an unverified destination: mail would be dropped. Keep the
      // existing rules as they are until Cloudflare reports the owner has confirmed.
      return {
        domain,
        forwardTo,
        addresses,
        status: "pending",
        waitingFor: forwardTo,
        error: null,
        state: record.state,
      };
    }
    const rules = await api.listRules(zoneId);
    const rulesReady = addresses.every((address) => rules.some((rule) => ruleForwardsAddress(rule, address, forwardTo)));
    let state: MailForwardingState = record.state ?? "pending";
    if (!rulesReady) {
      await applyForwardingRules(api, zoneId, addresses, forwardTo);
      state = "done";
    }
    if (state !== "done") {
      await markForwardingDone(database, customerId, siteId);
      state = "done";
    }
    return {
      domain,
      forwardTo,
      addresses,
      status: "active",
      waitingFor: null,
      error: null,
      state,
    };
  } catch (error) {
    return {
      domain,
      forwardTo,
      addresses,
      status: storedPending,
      waitingFor: storedPending === "pending" ? forwardTo : null,
      error: `Cloudflare status could not be checked: ${describeCloudflareError(error).slice(0, 240)}`,
      state: record.state,
    };
  }
}

export type SaveMailForwardingInput = { forwardTo?: unknown; extraAddresses?: unknown };

export type SaveMailForwardingResult = {
  forwardTo: string;
  addresses: string[];
  status: "pending" | "active";
  waitingFor: string | null;
  zoneId: string;
  destinationId: string;
};

/**
 * Owner action: store the forward-to address and forwarding addresses and create the Cloudflare
 * destination address (Cloudflare emails the owner verification). Only once Cloudflare reports the
 * destination verified are the routing rules swapped/created; before that the existing rules stay
 * untouched, so a live address is never pointed at an unverified destination. Refuses a zone where
 * Cloudflare Email Routing is not already enabled/ready.
 */
export async function saveSiteMailForwarding(
  database: D1Database,
  customerId: string,
  siteId: string,
  input: SaveMailForwardingInput,
  deps: { api?: MailForwardingApi } = {},
): Promise<SaveMailForwardingResult> {
  const site = await siteRow(database, siteId, customerId);
  if (!site) throw new Error("That site was not found.");
  const domain = normalizeDomain(site.domain);
  if (!domain) throw new Error("Connect a domain to this site before setting up mail forwarding.");
  const forwardTo = cleanEmail(input.forwardTo);
  if (!forwardTo) throw new Error("Enter a valid email address to forward the site's mail to.");
  const addresses = parseForwardingAddresses(domain, input.extraAddresses);
  if (addresses.includes(forwardTo)) throw new Error("The forward-to address cannot be one of the site's own forwarding addresses.");

  const api = deps.api ?? (await emailRoutingApi());
  const zone = await api.findZone(domain);
  if (!zone) throw new Error(`Cloudflare does not have a zone for ${domain}.`);
  const routing = await api.routing(zone.id);
  if (!routing.enabled || (routing.status && routing.status !== "ready")) {
    throw new Error(`Cloudflare Email Routing is not enabled on ${domain}. Enable Email Routing (MX and SPF records) in Cloudflare first; this feature will not change DNS.`);
  }

  const destinations = await api.listDestinations();
  let destination = destinations.find((entry) => entry.email.trim().toLowerCase() === forwardTo) ?? null;
  if (!destination) destination = await api.createDestination(forwardTo);

  const verified = destinationVerified(destination);
  if (verified) await applyForwardingRules(api, zone.id, addresses, forwardTo);

  const state: MailForwardingState = verified ? "done" : "pending";
  const detail = JSON.stringify({
    forwardTo,
    addresses,
    zoneId: zone.id,
    destinationId: destination.id,
  });
  const now = nowIso();
  await database
    .prepare(
      `INSERT INTO tenant_provisioning (customer_id, step, state, attempts, last_error, detail, next_attempt_at, updated_at)
       VALUES (?1, ?2, ?3, 1, NULL, ?4, NULL, ?5)
       ON CONFLICT(customer_id, step) DO UPDATE SET
         state = excluded.state, attempts = tenant_provisioning.attempts + 1,
         last_error = NULL, detail = excluded.detail, next_attempt_at = NULL, updated_at = excluded.updated_at`,
    )
    .bind(customerId, mailForwardStep(siteId), state, detail, now)
    .run();
  return {
    forwardTo,
    addresses,
    status: verified ? "active" : "pending",
    waitingFor: verified ? null : forwardTo,
    zoneId: zone.id,
    destinationId: destination.id,
  };
}

/**
 * Light scheduled pass over pending forwarding rows: if Cloudflare now reports the destination
 * verified, swap/create the routing rules and mark the row done. Rows still waiting stay pending
 * and no rule is touched. Runs from the existing minute cron; returns counts for the log.
 */
export async function sweepMailForwarding(
  database: D1Database,
  options: { api?: MailForwardingApi; limit?: number } = {},
): Promise<{ checked: number; activated: number; pending: number }> {
  const limit = options.limit ?? 25;
  const rows = await all<{ customer_id: string; step: string; detail: string | null }>(
    database
      .prepare(
        `SELECT customer_id, step, detail FROM tenant_provisioning
          WHERE substr(step, 1, length(?2)) = ?2 AND state = 'pending'
          ORDER BY updated_at LIMIT ?1`,
      )
      .bind(limit, MAIL_FORWARD_STEP_PREFIX),
  );
  if (!rows.length) return { checked: 0, activated: 0, pending: 0 };
  let api: MailForwardingApi;
  try {
    api = options.api ?? (await emailRoutingApi());
  } catch (error) {
    console.error("[mail-forwarding] sweep API unavailable", describeCloudflareError(error).slice(0, 200));
    return { checked: 0, activated: 0, pending: rows.length };
  }
  let destinations: DestinationAddress[];
  try {
    destinations = await api.listDestinations();
  } catch (error) {
    console.error("[mail-forwarding] sweep destination list failed", describeCloudflareError(error).slice(0, 200));
    return { checked: rows.length, activated: 0, pending: rows.length };
  }
  let activated = 0;
  for (const row of rows) {
    const siteId = row.step.slice(MAIL_FORWARD_STEP_PREFIX.length);
    const record = parseMailForwardingDetail(row.detail);
    if (!record.forwardTo || !record.addresses.length || !record.zoneId) continue;
    const forwardTo = record.forwardTo;
    try {
      const site = await first<{ domain: string | null }>(
        database.prepare("SELECT domain FROM sites WHERE id = ?1 AND customer_id = ?2").bind(siteId, row.customer_id),
      );
      const domain = normalizeDomain(site?.domain ?? null) ?? emailDomain(record.addresses[0] ?? "");
      if (!domain) continue;
      let destination = destinations.find((entry) => entry.email.trim().toLowerCase() === forwardTo) ?? null;
      if (!destination) {
        destination = await api.createDestination(forwardTo);
        destinations.push(destination);
      }
      if (!destinationVerified(destination)) continue;
      await applyForwardingRules(api, record.zoneId, record.addresses, forwardTo);
      await database
        .prepare("UPDATE tenant_provisioning SET state = 'done', last_error = NULL, updated_at = ?3 WHERE customer_id = ?1 AND step = ?2 AND state = 'pending'")
        .bind(row.customer_id, row.step, nowIso())
        .run();
      activated += 1;
    } catch (error) {
      console.error("[mail-forwarding] sweep row failed", row.customer_id, row.step, describeCloudflareError(error).slice(0, 200));
    }
  }
  return { checked: rows.length, activated, pending: rows.length - activated };
}

/**
 * The site's configured forward-to owner address, for hub form notifications. Only a record the
 * platform accepted (pending verification or active) is used; an unset or failed record is null.
 */
export async function forwardToAddress(database: D1Database, siteId: string): Promise<string | null> {
  const site = await siteRow(database, siteId);
  if (!site) return null;
  const record = await readMailForwardingRecord(database, site.customer_id, siteId);
  if (!record.forwardTo || !record.state || (record.state !== "pending" && record.state !== "done")) return null;
  return record.forwardTo;
}

/**
 * Drop any recipient that is on the site's own domain and whose Cloudflare Email Routing rule sends
 * it into a Worker (the retired legacy inbox loop). Same-domain addresses with no Worker target are
 * kept; if the rules cannot be checked the same-domain recipient is dropped (never risk the loop).
 */
export async function filterSafeRecipients(
  recipients: string[],
  siteDomain: string | null | undefined,
  deps: { api?: MailForwardingApi } = {},
): Promise<string[]> {
  const domain = normalizeDomain(siteDomain ?? null);
  if (!domain) return recipients;
  const sameDomain = recipients.filter((address) => isSameDomain(address, domain));
  if (!sameDomain.length) return recipients;
  let rules: RoutingRule[] | null = null;
  try {
    const api = deps.api ?? (await emailRoutingApi());
    const zone = await api.findZone(domain);
    if (zone) rules = await api.listRules(zone.id);
  } catch (error) {
    console.error("[mail-forwarding] routing rules could not be checked", domain, describeCloudflareError(error).slice(0, 200));
    rules = null;
  }
  if (!rules) return recipients.filter((address) => !isSameDomain(address, domain));
  return recipients.filter((address) => !isSameDomain(address, domain) || !rulesRouteAddressToWorker(rules, address));
}

/** The hub recipient guard with the real database and Cloudflare API. */
export async function safeRecipientsForSite(
  siteId: string,
  recipients: string[],
  deps: { api?: MailForwardingApi; database?: D1Database } = {},
): Promise<string[]> {
  if (!recipients.length) return recipients;
  const database = deps.database ?? (await db());
  const site = await first<{ domain: string | null }>(database.prepare("SELECT domain FROM sites WHERE id = ?1").bind(siteId));
  return filterSafeRecipients(recipients, site?.domain ?? null, deps);
}
