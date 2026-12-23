/**
 * A real SQLite database behind the app's small D1 interface.
 *
 * The invariants under test are constraints and SQL semantics — a UNIQUE key rejecting a second
 * claim, a fenced UPDATE changing nothing, a LEFT JOIN choosing the latest run — so a hand-written
 * in-memory fake would prove nothing. better-sqlite3 runs the repository's actual migrations.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { D1Database, D1PreparedStatement, D1Result, D1Value } from "@/lib/d1";

const MIGRATIONS = fileURLToPath(new URL("../../../../migrations/", import.meta.url));

class Statement implements D1PreparedStatement {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly sql: string,
    private readonly values: D1Value[] = [],
  ) {}

  bind(...values: D1Value[]): D1PreparedStatement {
    return new Statement(this.sqlite, this.sql, values);
  }

  /**
   * D1 accepts `?1` placeholders with positional values; better-sqlite3 treats `?1` as a named
   * parameter. Convert to `:p1` and bind an object, keeping the same numbering.
   */
  private query(): { sql: string; params: D1Value[] | Record<string, D1Value> } {
    if (!/\?\d+/.test(this.sql)) return { sql: this.sql, params: this.values };
    const numbered = this.sql.replace(/\?\d+/g, "");
    if (numbered.includes("?")) throw new Error("a statement cannot mix ? and ?N placeholders");
    const params: Record<string, D1Value> = {};
    this.values.forEach((value, index) => {
      params[`p${index + 1}`] = value;
    });
    return { sql: this.sql.replace(/\?(\d+)/g, ":p$1"), params };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const { sql, params } = this.query();
    return (this.sqlite.prepare(sql).get(params as never) as T | undefined) ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const { sql, params } = this.query();
    return { results: this.sqlite.prepare(sql).all(params as never) as T[], success: true, meta: {} };
  }

  async run(): Promise<D1Result> {
    const { sql, params } = this.query();
    const info = this.sqlite.prepare(sql).run(params as never);
    return { results: [], success: true, meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
  }
}

export class TestD1 implements D1Database {
  constructor(readonly sqlite: Database.Database) {}

  prepare(query: string): D1PreparedStatement {
    return new Statement(this.sqlite, query);
  }

  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    for (const statement of statements) results.push(await statement.run() as D1Result<T>);
    return results;
  }
}

export function testDatabase(): { database: TestD1; sqlite: Database.Database } {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  return { database: new TestD1(sqlite), sqlite };
}

export function seedCustomer(sqlite: Database.Database, id: string): void {
  sqlite.prepare("INSERT INTO customers (id, name) VALUES (?, ?)").run(id, `Fixture ${id}`);
}

export function seedBinding(sqlite: Database.Database, customerId: string, system: string, value: string): void {
  // CrawlSEO is not a binding: the account holds a project once its provisioning step is done,
  // and is then named `platform:<customerId>`. A fixture asking for a CrawlSEO project or site
  // gets that record; a site without a dashboard site id is reached at project level.
  if (system === "crawlseo_project" || system === "crawlseo_site") {
    seedCrawlseo(sqlite, customerId);
    return;
  }
  sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES (?, ?, ?)").run(customerId, system, value);
}

/** The account's CrawlSEO project, and each named dashboard site registered under it. */
export function seedCrawlseo(sqlite: Database.Database, customerId: string, siteIds: string[] = []): void {
  const step = sqlite.prepare(
    "INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES (?, ?, 'done', 0, '2026-12-01T00:00:00Z')",
  );
  step.run(customerId, "crawlseo_project");
  for (const siteId of siteIds) step.run(customerId, `crawlseo_site:${siteId}`);
}

export function seedProfile(sqlite: Database.Database, customerId: string, status: "draft" | "ready" = "ready", revision = 3): string {
  const id = `profile-${customerId}`;
  sqlite
    .prepare(
      `INSERT INTO business_profiles (id, customer_id, status, name, language, brief, facts_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, 'Fixture Bakery', 'en', 'A fixture business.', '["Open Tuesday to Sunday"]', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    )
    .run(id, customerId, status, revision);
  return id;
}

/**
 * The fixture tenant every executor test starts from.
 *
 * The Editorial tenant is an issued mapping and the CrawlSEO project is the provisioning record:
 * without both a job holds before any external call, so the fixture gives a complete (but
 * local) mapping. CrawlSEO is then `platform:<id>`.
 */
export function seedTenant(sqlite: Database.Database, id = "tenant-a", destination = "fixture-site"): void {
  seedCustomer(sqlite, id);
  seedBinding(sqlite, id, "wix_site", destination);
  seedBinding(sqlite, id, "crawlseo_project", `${destination}-project`);
  seedBinding(sqlite, id, "crawlseo_site", `${destination}-crawl`);
  seedBinding(sqlite, id, "editorial_tenant", `${destination}-editorial`);
  seedProfile(sqlite, id);
}
