import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement, D1Value } from "@/lib/d1";
import { recordMarketingFact, type MarketingFactChange } from "@/lib/marketing-facts";
import type { MembershipLookup } from "@/lib/marketing-owner";
import { readCurrentMarketingStory } from "@/lib/marketing-current-story";
import { initialiseMarketingPlan, type ConfirmMarketingStoryCommand } from "@/lib/marketing-plan-origin";
import { saveProfile, type Brandscript } from "@/lib/profile";
import { seedBinding, seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";

const customerId = "fixture-business";
const foreign = "fixture-foreign";
const siteId = "fixture-site";
const sibling = "fixture-sibling";
const foreignSite = "fixture-foreign-site";
const profileId = `profile-${customerId}`;
const owner = { actorId: "user_owner", organizationId: "org_fixture", designationId: "grant-1" };
const identity = { userId: owner.actorId, orgId: owner.organizationId };
const member = vi.fn<MembershipLookup["member"]>();
const membership: MembershipLookup = { member, members: async () => [] };
const liveMember = { userId: owner.actorId, role: "org:member", name: "Fixture Owner" };
const viewer = { actorId: owner.actorId, canAccess: vi.fn(), canDecide: vi.fn() };
const segment = {
  key: "first", name: "First visitors", desire: "An easy visit",
  problem: { external: "Unclear hours", internal: "Worry", philosophical: "A visit should be easy" },
  empathy: "We understand.", proof: ["The entrance is open."], plan: ["Check", "Book", "Visit"],
  directCta: "Book a visit", stakes: "A wasted trip", success: "A successful visit",
  villain: "Confusion", transitionalCta: "Read the guide", searchStages: ["how to visit"],
} satisfies Brandscript["segments"][number];
const story: Brandscript = { oneLiner: "Plan your visit.", segments: [segment, { ...segment, key: "second" }] };

let fixture: ReturnType<typeof testDatabase>;
let db: D1Database;
let beforeBatch: (() => void | Promise<void>) | undefined;
let loseResponse: boolean;
let storyJson: string;

const execute = (sql: string, ...values: D1Value[]) => fixture.sqlite.prepare(sql).run(...values);
const rows = (table: string) => fixture.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
const noPlan = () => {
  expect(rows("marketing_plans")).toEqual([]);
  expect(rows("marketing_story_provenance")).toEqual([]);
};
const command = (overrides: Partial<ConfirmMarketingStoryCommand> = {}): ConfirmMarketingStoryCommand => ({
  kind: "confirm_story", customerId, siteId, profileId, profileRevision: 3, contextRevision: 0, retryId: "origin-1",
  designationId: owner.designationId, profileSiteId: null, expectedStoryJson: storyJson, ...overrides,
});
const confirm = (input: unknown = command()) => initialiseMarketingPlan(db, viewer, identity, membership, input);
const fact = (overrides: Partial<MarketingFactChange> = {}) => recordMarketingFact(db, viewer, {
  customerId, siteId: null, retryId: "fact-1", factId: "hours", baseRevision: 0, at: "2026-12-31T10:00:00Z",
  value: "Open today.", question: null, ...overrides,
}, owner);

// The shared SQLite fixture applies the migrations, but its batch is sequential. Execute
// batches in a real SQLite transaction for these tests; a workerd check below proves D1 behavior.
function atomicDatabase(): D1Database {
  const queries = new WeakMap<D1PreparedStatement, { sql: string; values: D1Value[] }>();
  const prepare = (sql: string, values: D1Value[] = []): D1PreparedStatement => {
    const base = fixture.database.prepare(sql).bind(...values);
    const statement: D1PreparedStatement = {
      bind: (...args) => prepare(sql, args), first: () => base.first(), all: () => base.all(), run: () => base.run(),
    };
    queries.set(statement, { sql, values });
    return statement;
  };
  return { prepare, async batch(statements) {
    const hook = beforeBatch;
    beforeBatch = undefined;
    await hook?.();
    const results = fixture.sqlite.transaction(() => statements.map(statement => {
      const { sql, values } = queries.get(statement)!;
      const info = /\?\d+/.test(sql)
        ? fixture.sqlite.prepare(sql.replace(/\?(\d+)/g, ":p$1"))
          .run(Object.fromEntries(values.map((value, index) => [`p${index + 1}`, value])))
        : fixture.sqlite.prepare(sql).run(...values);
      return { success: true, meta: { changes: info.changes }, results: [] };
    }))();
    if (loseResponse) {
      loseResponse = false;
      throw new Error("response lost after commit");
    }
    return results;
  } };
}

beforeEach(async () => {
  vi.resetAllMocks();
  fixture = testDatabase();
  db = atomicDatabase();
  beforeBatch = undefined;
  loseResponse = false;
  seedCustomer(fixture.sqlite, customerId);
  seedCustomer(fixture.sqlite, foreign);
  seedBinding(fixture.sqlite, customerId, "clerk_org", owner.organizationId);
  for (const [id, customer] of [[siteId, customerId], [sibling, customerId], [foreignSite, foreign]]) {
    execute("INSERT INTO sites (id, customer_id, status, url) VALUES (?, ?, 'ready', ?)", id!, customer!, `https://${id}.invalid`);
  }
  execute(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, 'admin', '2025-01-01T00:00:00Z')`,
  owner.designationId, customerId, owner.organizationId, owner.actorId);
  seedProfile(fixture.sqlite, customerId);
  await saveProfile(fixture.database, profileId, { brandscript: story });
  storyJson = fixture.sqlite.prepare("SELECT brandscript_json FROM business_profiles WHERE id = ?").pluck().get(profileId) as string;
  viewer.canAccess.mockResolvedValue(true);
  viewer.canDecide.mockResolvedValue(true);
  member.mockResolvedValue(liveMember);
});

afterEach(() => fixture.sqlite.close());

describe("Marketing plan origin", () => {
  it("reads only the explicitly confirmed story and tracks the accepted ledger, without inferring approval", async () => {
    const read = (target = { customerId, siteId }) => readCurrentMarketingStory(db, viewer, identity, target, membership);
    expect(await read()).toBeNull();
    expect(await fact()).toBe("accepted");
    expect(await confirm(command({ contextRevision: 1 }))).toMatchObject({ state: "recorded" });
    const accepted = { story: JSON.parse(storyJson), planRevision: 0, contextRevision: 1, storyRevision: 1 };
    expect(await read()).toEqual(accepted);
    expect(await read({ customerId, siteId: sibling })).toBeNull();
    expect(await read({ customerId: foreign, siteId: foreignSite })).toBeNull();
    expect(await fact({ retryId: "fact-2", baseRevision: 1, value: "Open tomorrow." })).toBe("accepted");
    expect(await read()).toEqual({ ...accepted, contextRevision: 2 });
    viewer.canDecide.mockResolvedValueOnce(false);
    expect(await read()).toBeNull();
    member.mockResolvedValueOnce(null);
    expect(await read()).toBeNull();
    member.mockImplementationOnce(async () => {
      execute("UPDATE business_profiles SET revision = revision + 1 WHERE id = ?", profileId);
      return liveMember;
    });
    expect(await read()).toBeNull();
  });

  it("only records on explicit confirmation and pins the true Settings source without side effects", async () => {
    noPlan();
    const profiles = rows("business_profiles");
    const result = await confirm();
    expect(result).toMatchObject({ state: "recorded", currentStoryMatch: true, receipt: {
      profileId, profileRevision: 3, profileSiteId: null, siteId, storyRevision: 1, planRevision: 0, contextRevision: 0,
    } });
    if (result.state !== "recorded") throw new Error("expected receipt");
    expect(rows("marketing_story_provenance")).toEqual([{
      customer_id: customerId, story_revision: 1, context_revision: 0, confirmed_site_id: siteId,
      profile_id: profileId, profile_site_id: null, profile_revision: 3, story_json: storyJson,
      actor_id: owner.actorId, organization_id: owner.organizationId, designation_id: owner.designationId,
      retry_id: "origin-1", confirmed_at: result.receipt.confirmedAt, designated_at: "2025-01-01T00:00:00Z",
    }]);
    expect(rows("marketing_plans")).toEqual([{ customer_id: customerId, story_revision: 1, plan_revision: 0, context_revision: 0 }]);
    expect(rows("business_profiles")).toEqual(profiles);
    for (const table of ["marketing_fact_events", "marketing_facts", "marketing_decisions", "marketing_job_intents"]) {
      expect(rows(table)).toEqual([]);
    }
    expect(() => execute("UPDATE marketing_story_provenance SET story_json = 'changed'")).toThrow("immutable");
    expect(() => execute("DELETE FROM marketing_story_provenance")).toThrow("immutable");
    expect(() => execute("INSERT OR REPLACE INTO marketing_story_provenance SELECT * FROM marketing_story_provenance")).toThrow("immutable");
    execute("DELETE FROM marketing_plans");
    noPlan();
  });

  it("starts at the full accepted ledger across business and sibling scopes, not stale replies or projections", async () => {
    expect(await fact()).toBe("accepted");
    execute(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision, question_id, question_revision)
      VALUES (?, ?, 'hours', 0, 'question-1', 2)`, customerId, sibling);
    expect(await fact({ siteId: sibling, retryId: "fact-2", kind: "constraint", sourceId: "owner-input",
      question: { id: "question-1", revision: 2 } })).toBe("accepted");
    expect(await fact({ retryId: "fact-3", baseRevision: 1, value: null })).toBe("accepted");
    expect(await fact({ retryId: "stale", baseRevision: 0 })).toBe("retained_stale");
    execute("UPDATE marketing_fact_events SET projected_revision = 99 WHERE retry_id = 'fact-1'");
    const history = rows("marketing_fact_events");
    expect(await confirm()).toMatchObject({ state: "stale", reason: "context_mismatch" });
    noPlan();
    expect(await confirm(command({ contextRevision: 3 }))).toMatchObject({ state: "recorded", receipt: { contextRevision: 3 } });
    expect(rows("marketing_fact_events")).toEqual(history);
  });

  it.each([
    ["gap", "context_revision = 3"],
    ["duplicate", "context_revision = 1"],
    ["non-integer", "context_revision = 1.5"],
    ["unsafe", "context_revision = 9007199254740992"],
    ["malformed JSON", "payload_json = 'oops'"],
    ["payload business", "payload_json = json_set(payload_json, '$.customerId', 'another')"],
    ["payload site", "payload_json = json_set(payload_json, '$.siteId', 'another')"],
    ["payload retry", "payload_json = json_set(payload_json, '$.retryId', 'another')"],
    ["payload fact", "payload_json = json_set(payload_json, '$.factId', 'another')"],
    ["payload unknown field", "payload_json = json_set(payload_json, '$.unexpected', 'data')"],
    ["payload value requiring cleanup", "payload_json = json_set(payload_json, '$.value', ' padded ')"],
    ["payload invalid time", "payload_json = json_set(payload_json, '$.at', 'yesterday')"],
    ["row actor", "actor_id = 'not an actor'"],
    ["fact revision", "fact_revision = 3"],
    ["broken fact lineage", "fact_revision = 2, payload_json = json_set(payload_json, '$.baseRevision', 1)"],
  ])("refuses corrupt accepted history: %s", async (_, mutation) => {
    expect(await fact()).toBe("accepted");
    expect(await fact({ siteId: sibling, retryId: "fact-2" })).toBe("accepted");
    execute(`UPDATE marketing_fact_events SET ${mutation} WHERE retry_id = 'fact-2'`);
    expect(await confirm(command({ contextRevision: 2 }))).toMatchObject({ state: "refused", reason: "invalid_accepted_history" });
    noPlan();
  });

  it.each([
    ["invalid JSON", () => "invalid"],
    ["extra field", () => JSON.stringify({ ...story, extra: "Not canonical." })],
    ["whitespace cleaned", () => JSON.stringify({ ...story, oneLiner: " untrimmed " })],
    ["over the limit", () => JSON.stringify({ ...story, oneLiner: "a".repeat(501) })],
    ["duplicate JSON property", () => storyJson.replace("{", '{"oneLiner":"Hidden",')],
    ["duplicate segment key", () => JSON.stringify({ ...story, segments: [segment, segment] })],
    ["lost plan step", () => JSON.stringify({ ...story, segments: [{ ...segment, plan: ["one", "two"] }] })],
    ["skipped proof item", () => JSON.stringify({ ...story, segments: [{ ...segment, proof: [null] }] })],
  ])("refuses an invalid stored story: %s", async (_, malformed) => {
    const raw = malformed();
    execute("UPDATE business_profiles SET brandscript_json = ? WHERE id = ?", raw, profileId);
    expect(await confirm(command({ expectedStoryJson: raw }))).toMatchObject({ state: "refused", reason: "invalid_story" });
    noPlan();
  });

  it("requires the exact revision, profile and original segment order", async () => {
    for (const patch of [
      { profileId: "other-profile" }, { profileRevision: 2 }, { profileSiteId: siteId },
      { expectedStoryJson: JSON.stringify({ ...story, segments: [...story.segments].reverse() }) },
    ]) {
      expect(await confirm(command(patch))).toMatchObject({ state: "stale", reason: "profile_mismatch" });
    }
    noPlan();
  });

  it("accepts a uniquely eligible site-scoped profile only for its own ready site", async () => {
    execute("UPDATE business_profiles SET site_id = ? WHERE id = ?", siteId, profileId);
    for (const selected of [sibling, foreignSite]) {
      expect(await confirm(command({ profileSiteId: siteId, siteId: selected }))).toMatchObject({ state: "stale" });
    }
    noPlan();
    expect(await confirm(command({ profileSiteId: siteId }))).toMatchObject({ state: "recorded", receipt: { profileSiteId: siteId } });
  });

  it.each([
    "UPDATE business_profiles SET status = 'draft'",
    "UPDATE business_profiles SET brandscript_json = NULL",
    "UPDATE business_profiles SET customer_id = 'fixture-foreign'",
    "UPDATE sites SET status = 'creating'",
    "INSERT INTO business_profiles (id, customer_id, site_id, status) VALUES ('ambiguous', 'fixture-business', 'fixture-site', 'ready')",
  ])("refuses a missing, ineligible or ambiguous source: %s", async sql => {
    execute(sql);
    expect(await confirm()).toMatchObject({ state: "stale" });
    noPlan();
  });

  it("requires access, decision permission, live membership, an exact designation and signed actor", async () => {
    viewer.canAccess.mockResolvedValueOnce(false);
    expect(await confirm()).toMatchObject({ state: "refused" });
    viewer.canDecide.mockResolvedValueOnce(false);
    expect(await confirm()).toMatchObject({ state: "refused" });
    member.mockResolvedValueOnce(null);
    expect(await confirm()).toMatchObject({ state: "refused" });
    expect(await confirm(command({ designationId: "earlier-grant" }))).toMatchObject({ state: "refused" });
    expect(await initialiseMarketingPlan(db, viewer, { ...identity, userId: "user_other" }, membership, command()))
      .toMatchObject({ state: "refused" });
    expect(await initialiseMarketingPlan(db, viewer, identity, { members: membership.members } as MembershipLookup, command()))
      .toMatchObject({ state: "unavailable" });
    member.mockResolvedValueOnce(liveMember).mockResolvedValueOnce(null);
    expect(await confirm()).toMatchObject({ state: "refused" });
    noPlan();
  });

  it.each([
    "UPDATE marketing_owner_designations SET revoked_at = 'later', revoked_by = 'admin'",
    "UPDATE marketing_owner_designations SET designated_at = '2025-02-01T00:00:00Z'",
    "UPDATE marketing_owner_designations SET replaced_by = 'replacement'",
    "UPDATE bindings SET value = 'org_rebound' WHERE system = 'clerk_org'",
    "UPDATE business_profiles SET revision = revision + 1",
    "UPDATE business_profiles SET brandscript_json = '{}' ",
    "UPDATE business_profiles SET site_id = 'fixture-site'",
    "UPDATE business_profiles SET status = 'draft'",
    "UPDATE sites SET status = 'creating'",
    "UPDATE sites SET customer_id = 'fixture-foreign' WHERE id = 'fixture-site'",
    "INSERT INTO business_profiles (id, customer_id, status) VALUES ('ambiguous', 'fixture-business', 'ready')",
  ])("fences local changes after the last membership check: %s", async sql => {
    beforeBatch = () => { execute(sql); };
    expect(["stale", "refused"]).toContain((await confirm()).state);
    noPlan();
  });

  it("refuses a new accepted event at commit, and a same-revision ledger rewrite", async () => {
    expect(await fact()).toBe("accepted");
    beforeBatch = async () => {
      expect(await fact({ siteId: sibling, retryId: "fact-2" })).toBe("accepted");
    };
    expect(await confirm(command({ contextRevision: 1 }))).toMatchObject({ state: "stale", reason: "write_fence_moved" });
    noPlan();
    beforeBatch = () => {
      execute("UPDATE marketing_fact_events SET payload_json = json_set(payload_json, '$.value', 'Changed.') WHERE retry_id = 'fact-2'");
    };
    expect(await confirm(command({ contextRevision: 2 }))).toMatchObject({ state: "stale", reason: "write_fence_moved" });
    noPlan();
  });

  it.each(["invalid", "9999-01-01T00:00:00Z"])("rejects an invalid grant: %s", async at => {
    execute("UPDATE marketing_owner_designations SET designated_at = ?", at);
    expect(await confirm()).toMatchObject({ state: "refused" });
    noPlan();
  });

  it.each([
    "UPDATE marketing_owner_designations SET designated_at = '2024-12-01T00:00:00Z'",
    "UPDATE marketing_story_provenance SET confirmed_at = '2024-12-31T23:59:59.999999Z'",
    "UPDATE marketing_story_provenance SET confirmed_at = '9999-01-01T00:00:00Z'",
    "UPDATE marketing_plans SET context_revision = 0",
  ])("withholds a damaged historical receipt: %s", async sql => {
    expect(await fact()).toBe("accepted");
    const input = command({ contextRevision: 1 });
    expect(await confirm(input)).toMatchObject({ state: "recorded" });
    execute("DROP TRIGGER marketing_story_provenance_no_update");
    execute(sql);
    expect(await confirm(input)).toMatchObject({ state: "unavailable" });
  });

  it("does not claim a later story revision still matches the initial confirmation", async () => {
    expect(await confirm()).toMatchObject({ state: "recorded" });
    execute("UPDATE marketing_plans SET story_revision = 2");
    expect(await confirm()).toMatchObject({ state: "replay", currentStoryMatch: false });
  });

  it("does not replace a pre-existing plan with no provenance", async () => {
    execute("INSERT INTO marketing_plans VALUES (?, 9, 4, 2)", customerId);
    const plans = rows("marketing_plans");
    expect(await confirm()).toMatchObject({ state: "conflict", reason: "plan_already_exists" });
    expect(rows("marketing_plans")).toEqual(plans);
    expect(rows("marketing_story_provenance")).toEqual([]);
  });

  it.each([true, false])("serializes concurrent callers (same retry: %s)", async same => {
    const results = await Promise.all([confirm(), confirm(command({ retryId: same ? "origin-1" : "origin-2" }))]);
    expect(results.map(result => result.state).sort()).toEqual(same ? ["recorded", "replay"] : ["conflict", "recorded"]);
    expect(rows("marketing_story_provenance")).toHaveLength(1);
    expect(rows("marketing_plans")).toHaveLength(1);
  });

  it("recovers a lost response, but a historical receipt is not a current match or a new approval", async () => {
    loseResponse = true;
    expect(await confirm()).toMatchObject({ state: "unavailable" });
    const replay = await confirm();
    expect(replay).toMatchObject({ state: "replay", currentStoryMatch: true });
    expect(await fact()).toBe("accepted");
    expect(await confirm()).toEqual(replay);
    execute("UPDATE business_profiles SET brandscript_json = '{}' WHERE id = ?", profileId);
    expect(await confirm()).toEqual({ ...replay, currentStoryMatch: false });
    expect(await confirm(command({ expectedStoryJson: "{}" }))).toMatchObject({ state: "conflict", reason: "retry_reused" });
    expect(await confirm(command({ siteId: sibling }))).toMatchObject({ state: "conflict", reason: "retry_reused" });
    member.mockResolvedValueOnce(null);
    expect(await confirm()).toMatchObject({ state: "refused" });
    expect(rows("marketing_story_provenance")).toMatchObject([{ story_json: storyJson }]);
  });

  it("uses one atomic batch on local workerd D1, including rollback of a failed provenance insert", async () => {
    const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.url)("miniflare") as typeof import("miniflare");
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: true, script: "export default { fetch: () => new Response('fixture') };",
      compatibilityDate: "2026-09-08", d1Databases: { DB: "marketing-origin-test" }, telemetry: { enabled: false },
    }));
    try {
      const local = await mf.getD1Database("DB") as D1Database;
      const tables = ["customers", "sites", "bindings", "business_profiles", "marketing_owner_designations",
        "marketing_plans", "marketing_facts", "marketing_fact_events", "marketing_story_provenance"];
      for (const table of tables) {
        const ddl = fixture.sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").pluck().get(table) as string;
        await local.prepare(ddl).run();
        for (const row of rows(table) as Record<string, D1Value>[]) {
          const entries = Object.entries(row);
          await local.prepare(`INSERT INTO ${table} (${entries.map(([key]) => key).join(",")})
            VALUES (${entries.map(() => "?").join(",")})`).bind(...entries.map(([, value]) => value)).run();
        }
      }
      db = local;
      for (const { sql } of fixture.sqlite.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'marketing_story_provenance'",
      ).all() as { sql: string }[]) await local.prepare(sql).run();
      expect(await fact()).toBe("accepted");
      const input = command({ contextRevision: 1 });
      await local.prepare(`CREATE TRIGGER fail_origin BEFORE INSERT ON marketing_story_provenance
        BEGIN SELECT RAISE(ABORT, 'forced origin failure'); END`).run();
      expect(await confirm(input)).toMatchObject({ state: "unavailable" });
      expect(await local.prepare("SELECT * FROM marketing_plans").first()).toBeNull();
      expect(await local.prepare("SELECT * FROM marketing_story_provenance").first()).toBeNull();
      await local.prepare("DROP TRIGGER fail_origin").run();
      const attempts = await Promise.all([confirm(input), confirm(input)]);
      expect(attempts.map(result => result.state).sort()).toEqual(["recorded", "replay"]);
      expect(await local.prepare("SELECT COUNT(*) AS n FROM marketing_story_provenance").first()).toEqual({ n: 1 });
      await expect(local.prepare("DELETE FROM marketing_story_provenance").run()).rejects.toThrow("immutable");
      await local.prepare("DELETE FROM marketing_plans").run();
      expect(await local.prepare("SELECT * FROM marketing_story_provenance").first()).toBeNull();
    } finally {
      await mf.dispose();
    }
  }, 30_000);
});
