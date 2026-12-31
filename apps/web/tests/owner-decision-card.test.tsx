import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerDecisionCard } from "@/components/owner-decision-card";
import type { MembershipLookup } from "@/lib/marketing-owner";
import { recordMarketingPlanDecision, type AcceptMarketingPlanCommand } from "@/lib/marketing-plan-decision";
import { readOwnerDecision, type OwnerDecisionMapping, type OwnerDecisionTarget } from "@/lib/owner-decision-read";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";
import { seedConfirmedStory } from "./fixtures/marketing-story";

vi.mock("server-only", () => ({}));

const customerId = "owner-card-business";
const siteId = "owner-card-site";
const sibling = "owner-card-sibling";
const otherBusiness = "owner-card-foreign";
const otherSite = "owner-card-foreign-site";
const decisionId = "decision-secret";
const owner = { actorId: "actor-secret", organizationId: "organization-secret", designationId: "grant-secret" };
const identity = { userId: owner.actorId, orgId: owner.organizationId };
const scope = { business: customerId, project: "project-secret", site: "site-secret" };
const target = { customerId, siteId, decisionId };
const designatedAt = "2025-12-01T00:00:00.000001Z";
const createdAt = "2025-12-02T00:00:00.000002Z";
const acknowledgedAt = "2025-12-02T00:00:00.000003Z";
const longText = "السَّلام عليكم\n日本語の提案：地域のお客様向け\n" + "é".repeat(700);
const command: AcceptMarketingPlanCommand = {
  kind: "accept", retryId: "retry-secret", designationId: owner.designationId, customerId, siteId, scope,
  planRevision: 4, contextRevision: 7, storyRevision: 9, historyVersion: 12,
  item: {
    id: "proposal-secret", revision: 2, cycle: "cycle-secret", proposalIndex: 0,
    expectedContent: {
      title: "Faciliter les réservations <script>test</script>", change: longText, case: "Visitors ask about hours",
      observation: "Hours aren't visible", uncertainty: "Hours may not explain bookings", measure: "Completed bookings",
      sources: ["source-secret"], ownerRole: "role-secret",
    },
  },
  expectedObjective: "More visits", reason: "L’équipe peut tenir les horaires à jour.", measure: "Completed bookings", unit: "visits",
};
const frozen = { schemaVersion: "marketing-plan-decision/1", command, owner, objective: command.expectedObjective, nextPlanRevision: 5 };
const memberData = { userId: owner.actorId, role: "org:member", name: "peer-person-secret" };
const unavailable = { state: "unavailable" };
const absent = { state: "absent" } as const;

let fixture: ReturnType<typeof testDatabase>;
const viewer = { actorId: owner.actorId, canAccess: vi.fn(), canDecide: vi.fn() };
const member = vi.fn<MembershipLookup["member"]>();
const resolve = vi.fn<OwnerDecisionMapping["resolve"]>();
const membership = { member };
const mapping = { resolve };
const read = (selection: OwnerDecisionTarget = target) =>
  readOwnerDecision(fixture.database, viewer, identity, selection, membership, mapping);
const rendered = async () => renderToStaticMarkup(<OwnerDecisionCard decision={await read()} />);
const rows = () => fixture.sqlite.prepare("SELECT * FROM marketing_decisions").all();
const ack = (value: unknown = acknowledgedAt) => fixture.sqlite.prepare("UPDATE marketing_decisions SET acknowledged_at = ?").run(value);

beforeEach(() => {
  vi.resetAllMocks();
  fixture = testDatabase();
  const { sqlite } = fixture;
  for (const id of [customerId, otherBusiness]) seedCustomer(sqlite, id);
  for (const [id, site] of [[customerId, siteId], [customerId, sibling], [otherBusiness, otherSite]]) {
    sqlite.prepare("INSERT INTO sites (id, customer_id, status, url) VALUES (?, ?, 'ready', ?)").run(site, id, `https://${site}.invalid`);
  }
  seedCrawlseo(sqlite, customerId, [siteId, sibling]);
  seedCrawlseo(sqlite, otherBusiness, [otherSite]);
  seedBinding(sqlite, customerId, "clerk_org", owner.organizationId);
  sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, 'admin', ?)`)
    .run(owner.designationId, customerId, owner.organizationId, owner.actorId, designatedAt);
  sqlite.prepare("INSERT INTO marketing_plans VALUES (?, 7, 9, 5)").run(customerId);
  seedConfirmedStory(sqlite, { customerId, siteId, owner, designatedAt });
  sqlite.prepare(`INSERT INTO marketing_decisions
    (id, customer_id, site_id, retry_id, actor_id, command_json, native_project, native_site, plan_revision, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 5, ?)`)
    .run(decisionId, customerId, siteId, command.retryId, owner.actorId, JSON.stringify(frozen), scope.project, scope.site, createdAt);
  viewer.canAccess.mockResolvedValue(true);
  viewer.canDecide.mockResolvedValue(true);
  member.mockResolvedValue(memberData);
  resolve.mockImplementation(async refs => ({
    ...refs, ...scope, business: refs.customerId, site: refs.siteId === siteId ? scope.site : "sibling-native-site",
    privateNote: "peer-note-secret",
  }));
});

afterEach(() => fixture.sqlite.close());

describe("read-only owner decision", () => {
  it("shows exactly the allowlisted projection; retries read the original without writing", async () => {
    const original = rows();
    const expected = {
      state: "awaiting-confirmation",
      proposal: {
        title: command.item.expectedContent.title, change: longText, observation: command.item.expectedContent.observation,
        case: command.item.expectedContent.case, uncertainty: command.item.expectedContent.uncertainty,
      },
      reason: command.reason, objective: command.expectedObjective, measure: command.measure, unit: command.unit,
      recordedAt: createdAt, planRevision: 5,
    };
    expect(await read()).toEqual(expected);
    expect(await recordMarketingPlanDecision(fixture.database, viewer, identity, { ...membership, members: async () => [] }, command))
      .toEqual({ state: "replay", receipt: { id: decisionId, planRevision: 5, createdAt } });
    expect(await read()).toEqual(expected);
    expect(rows()).toEqual(original);
    expect(resolve).toHaveBeenCalledWith({
      customerId, siteId, projectRef: `platform:${customerId}`, siteRef: `platform:${customerId}:${siteId}`,
    });
    for (const args of resolve.mock.calls) expect(args).toHaveLength(1);
  });

  it("distinguishes confirmation from pending, with no execution or permission claim", async () => {
    expect(await rendered()).toContain("awaiting confirmation");
    ack();
    expect(await read()).toMatchObject({ state: "confirmed" });
    const html = await rendered();
    expect(html).toContain("Match confirmed");
    expect(html).toContain("Preparing work and publishing it each need separate permission.");
    expect(html).not.toMatch(/<(button|a|input|form)(\s|>)/);
  });

  it("keeps the original as earlier when only the Settings profile moves after mapping and membership", async () => {
    ack();
    member.mockResolvedValueOnce(memberData).mockImplementationOnce(async () => {
      fixture.sqlite.exec("UPDATE business_profiles SET revision = revision + 1");
      return memberData;
    });
    const html = await rendered();
    expect(html).toContain("Earlier decision");
    expect(html).toContain("Original proposal");
    expect(html).not.toContain("Match confirmed");
  });

  it.each([
    "DROP TRIGGER marketing_story_provenance_no_delete; DELETE FROM marketing_story_provenance",
    "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET confirmed_at = '2025-12-02T00:00:00.000003Z'",
    "DROP TRIGGER marketing_story_provenance_no_update; UPDATE marketing_story_provenance SET story_json = '{}'",
    "UPDATE marketing_fact_events SET context_revision = 9 WHERE retry_id = 'fact-7'",
  ])("cannot show a match on unchanged revisions with invalid provenance or ledger: %s", async sql => {
    ack();
    fixture.sqlite.exec(sql);
    expect(await read()).toEqual(unavailable);
    expect(await rendered()).not.toContain("Original proposal");
  });

  it.each(["plan_revision", "story_revision", "context_revision"])("shows the original as earlier when %s advances", async column => {
    fixture.sqlite.exec(`UPDATE marketing_plans SET ${column} = ${column} + 1`);
    expect(await read()).toMatchObject({ state: "earlier", planRevision: 5, reason: command.reason });
    ack();
    expect(await read()).toMatchObject({ state: "earlier" });
    expect(await rendered()).toContain("Earlier decision");
  });

  it("doesn't search a sibling or foreign scope; missing and unavailable don't reveal details", async () => {
    expect(await read({ ...target, decisionId: "unknown-id" })).toEqual(absent);
    expect(await read({ ...target, decisionId: command.retryId })).toEqual(absent);
    expect(await read({ ...target, siteId: sibling })).toEqual(absent);
    expect(await read({ ...target, siteId: otherSite })).toEqual(unavailable);
    expect(await read({ ...target, customerId: otherBusiness, siteId: otherSite })).toEqual(unavailable);
    const html = renderToStaticMarkup(<OwnerDecisionCard decision={absent} />);
    expect(html).toContain("No decision was found");
    member.mockResolvedValue(null);
    expect(await rendered()).toContain("The decision couldn’t be shown.");
    expect(await read({ ...target, decisionId: "unknown-id" })).toEqual(unavailable);
  });

  it("never falls back to real membership or a peer review for a missing source", async () => {
    expect(await readOwnerDecision(fixture.database, viewer, identity, target, membership, {} as OwnerDecisionMapping))
      .toEqual(unavailable);
    expect(await readOwnerDecision(fixture.database, viewer, identity, target, {} as typeof membership, mapping))
      .toEqual(unavailable);
    expect(member).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    resolve.mockRejectedValueOnce(new Error("peer-note-secret"));
    expect(await read()).toEqual(unavailable);
  });

  it("rejects wrong or moving mappings and no longer provisioned sites", async () => {
    resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope, siteId: sibling }));
    expect(await read()).toEqual(unavailable);
    resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope, site: "wrong-site" }));
    expect(await read()).toEqual(unavailable);
    resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope, site: "wrong-site" }))
      .mockImplementationOnce(async refs => ({ ...refs, ...scope, site: "wrong-site" }));
    expect(await read()).toEqual(unavailable);
    fixture.sqlite.prepare("DELETE FROM tenant_provisioning WHERE step = ?").run(`crawlseo_site:${siteId}`);
    expect(await read()).toEqual(unavailable);
  });

  it("requires decision access, matching identity and current membership on recheck", async () => {
    viewer.canAccess.mockResolvedValueOnce(false);
    expect(await read()).toEqual(unavailable);
    viewer.canDecide.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await read()).toEqual(unavailable);
    expect(await readOwnerDecision(fixture.database, viewer, { ...identity, userId: "other-user" }, target, membership, mapping))
      .toEqual(unavailable);
    member.mockResolvedValueOnce(memberData).mockResolvedValueOnce(null);
    expect(await read()).toEqual(unavailable);
    member.mockRejectedValueOnce(new Error("private membership failure"));
    expect(await read()).toEqual(unavailable);
  });

  it.each([
    ["revoked grant", "UPDATE marketing_owner_designations SET revoked_at = 'now', revoked_by = 'admin'"],
    ["replaced grant", "UPDATE marketing_owner_designations SET replaced_by = 'new-grant'"],
    ["changed grant date", "UPDATE marketing_owner_designations SET designated_at = '2025-11-01T00:00:00Z'"],
    ["ambiguous Clerk binding", `INSERT INTO bindings (customer_id, system, value) VALUES ('${customerId}', 'clerk_org', 'org-second')`],
    ["site retired", "UPDATE sites SET status = 'failed'"],
    ["site provisioning revoked", `DELETE FROM tenant_provisioning WHERE step = 'crawlseo_site:${siteId}'`],
  ])("checks the local fence after the last membership response: %s", async (_name, sql) => {
    member.mockResolvedValueOnce(memberData).mockImplementationOnce(async () => {
      fixture.sqlite.exec(sql);
      return memberData;
    });
    expect(await read()).toEqual(unavailable);
  });

  it("does not show a decision under a new grant even for the same person", async () => {
    fixture.sqlite.exec("UPDATE marketing_owner_designations SET revoked_at = 'now', revoked_by = 'admin'");
    fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
      (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES ('new-grant', ?, ?, ?, 'admin', ?)`)
      .run(customerId, owner.organizationId, owner.actorId, designatedAt);
    expect(await read()).toEqual(unavailable);
  });

  it.each([
    ["invalid JSON", "UPDATE marketing_decisions SET command_json = 'broken'"],
    ["different actor", "UPDATE marketing_decisions SET actor_id = 'another-actor'"],
    ["different retry", "UPDATE marketing_decisions SET retry_id = 'another-retry'"],
    ["different native site", "UPDATE marketing_decisions SET native_site = 'another-site'"],
    ["different objective", "UPDATE marketing_decisions SET command_json = json_set(command_json, '$.objective', 'changed')"],
    ["missing proposal source", "UPDATE marketing_decisions SET command_json = json_remove(command_json, '$.command.item.expectedContent.sources')"],
    ["decision before grant", "UPDATE marketing_decisions SET created_at = '2025-11-30T23:59:59Z'"],
    ["grant later by one microsecond", "UPDATE marketing_owner_designations SET designated_at = '2025-12-02T00:00:00.000003Z'"],
    ["future decision", "UPDATE marketing_decisions SET created_at = '9999-01-01T00:00:00Z'"],
    ["regressed plan", "UPDATE marketing_plans SET plan_revision = 4"],
    ["regressed context", "UPDATE marketing_plans SET context_revision = 6, plan_revision = 6"],
    ["regressed story", "UPDATE marketing_plans SET story_revision = 8, plan_revision = 6"],
  ])("withholds an invalid record: %s", async (_name, sql) => {
    fixture.sqlite.exec(sql);
    expect(await read()).toEqual(unavailable);
  });

  it.each(["bad", "9999-01-01T00:00:00Z", "2025-12-02T00:00:00.000001Z"])("withholds invalid acknowledgement %s", async value => {
    ack(value);
    expect(await read()).toEqual(unavailable);
  });

  it("renders full multilingual text without exposing private fields or interpolating markup", async () => {
    const html = await rendered();
    expect(html).toContain(longText);
    expect(html).toContain("&lt;script&gt;test&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("2 Dec 2025");
    expect(html).toContain("Plan revision");
    expect(html).not.toMatch(/-secret|historyVersion|proposalIndex|commandJson|<a\b|tabindex=/i);
    expect(html).toMatch(/aria-labelledby="([^"]+)".*<h2 id="\1"/s);
  });
});
