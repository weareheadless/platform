import { expect, it, vi } from "vitest";
import { seedCustomer, seedCrawlseo, testDatabase } from "./fixtures/fake-d1";
import { readPageResult, verifiedPages } from "@/lib/marketing-impact";
import { crawlseoGet } from "@/lib/crawlseo";

vi.mock("@/lib/crawlseo", () => ({ crawlseoGet: vi.fn() }));

it("matches only approved, live, read-back publications to a unique site", async () => {
  const { database, sqlite } = testDatabase();
  seedCustomer(sqlite, "a");
  sqlite.exec(`
    INSERT INTO sites(id,customer_id,url,status) VALUES ('s','a','https://example.org','ready');
    INSERT INTO content_jobs(id,customer_id,content_kind,instruction,destination_ref,created_by,created_at,updated_at)
      VALUES ('j','a','article','write','dest','owner','now','now');
    INSERT INTO content_job_runs(id,job_id,definition_revision,definition_json,occurrence_key,trigger,stage,
      outcome,generation_key,artifact_hash,approval_hash,approval_actor,external_entry_id,external_revision,
      delivery_receipt,created_at,updated_at)
      VALUES ('r','j',1,'{"customerId":"a","jobId":"j","definitionRevision":1,"delivery":"publish"}',
      'manual:r','manual','finished','succeeded','key','hash','hash','owner','e','2',
      '{"state":"ok","entryId":"e","revision":"2","live":true,"url":"https://example.org/p","readAt":"2026-10-01T00:00:00Z"}','now','now');
  `);
  const pages = () => verifiedPages(database, "a", "s");
  expect(await pages()).toMatchObject([{ id: "r", jobId: "j" }]);
  expect(await verifiedPages(database, "b", "s")).toEqual([]);
  seedCrawlseo(sqlite, "a", ["s"]);
  const viewer = { actorId: "owner", canAccess: vi.fn(async () => true), canDecide: async () => false };
  const scope = { business: "a", site: "native", project: "project" };
  const result = { scope, verified: "2026-10-01T00:00:00Z", url: "https://example.org/p", mature: true,
    before: { start: "2026-09-02", end: "2026-09-29", days: 28, clicks: 0, impressions: 10 },
    after: { start: "2026-10-01", end: "2026-10-28", days: 10, clicks: null, impressions: null } };
  const read = async (response: unknown) => {
    vi.mocked(crawlseoGet).mockResolvedValueOnce(scope).mockResolvedValueOnce(response);
    return readPageResult(database, viewer, "a", "s", true);
  };
  expect((await read(result))?.result).toEqual(result);
  expect((await read({ ...result, mature: false }))?.result).toBeNull();
  expect((await read({ ...result,
    before: { ...result.before, start: "2026-09-03", end: "2026-09-30" },
    after: { ...result.after, start: "2026-10-02", end: "2026-10-29" },
  }))?.result).toBeNull();
  expect((await read({ ...result, scope: { ...scope, site: "other" } }))?.result).toBeNull();
  expect((await read({ ...result, after: { ...result.after, clicks: 0 } }))?.result).toBeNull();
  viewer.canAccess.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await read(result)).toBeNull();
  for (const change of ["approval_hash='other'", "outcome='delivery_unknown'", "external_revision='3'",
    "external_revision=NULL, delivery_receipt=json_remove(delivery_receipt,'$.revision')",
    "definition_json=json_set(definition_json,'$.delivery','draft')",
    "delivery_receipt=json_set(delivery_receipt,'$.live',0)"]) {
    sqlite.exec(`SAVEPOINT fixture; UPDATE content_job_runs SET ${change}`);
    expect(await pages()).toEqual([]);
    sqlite.exec("ROLLBACK TO fixture; RELEASE fixture");
  }
  sqlite.exec("INSERT INTO sites(id,customer_id,url,status) VALUES ('s2','a','https://example.org','ready')");
  expect(await pages()).toEqual([]);
  sqlite.close();
});
