/**
 * Operator path for moving a site's own domain from its legacy Worker onto the platform,
 * and back again. The owner's normal connect path (lib/domain.ts) uses Cloudflare for SaaS
 * custom hostnames on weareheadless.site; a site that already owns a Workers Custom Domain
 * on its own zone cannot use that path (a zone route would fight the platform catch-all).
 *
 * Switch, for one platform site and its hostnames:
 *   1. validate the site row, the existing Workers Custom Domains (must all be on one legacy
 *      Worker) and the wh-hosts KV keys (a hostname owned by another site is refused); when none
 *      exist, attach domains in matching account zones directly to wh-dispatch instead.
 *   2. record the legacy custom-domain records, previous KV values and previous site row in
 *      wh-hosts under `ops:domain-switch:<siteId>` (encoded so the KV API's JSON handling
 *      cannot misread it) — rollback reads this record;
 *   3. write wh-hosts: each hostname → site id, `canonical:<siteId>` → the canonical host;
 *   4. re-point each Custom Domain in place (PUT /workers/domains/{id}, same record id) to
 *      wh-dispatch, with no delete/attach gap; the keys are given a moment to propagate so the
 *      first request through dispatch already resolves;
 *   5. set sites.domain / domain_status and trigger the normal CrawlSEO site step.
 * Rollback reverses the same steps from the recorded state: re-points the Custom Domains to
 * the legacy Worker in place, restores or deletes the KV keys, restores the site row, and
 * triggers the site step again. `dryRun` returns the plan without writing or calling to move.
 */
import { attachWorkerDomain, deleteHostKey, detachWorkerDomain, DISPATCH_WORKER, findZone, listWorkerDomains, readHostKey, repointWorkerDomain, writeHostKey, type Cloudflare, type WorkerDomain } from "@platform/sites";

import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { requestSiteProvisioning } from "./tenant-provisioning";

export class DomainSwitchError extends Error {
  constructor(readonly code: string, readonly status: number, message?: string) {
    super(message ?? code);
    this.name = "DomainSwitchError";
  }
}

const SWITCH_KEY_PREFIX = "ops:domain-switch:";
const SWITCH_VALUE_PREFIX = "wh-switch-v1:";
// Cloudflare KV writes are eventually consistent: documented to reach every edge within 60s.
// The host keys are written before the Custom Domains move and the move waits out that window,
// so a request that reaches wh-dispatch the moment the domain is re-pointed already resolves.
const DEFAULT_KV_SETTLE_MS = 60_000;
const MAX_KV_SETTLE_MS = 120_000;

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const SITE_ID = /^[a-z0-9][a-z0-9-]{1,40}[a-z0-9]$/;

export type SiteDomainSwitchInput = {
  customerId: string;
  siteId: string;
  hostnames?: unknown;
  canonical?: unknown;
  legacyService?: unknown;
  rollback?: boolean;
  dryRun?: boolean;
  propagationMs?: unknown;
};

type SiteRow = {
  id: string;
  customer_id: string;
  name: string | null;
  url: string;
  status: string;
  provider: string;
  hosting: string | null;
  domain: string | null;
  domain_id: string | null;
  domain_status: string | null;
};

type SwitchRecord = {
  version: 1;
  capturedAt: string;
  customerId: string;
  siteId: string;
  hostnames: string[];
  canonical: string;
  legacyService: string;
  legacyRecords: WorkerDomain[];
  attachedHostnames?: string[];
  previousHosts: Record<string, string | null>;
  previousCanonical: string | null;
  previousSite: { domain: string | null; domain_id: string | null; domain_status: string | null };
  note?: string;
};

function binaryFromBase64(text: string): string {
  return atob(text);
}

function encodeRecord(record: SwitchRecord): string {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `${SWITCH_VALUE_PREFIX}${btoa(binary)}`;
}

function decodeRecord(value: string): SwitchRecord {
  if (!value.startsWith(SWITCH_VALUE_PREFIX)) throw new DomainSwitchError("invalid_switch_record", 500, "the recorded switch state is not in the expected format");
  const binary = binaryFromBase64(value.slice(SWITCH_VALUE_PREFIX.length));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as SwitchRecord;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.legacyRecords) || !Array.isArray(parsed.hostnames) ||
    (parsed.attachedHostnames !== undefined && !Array.isArray(parsed.attachedHostnames))) {
    throw new DomainSwitchError("invalid_switch_record", 500, "the recorded switch state is incomplete");
  }
  return parsed;
}

const switchKey = (siteId: string) => `${SWITCH_KEY_PREFIX}${siteId}`;
const canonicalKey = (siteId: string) => `canonical:${siteId}`;

function hostnameOf(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new DomainSwitchError("invalid_hostname", 400, "each hostname must be a non-empty string");
  const host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!HOSTNAME.test(host)) throw new DomainSwitchError("invalid_hostname", 400, `not a hostname: ${raw}`);
  return host;
}

function normalizeHostnames(raw: unknown): { hostnames: string[]; canonical: string } {
  if (!Array.isArray(raw) || raw.length === 0) throw new DomainSwitchError("hostnames_required", 400, "hostnames must be a non-empty array");
  const hostnames: string[] = [];
  for (const item of raw) {
    const host = hostnameOf(item);
    if (!hostnames.includes(host)) hostnames.push(host);
  }
  return { hostnames, canonical: hostnames[0]! };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readSite(database: D1Database, customerId: string, siteId: string): Promise<SiteRow> {
  if (!SITE_ID.test(siteId)) throw new DomainSwitchError("invalid_site_id", 400, `invalid site id: ${siteId}`);
  const site = await first<SiteRow>(
    database
      .prepare("SELECT id, customer_id, name, url, status, provider, hosting, domain, domain_id, domain_status FROM sites WHERE id = ?1 AND customer_id = ?2")
      .bind(siteId, customerId),
  );
  if (!site) throw new DomainSwitchError("site_not_found", 404, "no such site for this customer");
  if (site.provider === "wix" || site.hosting === "wix" || site.hosting === "worker") {
    throw new DomainSwitchError("not_platform_site", 409, "site-domain-switch applies to platform sites (provider emdash, hosting platform)");
  }
  return site;
}

async function readRecord(cf: Cloudflare, siteId: string): Promise<SwitchRecord | null> {
  const raw = await readHostKey(cf, switchKey(siteId));
  if (raw === null || raw === "") return null;
  return decodeRecord(raw);
}

function summarizeRecord(record: WorkerDomain) {
  return {
    id: record.id,
    hostname: record.hostname,
    zone_id: record.zone_id,
    zone_name: record.zone_name,
    service: record.service,
    environment: record.environment,
    enabled: record.enabled,
    previews_enabled: record.previews_enabled,
  };
}

async function restoreKv(cf: Cloudflare, record: SwitchRecord) {
  for (const [host, value] of Object.entries(record.previousHosts)) {
    if (value === null) await deleteHostKey(cf, host);
    else await writeHostKey(cf, host, value);
  }
  if (record.previousCanonical === null) await deleteHostKey(cf, canonicalKey(record.siteId));
  else await writeHostKey(cf, canonicalKey(record.siteId), record.previousCanonical);
}

async function restoreSiteRow(database: D1Database, record: SwitchRecord) {
  await database
    .prepare("UPDATE sites SET domain = ?2, domain_id = ?3, domain_status = ?4, updated_at = ?5 WHERE id = ?1")
    .bind(record.siteId, record.previousSite.domain, record.previousSite.domain_id, record.previousSite.domain_status, nowIso())
    .run();
}

async function triggerCrawlseo(database: D1Database, customerId: string, siteId: string): Promise<{ queued: boolean; error?: string }> {
  try {
    await requestSiteProvisioning(database, customerId, siteId);
    return { queued: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[domain-switch] CrawlSEO provisioning hook", message);
    return { queued: false, error: message.slice(0, 200) };
  }
}

/**
 * Switch or roll back a site's domain. Returns the plan with `dryRun: true` before writing, and
 * the performed steps otherwise. Throws DomainSwitchError for refusals and partial failures.
 */
export async function runSiteDomainSwitch(database: D1Database, cf: Cloudflare, input: SiteDomainSwitchInput): Promise<Record<string, unknown>> {
  const customerId = typeof input.customerId === "string" ? input.customerId.trim() : "";
  const siteId = typeof input.siteId === "string" ? input.siteId.trim() : "";
  if (!customerId) throw new DomainSwitchError("customer_id_required", 400, "customerId is required");
  if (!siteId) throw new DomainSwitchError("site_id_required", 400, "siteId is required");
  const dryRun = input.dryRun === true;
  const site = await readSite(database, customerId, siteId);
  const currentDomains = await listWorkerDomains(cf);

  if (input.rollback === true) {
    const record = await readRecord(cf, siteId);
    if (!record) throw new DomainSwitchError("no_recorded_switch", 409, "no recorded switch state for this site; nothing to roll back");
    if (record.customerId !== customerId) throw new DomainSwitchError("record_customer_mismatch", 409, "the recorded switch belongs to another customer");

    const currentForHosts = record.legacyRecords.map((legacy) => {
      const current = currentDomains.find((domain) => domain.hostname === legacy.hostname) ?? null;
      return { legacy, current: current ? summarizeRecord(current) : null };
    });
    const attachedHostnames = record.attachedHostnames ?? [];
    const attachedCurrent = attachedHostnames.map((hostname) => {
      const current = currentDomains.find((domain) => domain.hostname === hostname) ?? null;
      return { hostname, current: current ? summarizeRecord(current) : null };
    });
    if (dryRun) {
      return {
        dryRun: true,
        mode: "rollback",
        customerId,
        siteId,
        hostnames: record.hostnames,
        canonical: record.canonical,
        legacyService: record.legacyService,
        recordedAt: record.capturedAt,
        legacyRecords: record.legacyRecords.map(summarizeRecord),
        currentDomains: currentForHosts,
        previousSite: record.previousSite,
        currentSite: { domain: site.domain, domain_id: site.domain_id, domain_status: site.domain_status },
        previousKv: { hosts: record.previousHosts, canonical: record.previousCanonical },
        changes: {
          customDomains: attachedHostnames.length
            ? attachedHostnames.map((host) => `${host}: detach from ${DISPATCH_WORKER}`)
            : record.legacyRecords.map((legacy) => `${legacy.hostname}: ${DISPATCH_WORKER} → ${legacy.service} (in place)`),
          kv: "restore recorded wh-hosts values (delete keys that did not exist)",
          site: `restore domain/domain_id/domain_status from the recorded state`,
          crawlseo: `would queue crawlseo_site:${siteId}`,
        },
      };
    }

    const results: Array<{ hostname: string; action: string; record: ReturnType<typeof summarizeRecord> }> = [];
    try {
      if (attachedHostnames.length) {
        for (const item of attachedCurrent) {
          if (item.current?.service === DISPATCH_WORKER) {
            await detachWorkerDomain(cf, item.current.id);
            results.push({ hostname: item.hostname, action: "detached", record: item.current });
          } else if (item.current) {
            results.push({ hostname: item.hostname, action: "unchanged", record: item.current });
          } else {
            results.push({ hostname: item.hostname, action: "unchanged", record: { id: "", hostname: item.hostname, zone_id: "", zone_name: "", service: "", environment: "", enabled: false, previews_enabled: false } });
          }
        }
      } else for (const legacy of record.legacyRecords) {
        const latest = await listWorkerDomains(cf);
        const current = latest.find((domain) => domain.hostname === legacy.hostname) ?? null;
        if (!current) {
          const attached = await attachWorkerDomain(cf, legacy);
          results.push({ hostname: legacy.hostname, action: "attached", record: summarizeRecord(attached) });
        } else if (current.service === legacy.service) {
          results.push({ hostname: legacy.hostname, action: "unchanged", record: summarizeRecord(current) });
        } else {
          const updated = await repointWorkerDomain(cf, current, legacy.service);
          results.push({ hostname: legacy.hostname, action: "repointed", record: summarizeRecord(updated) });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new DomainSwitchError("rollback_failed", 502, `rolling back ${siteId} failed: ${message.slice(0, 280)}`);
    }
    await restoreKv(cf, record);
    await restoreSiteRow(database, record);
    await deleteHostKey(cf, switchKey(siteId));
    const crawlseo = await triggerCrawlseo(database, customerId, siteId);
    return {
      dryRun: false,
      mode: "rollback",
      customerId,
      siteId,
      hostnames: record.hostnames,
      canonical: record.canonical,
      legacyService: record.legacyService,
      domains: results,
      site: { domain: record.previousSite.domain, domain_id: record.previousSite.domain_id, domain_status: record.previousSite.domain_status },
      crawlseo,
    };
  }

  // Switch.
  const { hostnames, canonical: defaultCanonical } = normalizeHostnames(input.hostnames);
  const canonical = input.canonical === undefined || input.canonical === null || input.canonical === "" ? defaultCanonical : hostnameOf(input.canonical);
  if (!hostnames.includes(canonical)) throw new DomainSwitchError("canonical_not_in_hostnames", 400, "canonical must be one of the hostnames");

  const records: WorkerDomain[] = [];
  for (const host of hostnames) {
    const record = currentDomains.find((domain) => domain.hostname.toLowerCase() === host);
    if (record) records.push(record);
  }
  const hasAll = records.length === hostnames.length;
  if (!hasAll && records.length !== 0) throw new DomainSwitchError("custom_domain_missing", 409, "some hostnames have no Workers Custom Domain; all must exist or none may exist");
  const attachMode = records.length === 0 && !(typeof input.legacyService === "string" && input.legacyService.trim());
  if (records.length === 0 && !attachMode) throw new DomainSwitchError("custom_domain_missing", 409, `no Workers Custom Domain exists for the requested hostnames`);
  const zones = new Map<string, { id: string; name: string }>();
  if (attachMode) {
    for (const host of hostnames) {
      const zone = await findZone(cf, host);
      if (!zone) throw new DomainSwitchError("zone_missing", 409, `no Cloudflare zone in this account for ${host}`);
      zones.set(host, zone);
    }
  }
  const dispatchRecords = records.filter((record) => record.service === DISPATCH_WORKER);
  if (records.length > 0 && dispatchRecords.length === records.length) {
    throw new DomainSwitchError("already_switched", 409, `all hostnames already point at ${DISPATCH_WORKER}; use rollback mode to restore the legacy Worker`);
  }
  if (dispatchRecords.length > 0) {
    throw new DomainSwitchError("mixed_custom_domains", 409, "some hostnames already point at wh-dispatch while others do not; resolve the split before switching");
  }
  let legacyService = typeof input.legacyService === "string" && input.legacyService.trim() ? input.legacyService.trim() : "";
  const services = [...new Set(records.map((record) => record.service))];
  if (legacyService) {
    if (legacyService === DISPATCH_WORKER) throw new DomainSwitchError("invalid_legacy_service", 400, `legacyService cannot be ${DISPATCH_WORKER}`);
    if (records.some((record) => record.service !== legacyService)) {
      throw new DomainSwitchError("legacy_service_mismatch", 409, `the Custom Domains do not all point at ${legacyService}`);
    }
  } else if (!attachMode) {
    if (services.length !== 1) throw new DomainSwitchError("legacy_service_ambiguous", 409, "the Custom Domains point at different Workers; pass legacyService");
    legacyService = services[0]!;
  }

  const previousHosts: Record<string, string | null> = {};
  for (const host of hostnames) {
    const value = await readHostKey(cf, host);
    if (value !== null && value !== siteId) {
      throw new DomainSwitchError("host_mapped_to_other_site", 409, `${host} is already mapped to another site (${value})`);
    }
    previousHosts[host] = value;
  }
  const previousCanonical = await readHostKey(cf, canonicalKey(siteId));
  const previousSite = { domain: site.domain, domain_id: site.domain_id, domain_status: site.domain_status };
  const record: SwitchRecord = {
    version: 1,
    capturedAt: nowIso(),
    customerId,
    siteId,
    hostnames,
    canonical,
    legacyService: attachMode ? "" : legacyService,
    legacyRecords: records.map(({ id, zone_id, zone_name, hostname, service, environment, cert_id, previews_enabled, enabled }) => ({
      id,
      zone_id,
      zone_name,
      hostname,
      service,
      environment,
      ...(cert_id ? { cert_id } : {}),
      previews_enabled,
      enabled,
    })),
    ...(attachMode ? { attachedHostnames: hostnames } : {}),
    previousHosts,
    previousCanonical,
    previousSite,
  };
  const settleMs = (() => {
    const requested = typeof input.propagationMs === "number" && Number.isFinite(input.propagationMs) ? input.propagationMs : DEFAULT_KV_SETTLE_MS;
    return Math.max(0, Math.min(MAX_KV_SETTLE_MS, Math.round(requested)));
  })();

  if (dryRun) {
    return {
      dryRun: true,
      mode: "switch",
      customerId,
      siteId,
      hostnames,
      canonical,
      legacyService: attachMode ? null : legacyService,
      customDomains: records.map(summarizeRecord),
      previousSite,
      previousKv: { hosts: previousHosts, canonical: previousCanonical },
      recordKey: switchKey(siteId),
      settleMs,
      changes: {
        kv: { hosts: Object.fromEntries(hostnames.map((host) => [host, siteId])), [canonicalKey(siteId)]: canonical },
        customDomains: attachMode
          ? hostnames.map((host) => `${host}: attach → ${DISPATCH_WORKER} (zone ${zones.get(host)!.name})`)
          : records.map((item) => `${item.hostname}: ${item.service} → ${DISPATCH_WORKER} (PUT /workers/domains/${item.id}, in place, same id)`),
        site: { domain: canonical, domain_id: null, domain_status: "active" },
        crawlseo: `would queue crawlseo_site:${siteId}`,
      },
    };
  }

  let moved: WorkerDomain[] = [];
  const attached: WorkerDomain[] = [];
  let siteUpdated = false;
  try {
    await writeHostKey(cf, switchKey(siteId), encodeRecord(record));
    for (const host of hostnames) await writeHostKey(cf, host, siteId);
    await writeHostKey(cf, canonicalKey(siteId), canonical);
    // KV writes propagate asynchronously to every edge. Move traffic only after the mapping has
    // had a moment to land so the first request routed to wh-dispatch resolves to this site.
    if (settleMs > 0) await sleep(settleMs);
    if (attachMode) {
      for (const host of hostnames) {
        const zone = zones.get(host)!;
        attached.push(await attachWorkerDomain(cf, { zone_id: zone.id, zone_name: zone.name, hostname: host, service: DISPATCH_WORKER, environment: "production", enabled: true, previews_enabled: false }));
      }
    } else {
      for (const current of records) {
        const updated = await repointWorkerDomain(cf, current, DISPATCH_WORKER);
        moved.push(updated);
      }
    }
    await database
      .prepare("UPDATE sites SET domain = ?2, domain_id = NULL, domain_status = 'active', updated_at = ?3 WHERE id = ?1 AND customer_id = ?4")
      .bind(siteId, canonical, nowIso(), customerId)
      .run();
    siteUpdated = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Restore anything that moved, and put the KV keys and site row back as they were.
    for (const updated of moved.reverse()) {
      try {
        const latest = await listWorkerDomains(cf);
        const current = latest.find((domain) => domain.id === updated.id);
        if (current && current.service === DISPATCH_WORKER) await repointWorkerDomain(cf, current, legacyService);
      } catch (restoreError) {
        console.error("[domain-switch] restore domain failed", updated.hostname, restoreError instanceof Error ? restoreError.message : "failed");
      }
    }
    for (const updated of attached.reverse()) {
      try { await detachWorkerDomain(cf, updated.id); }
      catch (restoreError) { console.error("[domain-switch] detach domain failed", updated.hostname, restoreError instanceof Error ? restoreError.message : "failed"); }
    }
    try {
      await restoreKv(cf, record);
    } catch (restoreError) {
      console.error("[domain-switch] restore kv failed", restoreError instanceof Error ? restoreError.message : "failed");
    }
    if (siteUpdated) await restoreSiteRow(database, record).catch(() => undefined);
    throw new DomainSwitchError("switch_failed", 502, `switching ${siteId} failed and was undone: ${message.slice(0, 280)}`);
  }

  const crawlseo = await triggerCrawlseo(database, customerId, siteId);
  return {
    dryRun: false,
    mode: "switch",
    customerId,
    siteId,
    hostnames,
    canonical,
    legacyService: attachMode ? null : legacyService,
    domains: (attachMode ? attached : moved).map((item) => ({ action: attachMode ? "attached" : "repointed", record: summarizeRecord(item) })),
    site: { domain: canonical, domain_id: null, domain_status: "active" },
    recorded: { key: switchKey(siteId), capturedAt: record.capturedAt },
    crawlseo,
  };
}
