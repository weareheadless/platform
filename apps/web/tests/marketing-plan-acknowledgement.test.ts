import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import { acknowledgeMarketingPlanDecision, type MarketingPlanAcknowledgementPeer } from "@/lib/marketing-plan-acknowledgement";
import { recordMarketingPlanDecision, type AcceptMarketingPlanCommand } from "@/lib/marketing-plan-decision";
import type { MembershipLookup } from "@/lib/marketing-owner";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import { seedConfirmedStory } from "./fixtures/marketing-story";

const customerId = "fixture-business";
const siteId = "fixture-site";
const sibling = "fixture-sibling";
const foreign = "fixture-other";
const owner = { actorId: "user_owner", organizationId: "org_fixture", designationId: "grant-1" };
const identity = { userId: owner.actorId, orgId: owner.organizationId };
const scope = { business: customerId, project: "native-project", site: "native-site" };
const proposal = {
  title: "Show visit times", case: "People ask about times", change: "Display hours",
  uncertainty: "Hours might not explain the gap", measure: "bookings", sources: ["crawl:one"],
  observation: "Hours aren't visible", ownerRole: "Check the hours",
};
const revisions = { planRevision: 4, contextRevision: 7, storyRevision: 9, historyVersion: 12 };
const item = { id: "rec-1", revision: 3, cycle: "review-1", proposalIndex: 0 };
const command: AcceptMarketingPlanCommand = {
  kind: "accept", customerId, siteId, scope, retryId: "retry-1", designationId: owner.designationId, ...revisions,
  item: { ...item, expectedContent: proposal }, expectedObjective: "More visits", measure: "bookings",
  unit: "visits", reason: "We can keep hours current.",
};
const review = {
  scope, owner, ...revisions, status: "reviewed",
  items: [{ ...item, status: "proposed", planRevision: 4, objective: "More visits", proposal, measure: "bookings", unit: "visits" }],
};
const viewer = { actorId: owner.actorId, canAccess: vi.fn(), canDecide: vi.fn() };
const member = vi.fn<MembershipLookup["member"]>();
const membership = { member, members: async () => [] };
const currentMember = { userId: owner.actorId, role: "org:member", name: "Fixture Owner" };
const peer = {
  resolve: vi.fn<MarketingPlanAcknowledgementPeer["resolve"]>(),
  confirm: vi.fn<MarketingPlanAcknowledgementPeer["confirm"]>(),
};
const resolve = async (refs: Parameters<typeof peer.resolve>[0]) => ({ ...refs, ...scope });
let fixture: ReturnType<typeof testDatabase>;
let decisionId: string;
let db: D1Database;

const target = () => ({ customerId, siteId, decisionId });
const receipt = () => ({ decisionId, planRevision: 5, historyVersion: 13 });
const ack = (input: unknown = target(), auth = identity, who = viewer) =>
  acknowledgeMarketingPlanDecision(db, who, auth, membership, input, peer);
const row = () => fixture.sqlite.prepare("SELECT * FROM marketing_decisions WHERE id = ?").get(decisionId) as
  { acknowledged_at: string | null; command_json: string };
const otherRows = () => fixture.sqlite.prepare("SELECT * FROM marketing_decisions WHERE id <> ? ORDER BY id").all(decisionId);
const plans = () => fixture.sqlite.prepare("SELECT * FROM marketing_plans ORDER BY customer_id").all();

beforeEach(async () => {
  vi.resetAllMocks();
  fixture = testDatabase();
  db = fixture.database;
  for (const customer of [customerId, foreign]) {
    seedCustomer(fixture.sqlite, customer);
    fixture.sqlite.prepare("INSERT INTO marketing_plans VALUES (?, 7, 9, 4)").run(customer);
  }
  for (const [customer, site] of [[customerId, siteId], [customerId, sibling], [foreign, "other-site"]] as const) {
    fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, status, url) VALUES (?, ?, 'ready', ?)").run(site, customer, `https://${site}.invalid`);
    seedCrawlseo(fixture.sqlite, customer, [site]);
  }
  seedBinding(fixture.sqlite, customerId, "clerk_org", owner.organizationId);
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, 'admin', '2001-01-01T00:00:00Z')`)
    .run(owner.designationId, customerId, owner.organizationId, owner.actorId);
  seedConfirmedStory(fixture.sqlite, { customerId, siteId, owner, designatedAt: "2001-01-01T00:00:00Z" });
  member.mockResolvedValue(currentMember);
  viewer.canAccess.mockResolvedValue(true);
  viewer.canDecide.mockResolvedValue(true);
  peer.resolve.mockImplementation(resolve);
  const result = await recordMarketingPlanDecision(db, viewer, identity, membership, command, {
    resolve, readOwnerReview: async () => review,
  });
  if (result.state !== "recorded") throw new Error(`Fixture decision not recorded: ${result.state}`);
  decisionId = result.receipt.id;
  const insert = fixture.sqlite.prepare(`INSERT INTO marketing_decisions
    (id, customer_id, site_id, retry_id, actor_id, command_json, native_project, native_site, plan_revision, created_at)
    VALUES (?, ?, ?, 'other-retry', 'user_other', '{}', 'other-project', 'other-native-site', 4, ?)`);
  insert.run("sibling-decision", customerId, sibling, result.receipt.createdAt);
  insert.run("foreign-decision", foreign, "other-site", result.receipt.createdAt);
  member.mockClear();
  peer.confirm.mockImplementation(async () => ({ state: "recorded", receipt: receipt() }));
});
afterEach(() => {
  try {
    expect(otherRows()).toHaveLength(2);
    expect(otherRows()).toEqual([expect.objectContaining({ acknowledged_at: null }), expect.objectContaining({ acknowledged_at: null })]);
    for (const table of ["marketing_job_intents", "marketing_observations", "content_jobs", "content_job_runs"]) {
      expect(fixture.sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
    }
  } finally {
    fixture.sqlite.close();
  }
});

// Interpose immediately around the one acknowledgement write, keeping actual SQLite CAS semantics.
function wrapWrite(wrap: (run: D1PreparedStatement["run"]) => D1PreparedStatement["run"]) {
  const original = fixture.database;
  db = {
    batch: statements => original.batch(statements),
    prepare(sql) {
      const statement = original.prepare(sql);
      if (!sql.startsWith("UPDATE marketing_decisions")) return statement;
      return {
        ...statement,
        bind(...values) {
          const bound = statement.bind(...values);
          return { bind: bound.bind.bind(bound), first: bound.first.bind(bound), all: bound.all.bind(bound), run: wrap(() => bound.run()) };
        },
        first: statement.first.bind(statement), all: statement.all.bind(statement), run: statement.run.bind(statement),
      };
    },
  };
}

describe("Marketing plan acknowledgement", () => {
  it("sends only exact frozen command fields with independent authority, then records history once", async () => {
    const before = row();
    const other = otherRows();
    const plan = plans();
    const first = await ack();
    expect(first).toEqual({ state: "acknowledged", receipt: { ...receipt(), acknowledgedAt: row().acknowledged_at } });
    expect(row()).toEqual({ ...before, acknowledged_at: expect.any(String) });
    expect(peer.confirm).toHaveBeenCalledExactlyOnceWith({
      scope: { ...scope, owner: owner.actorId }, decisionId, designationId: owner.designationId, organizationId: owner.organizationId,
      planRevision: 5, contextRevision: 7, storyRevision: 9,
    }, {
      decisionId, actorId: owner.actorId, designationId: owner.designationId, scope, revision: 5, previousRevision: 4,
      contextRevision: 7, storyRevision: 9, historyVersion: 12, opportunity: item.id, recommendationRevision: item.revision,
      cycle: item.cycle, proposalIndex: item.proposalIndex, objective: command.expectedObjective, proposal,
      metric: command.measure, unit: command.unit, reason: command.reason,
    });
    expect(peer.resolve).toHaveBeenCalledTimes(2);
    expect(member).toHaveBeenCalledTimes(3);
    expect(await ack()).toEqual({ ...first, state: "replay" });
    expect(peer.confirm).toHaveBeenCalledTimes(1);
    expect(otherRows()).toEqual(other);
    expect(plans()).toEqual(plan);
  });

  it("refuses changed identities, unscoped or sibling targets, and client authority", async () => {
    for (const bad of [
      { ...target(), siteId: sibling }, { ...target(), customerId: foreign }, { ...target(), decisionId: "missing" },
      { ...target(), decisionId: "sibling-decision" }, { ...target(), authority: owner },
    ]) expect(await ack(bad)).toMatchObject({ state: "refused" });
    expect(await ack(target(), { ...identity, orgId: "another-org" })).toMatchObject({ state: "refused" });
    expect(await ack(target(), { ...identity, userId: "another-actor" })).toMatchObject({ state: "refused" });
    expect(await ack(target(), { ...identity, userId: "another-actor" }, { ...viewer, actorId: "another-actor" }))
      .toMatchObject({ state: "refused" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(peer.confirm).not.toHaveBeenCalled();
    expect(row().acknowledged_at).toBeNull();
  });

  it.each([
    "command_json = '{'",
    "command_json = json_set(command_json, '$.command.customerId', 'wrong')",
    "command_json = json_set(command_json, '$.command.siteId', 'wrong')",
    "command_json = json_set(command_json, '$.command.scope.business', 'wrong')",
    "command_json = json_set(command_json, '$.command.retryId', 'wrong')",
    "command_json = json_set(command_json, '$.command.designationId', 'wrong')",
    "command_json = json_set(command_json, '$.owner.actorId', 'wrong')",
    "command_json = json_set(command_json, '$.objective', 'wrong')",
    "command_json = json_set(command_json, '$.command.measure', 'wrong')",
    "command_json = json_set(command_json, '$.command.historyVersion', 0)",
    "command_json = json_set(command_json, '$.nextPlanRevision', 8)",
    "native_project = 'wrong'", "native_site = 'wrong'", "plan_revision = 8", "created_at = 'wrong'",
    "created_at = '9999-12-31T23:59:59Z'",
  ])("does not send damaged stored data (%s)", async mutation => {
    fixture.sqlite.prepare(`UPDATE marketing_decisions SET ${mutation} WHERE id = ?`).run(decisionId);
    expect(await ack()).toEqual({ state: "unavailable", reason: "invalid_stored_decision" });
    expect(peer.confirm).not.toHaveBeenCalled();
    expect(row().acknowledged_at).toBeNull();
  });

  it.each(["designated_at = 'invalid'", "designated_at = '2001-01-01T00:00:00.0001Z'", "replaced_by = 'replacement'"])(
    "refuses a decision without a valid grant at the time of acceptance (%s)", async mutation => {
      fixture.sqlite.exec("UPDATE marketing_decisions SET created_at = '2001-01-01T00:00:00Z'");
      fixture.sqlite.exec(`UPDATE marketing_owner_designations SET ${mutation}`);
      expect(await ack()).toEqual({ state: "unavailable", reason: "invalid_decision_grant" });
      expect(peer.confirm).not.toHaveBeenCalled();
      expect(row().acknowledged_at).toBeNull();
    });

  it.each(["2025-12-01T12:00:00.000001Z", "9999-12-31T23:59:59Z", "invalid"])("rejects impossible receipt time %s", async at => {
    fixture.sqlite.prepare(`UPDATE marketing_decisions SET created_at = '2025-12-01T12:00:00.000002Z',
      acknowledged_at = ? WHERE id = ?`).run(at, decisionId);
    expect(await ack()).toEqual({ state: "uncertain", reason: "invalid_acknowledgement" });
    expect(peer.confirm).not.toHaveBeenCalled();
    expect(row().acknowledged_at).toBe(at);
  });

  it("does not contact the peer when the confirmation postdates the decision by one microsecond", async () => {
    fixture.sqlite.exec("DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET confirmed_at = '2025-12-01T12:00:00.000001Z'");
    fixture.sqlite.prepare("UPDATE marketing_decisions SET created_at = '2025-12-01T12:00:00.000000Z' WHERE id = ?").run(decisionId);
    expect(await ack()).toEqual({ state: "uncertain", reason: "local_fence_moved" });
    expect(peer.resolve).not.toHaveBeenCalled();
    expect(peer.confirm).not.toHaveBeenCalled();
    expect(row().acknowledged_at).toBeNull();
  });

  it.each(["mapping", "membership after mapping", "confirmation response"])("keeps the decision pending when Settings moves during %s", async when => {
    const change = () => fixture.sqlite.exec("UPDATE business_profiles SET revision = revision + 1");
    if (when === "mapping") peer.resolve.mockImplementationOnce(async refs => { change(); return resolve(refs); });
    else if (when === "membership after mapping")
      member.mockResolvedValueOnce(currentMember).mockImplementationOnce(async () => { change(); return currentMember; });
    else peer.confirm.mockImplementationOnce(async () => { change(); return { state: "recorded", receipt: receipt() }; });
    expect(await ack()).toEqual({ state: "uncertain", reason: "local_fence_moved" });
    expect(peer.resolve).toHaveBeenCalledTimes(when === "confirmation response" ? 2 : 1);
    expect(peer.confirm).toHaveBeenCalledTimes(when === "confirmation response" ? 1 : 0);
    expect(row().acknowledged_at).toBeNull();
  });

  it("requires injected sources, live permissions and the original designation before sending", async () => {
    expect(await acknowledgeMarketingPlanDecision(db, viewer, identity, {} as MembershipLookup, target(), peer))
      .toEqual({ state: "unavailable", reason: "trusted_source_missing" });
    viewer.canAccess.mockResolvedValueOnce(false);
    expect(await ack()).toMatchObject({ state: "refused" });
    viewer.canDecide.mockResolvedValueOnce(false);
    expect(await ack()).toMatchObject({ state: "refused" });
    member.mockResolvedValueOnce(null);
    expect(await ack()).toMatchObject({ state: "refused" });
    fixture.sqlite.exec("UPDATE marketing_owner_designations SET id = 'grant-replacement'");
    expect(await ack()).toEqual({ state: "refused", reason: "original_owner_required" });
    expect(peer.confirm).not.toHaveBeenCalled();
  });

  it("rejects complete-looking receipts that disagree and replies with extra or missing fields", async () => {
    for (const response of [
      null, { state: "accepted", receipt: receipt() }, { state: "replay", receipt: { ...receipt(), extra: true } },
      { state: "recorded", receipt: receipt(), extra: true }, { state: "recorded" },
      ...[{ decisionId: "sibling-decision" }, { planRevision: 4 }, { historyVersion: 12 },
        { historyVersion: 14 }, { historyVersion: "13" }].map(change => ({ state: "replay", receipt: { ...receipt(), ...change } })),
    ]) {
      peer.confirm.mockResolvedValueOnce(response);
      expect(await ack()).toEqual({ state: "uncertain", reason: "peer_receipt_mismatch" });
    }
    expect(row().acknowledged_at).toBeNull();
  });

  it("matches native scope rather than taking it from the row or the reply", async () => {
    for (const change of [{ customerId: foreign }, { siteId: sibling }, { business: foreign }, { projectRef: "other-ref" },
      { siteRef: "other-site-ref" }, { project: "other-project" }, { site: "sibling-native-site" }]) {
      peer.resolve.mockImplementationOnce(async refs => ({ ...await resolve(refs), ...change }));
      expect(await ack()).toMatchObject({ state: "uncertain" });
    }
    expect(peer.confirm).not.toHaveBeenCalled();
    peer.resolve.mockImplementationOnce(resolve)
      .mockImplementationOnce(async refs => ({ ...await resolve(refs), site: "moved-while-waiting" }));
    expect(await ack()).toMatchObject({ state: "uncertain" });
    expect(peer.confirm).toHaveBeenCalledTimes(1);
    expect(row().acknowledged_at).toBeNull();
  });

  it("rechecks live membership, access and designation after confirmation", async () => {
    peer.confirm.mockImplementationOnce(async () => {
      member.mockResolvedValueOnce(null);
      return { state: "recorded", receipt: receipt() };
    }).mockImplementationOnce(async () => {
      viewer.canDecide.mockResolvedValueOnce(false);
      return { state: "replay", receipt: receipt() };
    }).mockImplementationOnce(async () => {
      fixture.sqlite.exec("UPDATE marketing_owner_designations SET id = 'new-owner-grant'");
      return { state: "replay", receipt: receipt() };
    });
    for (let i = 0; i < 3; i++) {
      expect(await ack()).toEqual({ state: "uncertain", reason: "scope_or_authority_moved" });
      expect(row().acknowledged_at).toBeNull();
    }
  });

  it.each([
    "UPDATE marketing_plans SET plan_revision = 8 WHERE customer_id = 'fixture-business'",
    "UPDATE marketing_plans SET context_revision = 8 WHERE customer_id = 'fixture-business'",
    "UPDATE marketing_plans SET story_revision = 10 WHERE customer_id = 'fixture-business'",
    "UPDATE sites SET status = 'failed' WHERE id = 'fixture-site'",
    "DELETE FROM tenant_provisioning WHERE customer_id = 'fixture-business' AND step = 'crawlseo_site:fixture-site'",
  ])("does not contact confirmation with stale local state (%s)", async mutation => {
    fixture.sqlite.exec(mutation);
    expect(await ack()).toMatchObject({ state: "uncertain" });
    expect(peer.confirm).not.toHaveBeenCalled();
    expect(row().acknowledged_at).toBeNull();
  });

  it.each([
    "UPDATE marketing_owner_designations SET revoked_at = 'now', revoked_by = 'admin'",
    "UPDATE marketing_owner_designations SET id = 'different'",
    "UPDATE marketing_owner_designations SET designated_at = '2002-01-01T00:00:00Z'",
    "UPDATE marketing_owner_designations SET replaced_by = 'replacement'",
    "INSERT INTO bindings (customer_id, system, value) VALUES ('fixture-business', 'clerk_org', 'org_extra')",
    "UPDATE sites SET status = 'failed' WHERE id = 'fixture-site'",
    "DELETE FROM tenant_provisioning WHERE customer_id = 'fixture-business' AND step = 'crawlseo_project'",
    "DELETE FROM tenant_provisioning WHERE customer_id = 'fixture-business' AND step = 'crawlseo_site:fixture-site'",
    "UPDATE marketing_plans SET plan_revision = 8 WHERE customer_id = 'fixture-business'",
    "UPDATE marketing_plans SET context_revision = 8 WHERE customer_id = 'fixture-business'",
    "UPDATE marketing_plans SET story_revision = 10 WHERE customer_id = 'fixture-business'",
    "UPDATE business_profiles SET revision = revision + 1",
    "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET retry_id = 'different'",
    "UPDATE marketing_decisions SET command_json = json_set(command_json, '$.command.reason', 'changed') WHERE retry_id = 'retry-1'",
    "UPDATE marketing_decisions SET native_site = 'moved' WHERE retry_id = 'retry-1'",
    "UPDATE marketing_decisions SET site_id = 'fixture-sibling' WHERE retry_id = 'retry-1'",
  ])("catches a change at the CAS, after all external checks (%s)", async mutation => {
    wrapWrite(run => async () => { fixture.sqlite.exec(mutation); return run(); });
    expect(await ack()).toEqual({ state: "uncertain", reason: "local_fence_moved" });
    expect(row().acknowledged_at).toBeNull();
    expect(peer.confirm).toHaveBeenCalledTimes(1);
  });

  it("reconciles a lost peer reply without a second peer advancement, then a lost local response without a second write", async () => {
    let peerAdvances = 0;
    peer.confirm.mockImplementationOnce(async () => { peerAdvances++; throw new Error("timeout after peer commit"); })
      .mockResolvedValueOnce({ state: "replay", receipt: receipt() });
    const plan = plans();
    expect(await ack()).toEqual({ state: "uncertain", reason: "peer_outcome_unknown" });
    expect(row().acknowledged_at).toBeNull();
    let writes = 0;
    wrapWrite(run => async () => { await run(); writes++; throw new Error("response lost after local commit"); });
    expect(await ack()).toMatchObject({ state: "uncertain" });
    const saved = row();
    expect(saved.acknowledged_at).not.toBeNull();
    expect(await ack()).toEqual({ state: "replay", receipt: { ...receipt(), acknowledgedAt: saved.acknowledged_at } });
    expect(peer.confirm).toHaveBeenCalledTimes(2);
    expect(peer.confirm.mock.calls[0]).toEqual(peer.confirm.mock.calls[1]);
    expect(peerAdvances).toBe(1);
    expect(writes).toBe(1);
    expect(row()).toEqual(saved);
    expect(plans()).toEqual(plan);
  });

  it("reports a peer outage and a failed write without manufacturing a receipt", async () => {
    peer.confirm.mockRejectedValueOnce(new Error("peer offline"));
    expect(await ack()).toEqual({ state: "uncertain", reason: "peer_outcome_unknown" });
    fixture.sqlite.exec(`CREATE TEMP TRIGGER fail_ack BEFORE UPDATE OF acknowledged_at ON marketing_decisions
      BEGIN SELECT RAISE(ABORT, 'test only'); END`);
    expect(await ack()).toMatchObject({ state: "uncertain" });
    expect(row().acknowledged_at).toBeNull();
    fixture.sqlite.exec("DROP TRIGGER fail_ack");
    peer.confirm.mockResolvedValueOnce({ state: "replay", receipt: receipt() });
    expect(await ack()).toMatchObject({ state: "acknowledged" });
  });

  it("races two exact confirmations and stores one timestamp", async () => {
    let arrivals = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    peer.confirm.mockImplementation(async () => {
      const state = ++arrivals === 1 ? "recorded" : "replay";
      if (arrivals === 2) release();
      await barrier;
      return { state, receipt: receipt() };
    });
    const plan = plans();
    const results = await Promise.all([ack(), ack()]);
    expect(results.map(result => result.state).sort()).toEqual(["acknowledged", "replay"]);
    expect(results[0]).toEqual({ ...results[1], state: results[0].state });
    expect(row().acknowledged_at).toEqual(expect.any(String));
    expect(plans()).toEqual(plan);
  });

  it("keeps an existing acknowledgement historical when authority or revisions move", async () => {
    expect(await ack()).toMatchObject({ state: "acknowledged" });
    const saved = row();
    member.mockResolvedValueOnce(null);
    expect(await ack()).toMatchObject({ state: "refused" });
    fixture.sqlite.exec("UPDATE marketing_plans SET story_revision = 10 WHERE customer_id = 'fixture-business'");
    expect(await ack()).toEqual({ state: "replay", receipt: { ...receipt(), acknowledgedAt: saved.acknowledged_at } });
    expect(row()).toEqual(saved);
    expect(peer.confirm).toHaveBeenCalledTimes(1);
  });
});
