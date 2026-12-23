/**
 * The daily reconciler: one job, the same for every tenant. Each service has a small adapter that
 * lists only what carries the platform's naming (docs/ARCHITECTURE.md rule 9), with the owner the
 * name encodes and its last activity, and deletes one name through the service's own API.
 *
 * The owners are the live `sites` and `customers` rows; there is no allowlist. A resource with no
 * live owner is recorded in `reconcile_quarantine` when first seen, and deleted once it has stayed
 * orphaned for QUARANTINE_DAYS; the record is cleared if its owner reappears. A live site's
 * missing resource is reported, never created. Each run writes one summary line, shown on the
 * monitoring page next to the provisioning rows.
 *
 * Ships report-only: RECONCILE_DELETES is a shell constant, switched on in code once the owner has
 * approved the first list.
 */
import { cloudflare, CloudflareError, deleteHostKey, findDatabase, HOSTS_KV, readHostKey, scriptPath, SITE_ID, SITES_NAMESPACE, siteNames, type Cloudflare } from "@platform/sites";

import { subscriptionStillLive } from "./billing";
import { CrawlSeoHttpError, crawlseoGet, deleteCrawlseoTenant } from "./crawlseo";
import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import { requireSetting, setting } from "./env";
import { siteHosting } from "./publish-grants";

/** Report-only until the owner approves the first list. One switch for the whole platform. */
export const RECONCILE_DELETES = false;
export const QUARANTINE_DAYS = 7;
const DAY_MS = 86_400_000;
const RUN_SERVICE = "reconciler";
const RUN_NAME = "last-run";

export type Owner = { kind: "site" | "customer"; id: string };
export type Resource = { name: string; owner: Owner; lastActivity: string | null };
export type LiveOwners = { sites: Map<string, { customerId: string; platform: boolean }>; customers: Set<string> };
export type Adapter = {
  service: string;
  list(): Promise<Resource[]>;
  delete(name: string): Promise<void>;
  /** The names a live owner should have here; a missing one is reported, never created. */
  expected?(live: LiveOwners): string[];
  /** Listed and quarantined, never deleted, even with RECONCILE_DELETES on. */
  reportOnly?: true;
};

const site = (id: string): Owner => ({ kind: "site", id });
const customer = (id: string): Owner => ({ kind: "customer", id });
const ignoreMissing = (error: unknown) => {
  if (error instanceof CloudflareError && error.status === 404) return;
  throw error;
};
const SCRIPT_PREFIX = "wh-site-";
const siteOfScript = (script: string): string | null => {
  if (!script.startsWith(SCRIPT_PREFIX)) return null;
  const id = script.slice(SCRIPT_PREFIX.length);
  return SITE_ID.test(id) ? id : null;
};

// --- Cloudflare: D1, R2, dispatch scripts, Hosts KV ---------------------------------------------

/** Names are `d1:<db>`, `r2:<bucket>`, `script:<script>` and `kv:<key>`. */
export function cloudflareAdapter(cf: Cloudflare): Adapter {
  return {
    service: "cloudflare",
    async list() {
      const out: Resource[] = [];
      const databases = await cf.call<{ name: string; created_at?: string }[]>("GET", `/d1/database?name=${SCRIPT_PREFIX}&per_page=100`);
      for (const database of databases) {
        const id = siteOfScript(database.name);
        if (id) out.push({ name: `d1:${database.name}`, owner: site(id), lastActivity: database.created_at ?? null });
      }
      const { buckets = [] } = await cf.call<{ buckets?: { name: string; creation_date?: string }[] }>(
        "GET",
        `/r2/buckets?name_contains=${SCRIPT_PREFIX}&per_page=1000`,
      );
      for (const bucket of buckets) {
        const match = /^(wh-site-.+)-media$/.exec(bucket.name);
        const id = match ? siteOfScript(match[1]!) : null;
        if (id) out.push({ name: `r2:${bucket.name}`, owner: site(id), lastActivity: bucket.creation_date ?? null });
      }
      // A site's Worker lives in the dispatch namespace, or on the account for an older site.
      const scripts = new Map<string, string | null>();
      const inNamespace = await cf.call<{ id: string; modified_on?: string }[]>("GET", `/workers/dispatch/namespaces/${SITES_NAMESPACE}/scripts`);
      const onAccount = await cf.call<{ id: string; modified_on?: string }[]>("GET", "/workers/scripts");
      for (const script of [...inNamespace, ...onAccount]) {
        if (siteOfScript(script.id) && !scripts.has(script.id)) scripts.set(script.id, script.modified_on ?? null);
      }
      for (const [script, modified] of scripts) out.push({ name: `script:${script}`, owner: site(siteOfScript(script)!), lastActivity: modified });
      // Hosts KV: the owner is in the key (canonical:, ops:domain-switch:) or is the value of a
      // hostname key. Review and working labels expire on their own and are not listed.
      const keys = await cf.call<{ name: string; expiration?: number }[]>("GET", `/storage/kv/namespaces/${HOSTS_KV}/keys?limit=1000`);
      for (const key of keys) {
        if (key.expiration) continue;
        const keyed = /^(?:canonical|ops:domain-switch):(.+)$/.exec(key.name);
        if (keyed) {
          if (SITE_ID.test(keyed[1]!)) out.push({ name: `kv:${key.name}`, owner: site(keyed[1]!), lastActivity: null });
          continue;
        }
        if (key.name.includes(":") || !key.name.includes(".")) continue;
        const value = ((await readHostKey(cf, key.name)) ?? "").trim();
        if (SITE_ID.test(value)) out.push({ name: `kv:${key.name}`, owner: site(value), lastActivity: null });
      }
      return out;
    },
    async delete(name) {
      const [kind, ...rest] = name.split(":");
      const target = rest.join(":");
      if (kind === "d1") {
        const id = await findDatabase(cf, target);
        if (id) await cf.call("DELETE", `/d1/database/${id}`).catch(ignoreMissing);
      } else if (kind === "r2") {
        try {
          for (;;) {
            const objects = await cf.call<{ key: string }[]>("GET", `/r2/buckets/${target}/objects?per_page=1000`);
            if (!objects.length) break;
            await Promise.all(objects.map((o) => cf.call("DELETE", `/r2/buckets/${target}/objects/${encodeURIComponent(o.key)}`)));
          }
          await cf.call("DELETE", `/r2/buckets/${target}`);
        } catch (error) {
          ignoreMissing(error);
        }
      } else if (kind === "script") {
        await Promise.all(
          (["namespace", "account"] as const).map((placement) => cf.call("DELETE", `${scriptPath(target, placement)}?force=true`).catch(ignoreMissing)),
        );
      } else if (kind === "kv") {
        await deleteHostKey(cf, target);
      } else {
        throw new Error(`not a Cloudflare name: ${name}`);
      }
    },
    expected(live) {
      const names: string[] = [];
      for (const [id, owner] of live.sites) {
        if (!owner.platform) continue;
        const own = siteNames(id);
        names.push(`d1:${own.database}`, `r2:${own.bucket}`, `script:${own.script}`);
      }
      return names;
    },
  };
}

// --- GitHub: the `<siteId>-site` repositories ----------------------------------------------------

/** Names are `owner/<siteId>-site`. Delete archives the repository, as site deletion does. */
export function githubAdapter(token: string, owner: string): Adapter {
  const github = (path: string, init: { method?: string; body?: unknown } = {}) =>
    fetch(`https://api.github.com${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "WeAreHeadless/1.0",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const siteOfRepo = (repo: string): string | null => {
    const match = /^(.+)-site$/.exec(repo);
    return match && SITE_ID.test(match[1]!) ? match[1]! : null;
  };
  return {
    service: "github",
    async list() {
      const out: Resource[] = [];
      for (let page = 1; page < 50; page += 1) {
        const answer = await github(`/user/repos?affiliation=owner,collaborator,organization_member&per_page=100&page=${page}`);
        if (!answer.ok) throw new Error(`GitHub repository list: ${answer.status}`);
        const repos = (await answer.json()) as { name: string; owner: { login: string }; archived: boolean; pushed_at: string | null }[];
        for (const repo of repos) {
          const id = repo.owner.login === owner && !repo.archived ? siteOfRepo(repo.name) : null;
          if (id) out.push({ name: `${owner}/${repo.name}`, owner: site(id), lastActivity: repo.pushed_at });
        }
        if (repos.length < 100) break;
      }
      return out;
    },
    async delete(name) {
      const answer = await github(`/repos/${name}`, { method: "PATCH", body: { archived: true } });
      if (!answer.ok && answer.status !== 404) throw new Error(`GitHub archive ${name}: ${answer.status}`);
    },
    expected(live) {
      return [...live.sites].filter(([, value]) => value.platform).map(([id]) => `${owner}/${id}-site`);
    },
  };
}

// --- CrawlSEO: the `platform:<customerId>` projects ----------------------------------------------

/**
 * Projects only, through the internal platform API: `GET /projects` lists every project with its
 * external id, and `DELETE /tenants/{customerId}` retires one. It returns no siteRef and no
 * activity, so CrawlSEO sites are not reconciled and lastActivity is null. A retired project
 * stays in the list (retiredAt is not returned); the quarantine's deletion record keeps it from
 * being retired again.
 */
export function crawlseoAdapter(): Adapter {
  const PREFIX = "platform:";
  return {
    service: "crawlseo",
    async list() {
      const { items = [] } = await crawlseoGet<{ items?: { externalProjectId?: string | null }[] }>("/api/internal/platform/projects");
      return items
        .map((item) => item.externalProjectId ?? "")
        .filter((name) => name.startsWith(PREFIX) && name.length > PREFIX.length)
        .map((name) => ({ name, owner: customer(name.slice(PREFIX.length)), lastActivity: null }));
    },
    async delete(name) {
      if (!name.startsWith(PREFIX)) throw new Error(`not a platform project: ${name}`);
      await deleteCrawlseoTenant(name.slice(PREFIX.length)).catch((error) => {
        if (!(error instanceof CrawlSeoHttpError && error.status === 404)) throw error;
      });
    },
    expected(live) {
      return [...live.customers].map((id) => `${PREFIX}${id}`);
    },
  };
}

// --- Editorial: tenants (report-only) --------------------------------------------------------------

/**
 * Names are Editorial tenant names, from Editorial `GET /v1/tenants` (admin:tenants, the
 * dashboard's Editorial token) with each tenant's last post activity. The owner is the customer
 * that names the tenant (a site connection's or the customer's issued `editorial_tenant`), else the
 * customer whose id is the tenant name, which is how a tenant is named by default. Report-only:
 * deleting a tenant is part of customer deletion (`deleteEditorialTenants`), not of this sweep.
 */
export function editorialAdapter(database: D1Database): Adapter {
  return {
    service: "editorial",
    reportOnly: true,
    async list() {
      const base = (await setting("EDITORIAL_URL"))?.replace(/\/$/, "");
      const token = await setting("EDITORIAL_TOKEN");
      if (!base || !token) throw new Error("EDITORIAL_URL or EDITORIAL_TOKEN is not configured");
      const response = await fetch(`${base}/v1/tenants`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Editorial GET /v1/tenants returned ${response.status}`);
      const body = (await response.json().catch(() => null)) as { items?: { tenant?: unknown; lastActivityAt?: unknown }[] } | null;
      const named = await all<{ tenant: string; customer_id: string }>(
        database.prepare(
          `SELECT value AS tenant, customer_id FROM bindings WHERE system = 'editorial_tenant'
           UNION
           SELECT c.editorial_tenant AS tenant, s.customer_id FROM site_connections c JOIN sites s ON s.id = c.site_id
            WHERE c.editorial_tenant IS NOT NULL AND c.editorial_tenant != ''`,
        ),
      );
      const ownerOf = new Map(named.map((row) => [row.tenant, row.customer_id]));
      return (body?.items ?? [])
        .filter((item): item is { tenant: string; lastActivityAt?: unknown } => typeof item.tenant === "string" && item.tenant.length > 0)
        .map((item) => ({
          name: item.tenant,
          owner: customer(ownerOf.get(item.tenant) ?? item.tenant),
          lastActivity: typeof item.lastActivityAt === "string" ? item.lastActivityAt : null,
        }));
    },
    async delete(name) {
      throw new Error(`report-only: Editorial tenant ${name} is deleted with its customer`);
    },
  };
}

// --- Cicero: brands (report-only) ------------------------------------------------------------------

/**
 * Names are Cicero brand ids; a brand is named by its customer id (docs/ARCHITECTURE.md rule 9).
 * Cicero has no brand list yet (docs/AUDIT-2026-12.md): the adapter reads `GET <CICERO_URL>/v1/brands`
 * (`{items:[{brand, lastActivityAt}]}`, bearer CICERO_TOKEN) once Cicero serves it, and until then
 * the run reports "list failed: cicero". Report-only, never deletes.
 */
export function ciceroAdapter(): Adapter {
  return {
    service: "cicero",
    reportOnly: true,
    async list() {
      const base = (await setting("CICERO_URL"))?.replace(/\/$/, "");
      const token = await setting("CICERO_TOKEN");
      if (!base || !token) throw new Error("Cicero has no brand list API yet (CICERO_URL/CICERO_TOKEN not configured)");
      const response = await fetch(`${base}/v1/brands`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Cicero GET /v1/brands returned ${response.status}`);
      const body = (await response.json().catch(() => null)) as { items?: { brand?: unknown; lastActivityAt?: unknown }[] } | null;
      return (body?.items ?? [])
        .filter((item): item is { brand: string; lastActivityAt?: unknown } => typeof item.brand === "string" && item.brand.length > 0)
        .map((item) => ({
          name: item.brand,
          owner: customer(item.brand),
          lastActivity: typeof item.lastActivityAt === "string" ? item.lastActivityAt : null,
        }));
    },
    async delete(name) {
      throw new Error(`report-only: Cicero brand ${name}`);
    },
  };
}

// --- The dashboard's own D1: rows keyed by a site or customer that is gone -----------------------

/** Parent tables whose rows are referenced by a child table that carries no site/customer key. */
const CHILDREN: Record<string, { table: string; column: string }> = {
  business_profiles: { table: "intake_messages", column: "profile_id" },
  runs: { table: "run_artifacts", column: "run_id" },
  content_jobs: { table: "content_job_runs", column: "job_id" },
};
const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Names are `<table>.<column>:<id>`. The sites and customers tables are the owners and are not
 * listed. ingest_* rows are purged with their R2 payloads by the retention sweep 90 days after a
 * tombstone (docs/INGESTION-API.md §9): for those, the name is `ingest:<siteId>` and delete writes
 * the missing tombstone. A subscription row is removed only when Stripe confirms it has ended.
 */
export function d1Adapter(database: D1Database): Adapter {
  async function keyedTables(): Promise<{ table: string; column: "site_id" | "customer_id"; stamp: string | null }[]> {
    const tables = await all<{ name: string; sql: string | null }>(
      database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\'"),
    );
    const out: { table: string; column: "site_id" | "customer_id"; stamp: string | null }[] = [];
    for (const table of tables) {
      if (!IDENT.test(table.name) || ["sites", "customers", "d1_migrations", "ingest_site_deletions"].includes(table.name)) continue;
      const columns = [...(table.sql ?? "").matchAll(/^\s*"?([a-z_]+)"?\s+[A-Za-z]/gm)].map((match) => match[1]!);
      const stamp = ["updated_at", "created_at", "observed_at"].find((column) => columns.includes(column)) ?? null;
      for (const column of ["site_id", "customer_id"] as const) {
        // Evidence is keyed by its site; the tombstone carries the customer.
        if (table.name.startsWith("ingest_") && column === "customer_id") continue;
        if (columns.includes(column)) out.push({ table: table.name, column, stamp });
      }
    }
    return out;
  }
  return {
    service: "d1",
    async list() {
      const out = new Map<string, Resource>();
      for (const { table, column, stamp } of await keyedTables()) {
        const owners = column === "site_id" ? "sites" : "customers";
        const ingest = table.startsWith("ingest_");
        const rows = await all<{ id: string; last: string | null }>(
          database.prepare(
            `SELECT ${column} AS id, ${stamp ? `MAX(${stamp})` : "NULL"} AS last FROM ${table}
              WHERE ${column} IS NOT NULL AND ${column} NOT IN (SELECT id FROM ${owners})
              ${ingest ? `AND ${column} NOT IN (SELECT site_id FROM ingest_site_deletions)` : ""}
              GROUP BY ${column}`,
          ),
        );
        for (const row of rows) {
          const owner = column === "site_id" ? site(row.id) : customer(row.id);
          const name = ingest ? `ingest:${row.id}` : `${table}.${column}:${row.id}`;
          const seen = out.get(name);
          const last = [seen?.lastActivity, row.last].filter((value): value is string => Boolean(value)).sort().pop() ?? null;
          out.set(name, { name, owner, lastActivity: last });
        }
      }
      return [...out.values()];
    },
    async delete(name) {
      const match = /^([a-z_]+)(?:\.(site_id|customer_id))?:(.+)$/.exec(name);
      if (!match) throw new Error(`not a D1 name: ${name}`);
      const [, table, column, id] = match as unknown as [string, string, string | undefined, string];
      if (table === "ingest" && !column) {
        const known = await first<{ customer_id: string }>(
          database.prepare("SELECT customer_id FROM ingest_batches WHERE site_id = ?1 LIMIT 1").bind(id),
        );
        await database
          .prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?1, ?2, ?3) ON CONFLICT(site_id) DO NOTHING")
          .bind(id, known?.customer_id ?? "", nowIso())
          .run();
        return;
      }
      if (!column || !(await keyedTables()).some((scope) => scope.table === table && scope.column === column)) {
        throw new Error(`not a keyed table: ${name}`);
      }
      if (table === "subscriptions") {
        const rows = await all<{ id: string | null; status: string }>(
          database.prepare(`SELECT stripe_subscription_id AS id, status FROM subscriptions WHERE ${column} = ?1`).bind(id),
        );
        for (const row of rows) if (await subscriptionStillLive(row)) throw new Error("refused: Stripe holds a live or unconfirmed subscription");
      }
      const child = CHILDREN[table];
      const statements = [
        ...(child
          ? [database.prepare(`DELETE FROM ${child.table} WHERE ${child.column} IN (SELECT id FROM ${table} WHERE ${column} = ?1)`).bind(id)]
          : []),
        database.prepare(`DELETE FROM ${table} WHERE ${column} = ?1`).bind(id),
      ];
      await database.batch(statements);
    },
  };
}

// --- The run ---------------------------------------------------------------------------------

export type ReconcileReport = {
  at: string;
  deletes: boolean;
  orphans: { service: string; name: string; owner: Owner; lastActivity: string | null; firstSeen: string; due: boolean; result: string | null }[];
  missing: { service: string; name: string }[];
  cleared: number;
  errors: { service: string; error: string }[];
  summary: string;
};

export async function readLiveOwners(database: D1Database): Promise<LiveOwners> {
  const sites = await all<{ id: string; customer_id: string; provider: string; hosting: string | null }>(
    database.prepare("SELECT id, customer_id, provider, hosting FROM sites"),
  );
  const customers = await all<{ id: string }>(database.prepare("SELECT id FROM customers"));
  return {
    sites: new Map(sites.map((row) => [row.id, { customerId: row.customer_id, platform: siteHosting(row) === "platform" }])),
    customers: new Set(customers.map((row) => row.id)),
  };
}

const ownerLive = (live: LiveOwners, owner: Owner) => (owner.kind === "site" ? live.sites.has(owner.id) : live.customers.has(owner.id));

/**
 * One reconcile pass over every adapter. An adapter whose list fails is skipped for this run (its
 * quarantine records are left as they are) and the error is in the summary.
 */
export async function reconcile(
  database: D1Database,
  adapters: Adapter[],
  options: { now?: number; deletes?: boolean } = {},
): Promise<ReconcileReport> {
  const now = options.now ?? Date.now();
  const deletes = options.deletes ?? RECONCILE_DELETES;
  const at = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  const live = await readLiveOwners(database);
  const report: ReconcileReport = { at, deletes, orphans: [], missing: [], cleared: 0, errors: [], summary: "" };

  for (const adapter of adapters) {
    let listed: Resource[];
    try {
      listed = await adapter.list();
    } catch (error) {
      report.errors.push({ service: adapter.service, error: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      continue;
    }
    const names = new Set(listed.map((resource) => resource.name));
    for (const name of adapter.expected?.(live) ?? []) if (!names.has(name)) report.missing.push({ service: adapter.service, name });

    const records = new Map(
      (
        await all<{ name: string; first_seen: string; deleted_at: string | null; result: string | null }>(
          database.prepare("SELECT name, first_seen, deleted_at, result FROM reconcile_quarantine WHERE service = ?1").bind(adapter.service),
        )
      ).map((row) => [row.name, row]),
    );
    const orphaned = new Set<string>();
    for (const resource of listed) {
      if (ownerLive(live, resource.owner)) continue;
      orphaned.add(resource.name);
      let record = records.get(resource.name);
      // Already deleted (a retired CrawlSEO project still listed): nothing more to do.
      if (record?.deleted_at && record.result === "deleted") continue;
      if (!record) {
        record = { name: resource.name, first_seen: at, deleted_at: null, result: null };
        await database
          .prepare("INSERT INTO reconcile_quarantine (service, name, first_seen) VALUES (?1, ?2, ?3)")
          .bind(adapter.service, resource.name, at)
          .run();
      }
      const due = now - Date.parse(record.first_seen) >= QUARANTINE_DAYS * DAY_MS;
      let result: string | null = record.result;
      if (due && deletes && !adapter.reportOnly) {
        try {
          await adapter.delete(resource.name);
          result = "deleted";
        } catch (error) {
          result = `error: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`;
        }
        await database
          .prepare("UPDATE reconcile_quarantine SET deleted_at = ?3, result = ?4 WHERE service = ?1 AND name = ?2")
          .bind(adapter.service, resource.name, at, result)
          .run();
      }
      report.orphans.push({
        service: adapter.service,
        name: resource.name,
        owner: resource.owner,
        lastActivity: resource.lastActivity,
        firstSeen: record.first_seen,
        due,
        result,
      });
    }
    // An owner that reappeared, or a resource gone by other means: its open record is cleared.
    for (const record of records.values()) {
      if (record.result === "deleted" || orphaned.has(record.name)) continue;
      await database.prepare("DELETE FROM reconcile_quarantine WHERE service = ?1 AND name = ?2").bind(adapter.service, record.name).run();
      report.cleared += 1;
    }
  }

  const deleted = report.orphans.filter((orphan) => orphan.result === "deleted").length;
  const failed = report.orphans.filter((orphan) => orphan.result?.startsWith("error")).length;
  const due = report.orphans.filter((orphan) => orphan.due && !orphan.result).length;
  report.summary =
    `${deletes ? "" : "report-only: "}${report.orphans.length} orphaned (${due} due${deletes ? `, ${deleted} deleted, ${failed} failed` : ""}), ` +
    `${report.missing.length} missing on live sites, ${report.cleared} cleared` +
    (report.errors.length ? `; list failed: ${report.errors.map((entry) => entry.service).join(", ")}` : "");
  await database
    .prepare(
      `INSERT INTO reconcile_quarantine (service, name, first_seen, deleted_at, result) VALUES (?1, ?2, ?3, NULL, ?4)
       ON CONFLICT(service, name) DO UPDATE SET first_seen = excluded.first_seen, result = excluded.result`,
    )
    .bind(RUN_SERVICE, RUN_NAME, at, report.summary)
    .run();
  return report;
}

/** The last run's summary line, for the monitoring page. */
export async function readReconcileSummary(database: D1Database): Promise<{ at: string; summary: string } | null> {
  const row = await first<{ first_seen: string; result: string | null }>(
    database.prepare("SELECT first_seen, result FROM reconcile_quarantine WHERE service = ?1 AND name = ?2").bind(RUN_SERVICE, RUN_NAME),
  ).catch(() => null);
  return row?.result ? { at: row.first_seen, summary: row.result } : null;
}

/** The scheduled run: every adapter, built from the shell's existing settings. */
export async function runReconciler(database: D1Database, now = Date.now()): Promise<ReconcileReport> {
  const cf = cloudflare({ accountId: await requireSetting("CLOUDFLARE_ACCOUNT_ID"), apiToken: await requireSetting("CLOUDFLARE_SITES_TOKEN") });
  const owner = ((await setting("SITE_REPO_OWNER")) ?? "").trim() || "weareheadless";
  const adapters = [
    cloudflareAdapter(cf),
    githubAdapter(await requireSetting("GITHUB_CODE_TOKEN"), owner),
    crawlseoAdapter(),
    editorialAdapter(database),
    ciceroAdapter(),
    d1Adapter(database),
  ];
  return reconcile(database, adapters, { now });
}
