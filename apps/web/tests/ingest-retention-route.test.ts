import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setting: vi.fn(),
  database: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ setting: mocks.setting }));
vi.mock("@/lib/db", () => ({ db: mocks.database }));

import { GET } from "@/app/api/internal/platform/ingest/retention/route";
import { testDatabase, type TestD1 } from "./fixtures/fake-d1";

const TOKEN = "platform-internal-token";
let database: TestD1;
let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  mocks.database.mockResolvedValue(database);
  mocks.setting.mockImplementation(async (name: string) => (name === "PLATFORM_INTERNAL_TOKEN" ? TOKEN : undefined));
});

function request(token: string | null = TOKEN) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/internal/platform/ingest/retention", { headers });
}

describe("GET /api/internal/platform/ingest/retention", () => {
  it("requires the internal bearer and never reads user cookies", async () => {
    expect((await GET(request(null))).status).toBe(401);
    expect((await GET(request("wrong-token"))).status).toBe(403);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it("returns dry-run selection counts without deleting rows or objects", async () => {
    const old = "2026-09-01T00:00:00.000Z";
    sqlite
      .prepare(
        `INSERT INTO ingest_sources (source, token_sha256, allowed_tenants_json, media_allow_hosts_json, scopes_json, status, created_at, updated_at)
         VALUES ('srv-content-platform', ?, '["cust-a"]', '[]', '["ingest:write"]', 'active', ?, ?)`,
      )
      .run("d".repeat(64), old, old);
    sqlite
      .prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES ('gone-old', 'cust-a', ?)")
      .run(old);
    sqlite
      .prepare(
        `INSERT INTO ingest_records
          (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, cms_json,
           observed_at, accepted_at, availability, withdrawn, withdrawn_at, replacement_source_id, payload_r2_key)
         VALUES ('gone-old', 'srv-content-platform', 'old-1', 1, ?, ?, '{}', NULL, ?, ?, 'available', 0, NULL, NULL, NULL)`,
      )
      .run("a".repeat(64), "b".repeat(64), old, old);
    sqlite
      .prepare(
        `INSERT INTO ingest_batches
          (id, source, site_id, customer_id, mode, body_hash, body_r2_key, body_bytes, status, counts_json,
           created_at, updated_at, completed_at, lease_owner, lease_expires_at, attempts)
         VALUES ('ing_failed_old', 'srv-content-platform', 'site-x', 'cust-a', 'replace', ?, NULL, 2, 'failed', '{}', ?, ?, ?, NULL, NULL, 0)`,
      )
      .run("c".repeat(64), old, old, old);

    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as {
      dryRun: boolean;
      retention: { dryRun: boolean; selected: Record<string, number>; removed: Record<string, number>; failures: number };
      intake: { sites: number; candidates: number; failures: number };
    };
    expect(body.dryRun).toBe(true);
    expect(body.retention).toMatchObject({
      dryRun: true,
      failures: 0,
      selected: { deletedSites: 1, evidenceRecords: 1, failedBatches: 1 },
      removed: { deletedSites: 0, evidenceRecords: 0, failedBatches: 0 },
    });
    expect(body.intake).toEqual({ sites: 0, candidates: 0, failures: 0 });

    // Nothing was deleted by the dry-run report.
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_records WHERE site_id = 'gone-old'").get()).toEqual({ n: 1 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM ingest_batches WHERE id = 'ing_failed_old'").get()).toEqual({ n: 1 });
  });
});
