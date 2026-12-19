import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { customerForOrganization } from "@/lib/accounts";
import { testDatabase } from "./fixtures/fake-d1";

/**
 * The canonical Editorial tenant of a customer is its customer id, established once by the
 * platform as a stored `editorial_tenant` binding (never derived at read time). These tests run
 * the real migration against the schema before it and exercise the customer-creation path.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    organizations: {
      getOrganization: async ({ organizationId }: { organizationId: string }) => ({
        name: `Fixture ${organizationId}`,
      }),
    },
  }),
}));

const MIGRATIONS = fileURLToPath(new URL("../../../migrations/", import.meta.url));
const MIGRATION = "0050_editorial_tenant_identity.sql";

type BindingRow = {
  customer_id: string;
  system: string;
  value: string;
  note: string | null;
};

function beforeMigration(): Database.Database {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql") && name < MIGRATION)
    .sort();
  for (const file of files) sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  return sqlite;
}

function applyMigration(sqlite: Database.Database): void {
  sqlite.exec(readFileSync(join(MIGRATIONS, MIGRATION), "utf8"));
}

function addCustomer(sqlite: Database.Database, id: string): void {
  sqlite.prepare("INSERT INTO customers (id, name) VALUES (?, ?)").run(id, `Fixture ${id}`);
}

function addBinding(sqlite: Database.Database, customerId: string, system: string, value: string): void {
  sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES (?, ?, ?)").run(customerId, system, value);
}

function bindingsOf(sqlite: Database.Database, customerId: string): { system: string; value: string }[] {
  return sqlite
    .prepare("SELECT system, value FROM bindings WHERE customer_id = ? ORDER BY system, value")
    .all(customerId) as { system: string; value: string }[];
}

describe("editorial_tenant canonical binding migration", () => {
  it("gives an unmapped customer its customer id as the Editorial tenant binding", () => {
    const sqlite = beforeMigration();
    addCustomer(sqlite, "unmapped");
    addBinding(sqlite, "unmapped", "crawlseo_project", "project-1");

    applyMigration(sqlite);

    expect(bindingsOf(sqlite, "unmapped")).toEqual([
      { system: "crawlseo_project", value: "project-1" },
      { system: "editorial_tenant", value: "unmapped" },
    ]);
  });

  it("collapses an ambiguous mapping that includes the customer id to the one canonical binding", () => {
    const sqlite = beforeMigration();
    addCustomer(sqlite, "atelier-harmonie");
    addBinding(sqlite, "atelier-harmonie", "editorial_tenant", "atelier");
    addBinding(sqlite, "atelier-harmonie", "editorial_tenant", "atelier-harmonie");
    addBinding(sqlite, "atelier-harmonie", "editorial_tenant", "site-id");
    addBinding(sqlite, "atelier-harmonie", "cicero_brand", "atelier");

    applyMigration(sqlite);

    expect(bindingsOf(sqlite, "atelier-harmonie")).toEqual([
      { system: "cicero_brand", value: "atelier" },
      { system: "editorial_tenant", value: "atelier-harmonie" },
    ]);
  });

  it("leaves an ambiguous mapping without the customer id untouched and adds nothing", () => {
    const sqlite = beforeMigration();
    addCustomer(sqlite, "ambiguous");
    addBinding(sqlite, "ambiguous", "editorial_tenant", "one");
    addBinding(sqlite, "ambiguous", "editorial_tenant", "two");

    applyMigration(sqlite);

    expect(bindingsOf(sqlite, "ambiguous")).toEqual([
      { system: "editorial_tenant", value: "one" },
      { system: "editorial_tenant", value: "two" },
    ]);
  });

  it("does not touch a site connection's own Editorial tenant mapping", () => {
    const sqlite = beforeMigration();
    addCustomer(sqlite, "sitecust");
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-1', 'sitecust', 'https://fixture.invalid', 'ready')")
      .run();
    sqlite
      .prepare(
        `INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, editorial_tenant)
         VALUES ('site-1', 'wix', 'headless-client', 'sealed', 'wix-meta-site-1', 'active', '2026-12-01T00:00:00Z', 'site-editorial')`,
      )
      .run();

    applyMigration(sqlite);

    expect(
      (sqlite.prepare("SELECT editorial_tenant FROM site_connections WHERE site_id = 'site-1'").get() as { editorial_tenant: string })
        .editorial_tenant,
    ).toBe("site-editorial");
    expect(bindingsOf(sqlite, "sitecust")).toEqual([{ system: "editorial_tenant", value: "sitecust" }]);
  });

  it("skips customers whose id is not path-safe", () => {
    const sqlite = beforeMigration();
    for (const id of ["bad id", "bad/id", "café", "bad~id"]) addCustomer(sqlite, id);
    addCustomer(sqlite, "safe.one_2-x");

    applyMigration(sqlite);

    for (const id of ["bad id", "bad/id", "café", "bad~id"]) expect(bindingsOf(sqlite, id)).toEqual([]);
    expect(bindingsOf(sqlite, "safe.one_2-x")).toEqual([{ system: "editorial_tenant", value: "safe.one_2-x" }]);
  });

  it("is idempotent on a second run", () => {
    const sqlite = beforeMigration();
    addCustomer(sqlite, "unmapped");
    addCustomer(sqlite, "canonical");
    addBinding(sqlite, "canonical", "editorial_tenant", "canonical");
    addBinding(sqlite, "canonical", "editorial_tenant", "extra");
    addCustomer(sqlite, "ambiguous");
    addBinding(sqlite, "ambiguous", "editorial_tenant", "one");
    addBinding(sqlite, "ambiguous", "editorial_tenant", "two");
    addCustomer(sqlite, "unsafe id");

    applyMigration(sqlite);
    const first = sqlite.prepare("SELECT customer_id, system, value, note FROM bindings ORDER BY customer_id, system, value").all() as BindingRow[];
    applyMigration(sqlite);
    const second = sqlite.prepare("SELECT customer_id, system, value, note FROM bindings ORDER BY customer_id, system, value").all() as BindingRow[];

    expect(second).toEqual(first);
  });
});

describe("editorial_tenant binding at customer creation", () => {
  it("inserts the canonical binding in the same batch as the customer and Clerk binding", async () => {
    const { database, sqlite } = testDatabase();
    state.database = database;

    const id = await customerForOrganization("org_new");
    const rows = sqlite
      .prepare("SELECT customer_id, system, value FROM bindings WHERE customer_id = ? ORDER BY system, value")
      .all(id) as { customer_id: string; system: string; value: string }[];

    expect(rows).toEqual([
      { customer_id: id, system: "clerk_org", value: "org_new" },
      { customer_id: id, system: "editorial_tenant", value: id },
    ]);
    expect(id).toMatch(/^[A-Za-z0-9._-]+$/);

    // A repeat arrival finds the organisation's binding and leaves the rows unchanged.
    expect(await customerForOrganization("org_new")).toBe(id);
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM bindings WHERE customer_id = ?").get(id)).toEqual({ count: 2 });
  });
});
