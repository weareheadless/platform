import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement, D1Value } from "@/lib/d1";
import { recordMarketingPlanDecision, type AcceptMarketingPlanCommand, type MarketingPlanReviewSource } from "@/lib/marketing-plan-decision";
import type { MembershipLookup } from "@/lib/marketing-owner";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import { seedConfirmedStory } from "./fixtures/marketing-story";

const customerId = "fixture-business";
const siteId = "fixture-site";
const sibling = "fixture-sibling";
const foreign = "fixture-other";
const foreignSite = "fixture-other-site";
const owner = { actorId: "user_owner", designationId: "grant-1", organizationId: "org_fixture" };
const identity = { userId: owner.actorId, orgId: owner.organizationId };
const designatedAt = "2025-01-01T00:00:00Z";
const scope = { business: customerId, project: "native-project", site: "native-site-a" };
const revisions = { planRevision: 4, contextRevision: 7, storyRevision: 9, historyVersion: 12 };
const proposal = {
  title: "Make visits easier to book",
  case: "People ask about times",
  change: "Display hours",
  uncertainty: "Hours might not explain the gap",
  measure: "bookings",
  sources: ["crawl:one"],
  observation: "Hours aren't visible",
  ownerRole: "Check the published hours",
};
const recommendation = {
  id: "rec-1", revision: 3, cycle: "review-1", proposalIndex: 0, status: "proposed",
  dependsOn: [], reasoning: "Check whether missing hours matter", cutoff: "2026-12-05T00:00:00Z", contributors: ["search"],
  planRevision: revisions.planRevision, proposal, objective: "More visits", measure: "bookings", unit: "visits",
};
const review = () => ({ scope, owner, ...revisions, status: "reviewed", items: [recommendation] });
const command = (overrides: Partial<AcceptMarketingPlanCommand> = {}): AcceptMarketingPlanCommand => ({
  kind: "accept", customerId, siteId, scope, retryId: "retry-1", designationId: owner.designationId, ...revisions,
  item: {
    id: recommendation.id, revision: recommendation.revision, cycle: recommendation.cycle,
    proposalIndex: recommendation.proposalIndex, expectedContent: proposal,
  },
  expectedObjective: recommendation.objective, measure: recommendation.measure, unit: recommendation.unit,
  reason: "We can commit to keeping hours current.",
  ...overrides,
});

let fixture: ReturnType<typeof testDatabase>;
let db: D1Database;
let reply: unknown;
let beforeBatch: (() => void | Promise<void>) | undefined;
let afterBatch: (() => void) | undefined;
const peer = {
  resolve: vi.fn<MarketingPlanReviewSource["resolve"]>(),
  readOwnerReview: vi.fn<MarketingPlanReviewSource["readOwnerReview"]>(),
};
const viewer = { actorId: owner.actorId, canAccess: vi.fn(), canDecide: vi.fn() };
const member = vi.fn<MembershipLookup["member"]>();
const membership: MembershipLookup = { member, members: async () => [] };
const currentMember = { userId: identity.userId, name: "Fixture Owner", role: "org:member" };
const accept = (input: unknown = command()) => recordMarketingPlanDecision(db, viewer, identity, membership, input, peer);

// The shared fake's batch is sequential, not atomic. Use its real migrated SQLite fixture,
// but execute each batch synchronously in one SQLite transaction, including rollback on error.
function atomicDatabase(): D1Database {
  const statements = new WeakMap<D1PreparedStatement, { sql: string; values: D1Value[] }>();
  const prepare = (sql: string, values: D1Value[] = []): D1PreparedStatement => {
    const base = fixture.database.prepare(sql).bind(...values);
    const prepared: D1PreparedStatement = { bind: (...args) => prepare(sql, args), first: () => base.first(), all: () => base.all(), run: () => base.run() };
    statements.set(prepared, { sql, values });
    return prepared;
  };
  return {
    prepare,
    async batch(batch) {
      await beforeBatch?.();
      const result = fixture.sqlite.transaction(() => batch.map(statement => {
        const { sql, values } = statements.get(statement)!;
        const params = Object.fromEntries(values.map((value, index) => [`p${index + 1}`, value]));
        const info = fixture.sqlite.prepare(sql.replace(/\?(\d+)/g, ":p$1")).run(params);
        return { success: true, meta: { changes: info.changes }, results: [] };
      }))();
      afterBatch?.();
      return result;
    },
  };
}

const decisions = () => fixture.sqlite.prepare("SELECT * FROM marketing_decisions").all();
const plan = (id = customerId) => fixture.sqlite.prepare(
  "SELECT plan_revision, context_revision, story_revision FROM marketing_plans WHERE customer_id = ?",
).get(id);
const unchanged = { plan_revision: 4, context_revision: 7, story_revision: 9 };
const effects = () => Object.fromEntries([
  "marketing_job_intents", "marketing_assignment_links", "marketing_facts", "marketing_fact_events",
  "marketing_observations", "content_jobs", "content_job_runs",
].map(table => [table, fixture.sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get()]));
let baselineEffects: ReturnType<typeof effects>;

function setup(confirmedSite = siteId) {
  vi.resetAllMocks();
  fixture = testDatabase();
  db = atomicDatabase();
  beforeBatch = undefined;
  afterBatch = undefined;
  for (const customer of [customerId, foreign]) {
    seedCustomer(fixture.sqlite, customer);
    fixture.sqlite.prepare("INSERT INTO marketing_plans VALUES (?, 7, 9, 4)").run(customer);
  }
  for (const [customer, site] of [[customerId, siteId], [customerId, sibling], [foreign, foreignSite]]) {
    fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, status, url) VALUES (?, ?, 'ready', ?)").run(site, customer, `https://${site}.invalid`);
  }
  seedCrawlseo(fixture.sqlite, customerId, [siteId, sibling]);
  seedCrawlseo(fixture.sqlite, foreign, [foreignSite]);
  seedBinding(fixture.sqlite, customerId, "clerk_org", owner.organizationId);
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, 'admin', ?)`)
    .run(owner.designationId, customerId, owner.organizationId, owner.actorId, designatedAt);
  seedConfirmedStory(fixture.sqlite, { customerId, siteId, owner, designatedAt, confirmedSite });
  member.mockResolvedValue(currentMember);
  viewer.canAccess.mockResolvedValue(true);
  viewer.canDecide.mockResolvedValue(true);
  reply = review();
  peer.resolve.mockImplementation(async refs => ({
    ...refs, ...scope, site: refs.siteId === sibling ? "native-site-b" : scope.site,
  }));
  peer.readOwnerReview.mockImplementation(async () => reply);
  baselineEffects = effects();
}
beforeEach(() => setup());
afterEach(() => {
  try {
    expect(effects()).toEqual(baselineEffects);
    expect(plan(foreign)).toEqual(unchanged);
  } finally {
    fixture.sqlite.close();
  }
});

describe("explicit owner plan decision", () => {
  it("freezes one unacknowledged decision and advances only the plan", async () => {
    const result = await accept();
    expect(result).toMatchObject({ state: "recorded", receipt: { planRevision: 5 } });
    if (result.state !== "recorded") throw new Error("expected receipt");
    expect(plan()).toEqual({ ...unchanged, plan_revision: 5 });
    expect(decisions()).toEqual([{
      id: result.receipt.id, customer_id: customerId, site_id: siteId, actor_id: owner.actorId,
      retry_id: command().retryId, native_project: scope.project, native_site: scope.site, plan_revision: 5,
      created_at: result.receipt.createdAt, acknowledged_at: null, command_json: expect.any(String),
    }]);
    const row = decisions()[0] as { command_json: string };
    expect(JSON.parse(row.command_json)).toEqual({
      schemaVersion: "marketing-plan-decision/1", command: command(), owner, objective: recommendation.objective, nextPlanRevision: 5,
    });
    expect(peer.resolve).toHaveBeenCalledTimes(2);
    expect(peer.readOwnerReview).toHaveBeenCalledWith(expect.objectContaining({ customerId, siteId }), owner);
    expect(member).toHaveBeenCalledTimes(3);
  });

  it("replays only the exact historical receipt, with current owner access and no peer calls", async () => {
    const first = await accept();
    const saved = decisions();
    fixture.sqlite.exec("UPDATE marketing_plans SET plan_revision = 8, story_revision = 10 WHERE customer_id = 'fixture-business'");
    peer.readOwnerReview.mockRejectedValue(new Error("peer down"));
    peer.resolve.mockClear();
    peer.readOwnerReview.mockClear();
    member.mockClear();
    expect(await recordMarketingPlanDecision(db, viewer, identity, membership, command())).toEqual({ ...first, state: "replay" });
    expect(member).toHaveBeenCalledTimes(1);
    expect(await accept(command({ reason: "Changed reason" }))).toMatchObject({ state: "conflict" });
    expect(await accept(command({ siteId: sibling }))).toMatchObject({ state: "conflict" });
    member.mockResolvedValue(null);
    expect(await accept()).toMatchObject({ state: "refused" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    expect(decisions()).toEqual(saved);
    expect(plan()).toEqual({ ...unchanged, plan_revision: 8, story_revision: 10 });
  });

  it.each([
    ["legacy plan without provenance", "DROP TRIGGER marketing_story_provenance_no_delete; DELETE FROM marketing_story_provenance"],
    ["legacy revision zero", `UPDATE marketing_plans SET story_revision = 0 WHERE customer_id = '${customerId}'`],
    ["wrong immutable grant date", "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET designated_at = '2025-01-02T00:00:00Z'"],
    ["regressed context", "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET context_revision = 8"],
    ["confirmation before grant", "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET confirmed_at = '2024-12-31T23:59:59.999999Z'"],
    ["future confirmation", "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET confirmed_at = '9999-01-01T00:00:00Z'"],
    ["Settings content edited in place", "UPDATE business_profiles SET brandscript_json = json_set(brandscript_json, '$.oneLiner', 'New story')"],
    ["damaged accepted ledger", "UPDATE marketing_fact_events SET payload_json = '{}' WHERE retry_id = 'fact-7'"],
    ["noncanonical story despite identical profile and provenance", `DROP TRIGGER marketing_story_provenance_no_update;
      UPDATE marketing_story_provenance SET story_json = ' ' || story_json;
      UPDATE business_profiles SET brandscript_json = ' ' || brandscript_json`],
    ["ambiguous ready profile", `INSERT INTO business_profiles
      (id, customer_id, site_id, status, name, language, brief, facts_json, revision, created_at, updated_at)
      SELECT 'sibling-profile', customer_id, '${siteId}', status, name, language, brief, facts_json, revision, created_at, updated_at FROM business_profiles`],
  ])("requires trusted provenance before any peer call: %s", async (_name, sql) => {
    fixture.sqlite.exec(sql);
    expect(await accept()).toMatchObject({ state: "unavailable", reason: "current_story_unavailable" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    expect(decisions()).toEqual([]);
  });

  it.each(["membership after mapping", "scope mapping"])("does not disclose a private review when Settings moves in %s", async when => {
    const change = () => fixture.sqlite.exec("UPDATE business_profiles SET revision = revision + 1");
    if (when === "scope mapping") peer.resolve.mockImplementationOnce(async refs => { change(); return { ...refs, ...scope }; });
    else member.mockResolvedValueOnce(currentMember).mockImplementationOnce(async () => { change(); return currentMember; });
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(peer.resolve).toHaveBeenCalledTimes(1);
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    expect(decisions()).toEqual([]);
  });

  it("rejects nonacceptance, extra authority fields, and incomplete commands", async () => {
    const valid = command();
    for (const bad of [
      { ...valid, kind: "hold" }, { ...valid, objective: "Client-supplied" },
      { ...valid, designationId: undefined }, { ...valid, unit: " " }, { ...valid, reason: "" },
      { ...valid, historyVersion: undefined }, { ...valid, historyVersion: 0 }, { ...valid, expectedObjective: "" },
      { ...valid, item: { ...valid.item, revision: 0 } },
      { ...valid, item: { ...valid.item, expectedContent: { ...proposal, ownerRole: undefined } } },
      { ...valid, item: { ...valid.item, expectedContent: { ...proposal, unchecked: true } } },
    ]) expect(await accept(bad)).toMatchObject({ state: "refused", reason: "invalid_command" });
    expect(decisions()).toEqual([]);
    expect(peer.resolve).not.toHaveBeenCalled();
  });

  it("does not accept an assessment, an unavailable peer, or a review with another owner", async () => {
    expect(await recordMarketingPlanDecision(db, viewer, identity, membership, command()))
      .toMatchObject({ state: "unavailable", reason: "owner_review_source_missing" });
    const { owner: assessmentOwner, ...assessment } = review();
    for (const bad of [assessment, { ...review(), owner: { ...assessmentOwner, organizationId: "org_other" } },
      { ...review(), owner: { ...assessmentOwner, designationId: "grant-old" } }, null]) {
      reply = bad;
      expect(await accept()).toMatchObject({ state: expect.stringMatching(/^(unavailable|stale)$/) });
    }
    peer.readOwnerReview.mockRejectedValue(new Error("peer unavailable"));
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(unchanged);
  });

  it("fails closed without injected membership, rather than falling back to Clerk", async () => {
    expect(await recordMarketingPlanDecision(db, viewer, identity, {} as MembershipLookup, command(), peer))
      .toEqual({ state: "unavailable", reason: "membership_source_missing" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(decisions()).toEqual([]);
  });

  it("does not accept failed, refreshing, held, conditional, or ambiguous results", async () => {
    for (const bad of [
      { ...review(), status: "failed" }, { ...review(), status: "pending" },
      { ...review(), refresh: { state: "started" } }, { ...review(), refresh: { state: "failed" } },
      { ...review(), items: [{ ...recommendation, status: "hold" }] },
      { ...review(), items: [{ ...recommendation, status: "conditional" }] },
      { ...review(), items: [recommendation, recommendation] },
      { ...review(), items: [recommendation, { ...recommendation, id: "rec-2" }] },
      { ...review(), items: [] },
    ]) {
      reply = bad;
      expect(await accept()).toMatchObject({ state: "stale" });
    }
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(unchanged);
  });

  it("requires exact plan/context/story revisions, item identity and content, measure and unit", async () => {
    const valid = command();
    for (const change of [
      { planRevision: 3 }, { contextRevision: 6 }, { storyRevision: 8 },
      { historyVersion: 11 }, { expectedObjective: "Another objective" },
      { item: { ...valid.item, id: "missing" } }, { item: { ...valid.item, revision: 2 } },
      { item: { ...valid.item, cycle: "review-0" } }, { item: { ...valid.item, proposalIndex: 1 } },
      { item: { ...valid.item, expectedContent: { ...proposal, change: "Display different hours" } } },
      { measure: "views" }, { unit: "percent" },
    ]) expect(await accept(command(change))).toMatchObject({ state: "stale" });
    reply = { ...review(), items: [{ ...recommendation, planRevision: 3 }] };
    expect(await accept()).toMatchObject({ state: "stale" });
    reply = { ...review(), items: [{ ...recommendation, measure: "views" }] };
    expect(await accept(command({ measure: "views" }))).toMatchObject({ state: "stale" });
    expect(decisions()).toEqual([]);
  });

  it("does not replay an inconsistent native scope or objective", async () => {
    expect(await accept()).toMatchObject({ state: "recorded" });
    fixture.sqlite.exec("UPDATE marketing_decisions SET native_site = 'different'");
    expect(await accept()).toMatchObject({ state: "unavailable" });
    fixture.sqlite.prepare("UPDATE marketing_decisions SET native_site = ?, command_json = json_set(command_json, '$.objective', 'changed')").run(scope.site);
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(decisions()).toHaveLength(1);
  });

  it("refuses foreign and sibling scope and a native mapping that changes during the read", async () => {
    expect(await accept(command({ siteId: foreignSite }))).toMatchObject({ state: "unavailable" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(await accept(command({ scope: { ...scope, business: foreign } }))).toMatchObject({ state: "refused" });
    expect(await accept(command({ siteId: sibling }))).toMatchObject({ state: "unavailable" });
    expect(await accept(command({ scope: { ...scope, site: "native-site-b" } }))).toMatchObject({ state: "refused" });
    peer.resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope }))
      .mockImplementationOnce(async refs => ({ ...refs, ...scope, project: "moved-project" }));
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(decisions()).toEqual([]);
  });

  it("allows a sibling only when provenance confirms that exact site and the review matches it", async () => {
    fixture.sqlite.close();
    setup(sibling);
    const siblingScope = { ...scope, site: "native-site-b" };
    reply = { ...review(), scope: siblingScope };
    expect(await accept(command({ siteId: sibling, scope: siblingScope }))).toMatchObject({ state: "recorded" });
    reply = review();
    expect(await accept(command({ retryId: "retry-other-site" }))).toMatchObject({ state: "unavailable" });
    expect(decisions()).toEqual([expect.objectContaining({ site_id: sibling, native_site: siblingScope.site })]);
    expect(plan()).toEqual({ ...unchanged, plan_revision: 5 });
  });

  it("does not bootstrap a business plan, even for an exact review", async () => {
    fixture.sqlite.prepare("DELETE FROM marketing_plans WHERE customer_id = ?").run(customerId);
    expect(await accept()).toMatchObject({ state: "unavailable", reason: "current_story_unavailable" });
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    expect(plan()).toBeUndefined();
    expect(decisions()).toEqual([]);
  });

  it("requires business access, decision permission, current grant and live membership", async () => {
    viewer.canAccess.mockResolvedValueOnce(false);
    expect(await accept()).toMatchObject({ state: "refused" });
    viewer.canDecide.mockResolvedValueOnce(false);
    expect(await accept()).toMatchObject({ state: "refused" });
    expect(await accept(command({ designationId: "grant-old" }))).toMatchObject({ state: "refused" });
    expect(await recordMarketingPlanDecision(db, viewer, { ...identity, userId: "user_different" }, membership, command(), peer))
      .toMatchObject({ state: "refused", reason: "scope_or_actor_mismatch" });
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    member.mockResolvedValueOnce(currentMember).mockResolvedValueOnce(currentMember).mockResolvedValueOnce(null);
    expect(await accept()).toMatchObject({ state: "refused", reason: "owner_required" });
    expect(peer.readOwnerReview).toHaveBeenCalledTimes(1);
    fixture.sqlite.exec("DELETE FROM marketing_owner_designations");
    expect(await accept()).toMatchObject({ state: "refused" });
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(unchanged);
  });

  it.each(["designated_at = 'bad'", "designated_at = '9999-01-01T00:00:00Z'", "replaced_by = 'new'"])(
    "withholds new records and historical receipts for %s", async change => {
      expect(await accept()).toMatchObject({ state: "recorded" });
      fixture.sqlite.exec(`UPDATE marketing_owner_designations SET ${change}`);
      expect(await accept()).toMatchObject({ state: "refused" });
      expect(await accept(command({ retryId: "new" }))).toMatchObject({ state: "refused" });
      expect(peer.readOwnerReview).toHaveBeenCalledTimes(1);
    });

  it("withholds a receipt predating the grant by a microsecond", async () => {
    expect(await accept()).toMatchObject({ state: "recorded" });
    fixture.sqlite.exec("UPDATE marketing_decisions SET created_at = '2024-12-31T23:59:59.999999Z'");
    expect(await accept()).toMatchObject({ state: "unavailable" });
  });

  it.each(["membership", "mapping"])("withholds the owner review if the grant changes during %s", async during => {
    const move = () => fixture.sqlite.exec("UPDATE marketing_owner_designations SET designated_at = '2025-02-01T00:00:00Z'");
    if (during === "membership") member.mockImplementationOnce(async () => { move(); return currentMember; });
    else peer.resolve.mockImplementationOnce(async refs => { move(); return { ...refs, ...scope }; });
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(peer.readOwnerReview).not.toHaveBeenCalled();
    expect(decisions()).toEqual([]);
  });

  it("rechecks permission after the peer read", async () => {
    peer.readOwnerReview.mockImplementation(async () => {
      viewer.canDecide.mockResolvedValue(false);
      return reply;
    });
    expect(await accept()).toMatchObject({ state: "refused" });
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(unchanged);
  });

  it.each([
    ["revoked grant", "UPDATE marketing_owner_designations SET revoked_at = 'now', revoked_by = 'admin'"],
    ["replaced grant", "UPDATE marketing_owner_designations SET replaced_by = 'new'"],
    ["grant date", "UPDATE marketing_owner_designations SET designated_at = '2025-02-01T00:00:00Z'"],
    ["changed actor", "UPDATE marketing_owner_designations SET user_id = 'user_different'"],
    ["changed org", "UPDATE bindings SET value = 'org_different' WHERE system = 'clerk_org'"],
    ["ambiguous org", "INSERT INTO bindings (customer_id, system, value) VALUES ('fixture-business', 'clerk_org', 'org_extra')"],
    ["retired site", "UPDATE sites SET status = 'failed' WHERE id = 'fixture-site'"],
    ["unregistered site", "DELETE FROM tenant_provisioning WHERE step = 'crawlseo_site:fixture-site'"],
    ["plan revision", "UPDATE marketing_plans SET plan_revision = 10 WHERE customer_id = 'fixture-business'"],
    ["context revision", "UPDATE marketing_plans SET context_revision = 10 WHERE customer_id = 'fixture-business'"],
    ["story revision", "UPDATE marketing_plans SET story_revision = 10 WHERE customer_id = 'fixture-business'"],
    ["Settings story", "UPDATE business_profiles SET brandscript_json = json_set(brandscript_json, '$.oneLiner', 'New story')"],
    ["provenance", "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET retry_id = 'another'"],
  ])("writes nothing when the %s moves after live membership was checked", async (_name, sql) => {
    let movedPlan: unknown;
    beforeBatch = () => {
      expect(member).toHaveBeenCalledTimes(3);
      fixture.sqlite.exec(sql);
      movedPlan = plan();
    };
    expect(await accept()).toMatchObject({ state: expect.stringMatching(/^(refused|stale)$/) });
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(movedPlan);
  });

  it.each([
    ["same retry and command", {}, "replay"],
    ["same retry and changed command", { reason: "A different reason" }, "conflict"],
    ["different retry for the same revision", { retryId: "retry-2" }, "stale"],
  ])("races the final write: %s", async (_name, change, loser) => {
    // Both requests clear all checks against revision 4 before either batch starts.
    let checked = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    beforeBatch = async () => {
      if (++checked === 2) release();
      await barrier;
    };
    const results = await Promise.all([accept(), accept(command(change))]);
    expect(results.map(result => result.state).sort()).toEqual(["recorded", loser].sort());
    if (loser === "replay") expect(results[0]).toEqual({ ...results[1], state: results[0].state });
    expect(decisions()).toHaveLength(1);
    expect(plan()).toEqual({ ...unchanged, plan_revision: 5 });
  });

  it("cannot advance a plan from a pre-existing decision, even on a generated id collision", async () => {
    const id = "existing-id";
    fixture.sqlite.prepare(`INSERT INTO marketing_decisions
      (id, customer_id, site_id, retry_id, actor_id, command_json, native_project, native_site, plan_revision, created_at)
      VALUES (?, ?, ?, 'other-retry', ?, '{}', ?, ?, 5, 'now')`).run(id, customerId, siteId, owner.actorId, scope.project, scope.site);
    const existing = decisions();
    const uuid = vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(id as ReturnType<Crypto["randomUUID"]>);
    try {
      expect(await accept()).toMatchObject({ state: "stale" });
    } finally {
      uuid.mockRestore();
    }
    expect(plan()).toEqual(unchanged);
    expect(decisions()).toEqual(existing);
  });

  it("rolls the decision back if updating the plan fails, and can then retry", async () => {
    fixture.sqlite.exec(`CREATE TEMP TRIGGER fail_plan BEFORE UPDATE ON marketing_plans
      BEGIN SELECT RAISE(ABORT, 'simulated second statement failure'); END`);
    expect(await accept()).toMatchObject({ state: "unavailable" });
    expect(decisions()).toEqual([]);
    expect(plan()).toEqual(unchanged);
    fixture.sqlite.exec("DROP TRIGGER fail_plan");
    expect(await accept()).toMatchObject({ state: "recorded" });
  });

  it("recovers a lost batch response as a replay without a second write", async () => {
    afterBatch = () => { throw new Error("response lost after commit"); };
    expect(await accept()).toMatchObject({ state: "unavailable" });
    const saved = decisions();
    expect(saved).toHaveLength(1);
    expect(await accept()).toMatchObject({ state: "replay" });
    expect(decisions()).toEqual(saved);
    expect(plan()).toEqual({ ...unchanged, plan_revision: 5 });
  });
});
