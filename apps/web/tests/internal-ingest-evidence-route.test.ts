import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setting: vi.fn(),
  database: vi.fn(),
}));
const cloud = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

vi.mock("@/lib/env", () => ({ setting: mocks.setting }));
vi.mock("@/lib/db", () => ({ db: mocks.database }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: cloud.env }) }));

import { GET } from "@/app/api/internal/platform/sites/[siteId]/ingest/evidence/route";
import { FakeEvidenceBucket } from "./fixtures/ingest-fixtures";
import { seedCustomer, testDatabase, type TestD1 } from "./fixtures/fake-d1";

const TOKEN = "platform-internal-token";
const SITE = "site-a";
const CUSTOMER = "cust-a";
const SOURCE = "srv-content-platform";
const EXTERNAL = "jade";
const REVISION = 2;
const HASH = "f".repeat(64);
const ACCEPTED = "2026-12-21T14:40:27.000Z";
const PAYLOAD_KEY = `sites/${SITE}/${SOURCE}/2026/12/${HASH}.json`;
const PAYLOAD = { schemaVersion: 1, siteId: SITE, source: SOURCE, externalId: EXTERNAL, revision: REVISION, semanticHash: HASH };

let database: TestD1;
let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let bucket: FakeEvidenceBucket;

beforeEach(async () => {
  const made = testDatabase();
  database = made.database;
  sqlite = made.sqlite;
  bucket = new FakeEvidenceBucket();
  cloud.env = { INGEST_EVIDENCE: bucket };
  mocks.database.mockResolvedValue(database);
  mocks.setting.mockImplementation(async (name: string) => (name === "PLATFORM_INTERNAL_TOKEN" ? TOKEN : undefined));

  seedCustomer(sqlite, CUSTOMER);
  seedCustomer(sqlite, "cust-b");
  sqlite
    .prepare(
      `INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at)
       VALUES (?, ?, 'Site A', 'https://site-a.example', 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    )
    .run(SITE, CUSTOMER);
  sqlite
    .prepare(
      `INSERT INTO ingest_records
        (site_id, source, external_id, revision, semantic_hash, content_hash, state_json, cms_json,
         observed_at, accepted_at, availability, withdrawn, withdrawn_at, replacement_source_id, payload_r2_key)
       VALUES (?, ?, ?, ?, ?, ?, '{}', NULL, ?, ?, 'available', 0, NULL, NULL, ?)`,
    )
    .run(SITE, SOURCE, EXTERNAL, REVISION, HASH, "a".repeat(64), ACCEPTED, ACCEPTED, PAYLOAD_KEY);
  await bucket.put(PAYLOAD_KEY, JSON.stringify(PAYLOAD));
});

function request(options: {
  token?: string | null;
  site?: string;
  params?: Record<string, string | null>;
} = {}) {
  const params: Record<string, string> = {
    tenantId: CUSTOMER,
    source: SOURCE,
    externalId: EXTERNAL,
    revision: String(REVISION),
    semanticHash: HASH,
  };
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value === null) delete params[key];
    else params[key] = value;
  }
  const query = new URLSearchParams(params);
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? TOKEN : options.token;
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`https://platform.test/api/internal/platform/sites/${encodeURIComponent(options.site ?? SITE)}/ingest/evidence?${query.toString()}`, {
    headers,
  });
}

const call = (req: Request, site = SITE) => GET(req, { params: Promise.resolve({ siteId: site }) });

describe("GET /api/internal/platform/sites/:siteId/ingest/evidence", () => {
  it("requires the internal bearer", async () => {
    expect((await call(request({ token: null }))).status).toBe(401);
    expect((await call(request({ token: "wrong-token" }))).status).toBe(403);
    expect(mocks.database).not.toHaveBeenCalled();
  });

  it("validates the citation tuple", async () => {
    expect((await call(request({ params: { semanticHash: "not-a-hash" } }))).status).toBe(400);
    expect((await call(request({ params: { revision: "0" } }))).status).toBe(400);
    expect((await call(request({ params: { tenantId: null } }))).status).toBe(400);
  });

  it("returns the dated record and payload for the owning tenant only", async () => {
    const response = await call(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = (await response.json()) as {
      evidence: Record<string, unknown>;
      citation: Record<string, unknown>;
      payload: unknown;
    };
    expect(body.evidence).toMatchObject({
      siteId: SITE,
      tenantId: CUSTOMER,
      source: SOURCE,
      externalId: EXTERNAL,
      revision: REVISION,
      semanticHash: HASH,
      acceptedAt: ACCEPTED,
      evidenceKey: PAYLOAD_KEY,
      withdrawn: false,
    });
    expect(body.citation).toEqual({
      evidenceId: `${SITE}:${SOURCE}:${EXTERNAL}:${REVISION}:${HASH}`,
      siteId: SITE,
      source: SOURCE,
      externalId: EXTERNAL,
      revision: REVISION,
      semanticHash: HASH,
      asOf: ACCEPTED,
    });
    expect(body.payload).toEqual(PAYLOAD);

    // Another tenant gets the same 404 as an absent record; a wrong hash/revision/site is 404.
    expect((await call(request({ params: { tenantId: "cust-b" } }))).status).toBe(404);
    expect((await call(request({ params: { semanticHash: "0".repeat(64) } }))).status).toBe(404);
    expect((await call(request({ params: { revision: "3" } }))).status).toBe(404);
    expect((await call(request({ site: "site-b" }), "site-b")).status).toBe(404);
  });

  it("keeps evidence citable by its tenant after site deletion during the retention window", async () => {
    sqlite.prepare("DELETE FROM sites WHERE id = ?").run(SITE);
    sqlite
      .prepare("INSERT INTO ingest_site_deletions (site_id, customer_id, deleted_at) VALUES (?, ?, ?)")
      .run(SITE, CUSTOMER, new Date().toISOString());
    expect((await call(request())).status).toBe(200);
    expect((await call(request({ params: { tenantId: "cust-b" } }))).status).toBe(404);
  });

  it("reports a missing evidence payload without exposing partial metadata", async () => {
    bucket.objects.delete(PAYLOAD_KEY);
    const response = await call(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "evidence_payload_unavailable" });
  });
});
