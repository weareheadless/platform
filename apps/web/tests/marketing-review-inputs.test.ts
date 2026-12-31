import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordMarketingFact, type MarketingFactChange } from "@/lib/marketing-facts";
import type { MembershipLookup } from "@/lib/marketing-owner";
import { initialiseMarketingPlan } from "@/lib/marketing-plan-origin";
import { readMarketingReviewInputs } from "@/lib/marketing-review-inputs";
import type { MarketingPeer } from "@/lib/marketing-strategy";
import { cleanBrandscript } from "@/lib/profile";
import { seedBinding, seedCrawlseo, seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";

const customerId = "business";
const siteId = "selected";
const target = { customerId, siteId };
const scope = { business: customerId, project: "native-project", site: "native-site" };
const owner = { actorId: "human", organizationId: "org", designationId: "grant" };
const identity = { userId: owner.actorId, orgId: owner.organizationId };
const member = vi.fn<MembershipLookup["member"]>();
const membership = { member, members: async () => [] };
const live = { userId: owner.actorId, role: "org:member", name: "Owner" };
const viewer = { actorId: owner.actorId, canAccess: vi.fn(), canDecide: vi.fn() };
const resolve = vi.fn<MarketingPeer["resolve"]>();
const storyJson = JSON.stringify(cleanBrandscript({
  oneLiner: "Arrange a visit.", segments: [{
    key: "new", name: "Visitors", desire: "Plan", problem: { external: "Hours", internal: "Worry", philosophical: "Clarity" },
    empathy: "We understand.", proof: [], plan: ["Check", "Book", "Visit"], directCta: "Book", stakes: "Travel", success: "Visit",
  }],
}));

let fixture: ReturnType<typeof testDatabase>;
const read = (input: unknown = target) =>
  readMarketingReviewInputs(fixture.database, viewer, identity, membership, input, { resolve });
const change = (retryId: string, overrides: Partial<MarketingFactChange> = {}) => recordMarketingFact(fixture.database, viewer, {
  customerId, siteId: null, retryId, factId: "hours", baseRevision: 0, question: null, at: "2026-01-01T00:00:00Z",
  value: "By appointment", ...overrides,
}, owner);

beforeEach(async () => {
  vi.resetAllMocks();
  fixture = testDatabase();
  const { sqlite, database } = fixture;
  seedCustomer(sqlite, customerId);
  seedBinding(sqlite, customerId, "clerk_org", owner.organizationId);
  seedCrawlseo(sqlite, customerId, [siteId, "sibling"]);
  for (const id of [siteId, "sibling"]) sqlite.prepare(
    "INSERT INTO sites(id,customer_id,status,url) VALUES(?,?,'ready',?)",
  ).run(id, customerId, `https://${id}.invalid`);
  sqlite.prepare(`INSERT INTO marketing_owner_designations(id,customer_id,organization_id,user_id,designated_by,designated_at)
    VALUES(?,?,?,?,'admin','2025-01-01T00:00:00Z')`).run(owner.designationId, customerId, owner.organizationId, owner.actorId);
  const profileId = seedProfile(sqlite, customerId);
  sqlite.prepare("UPDATE business_profiles SET brandscript_json=? WHERE id=?").run(storyJson, profileId);
  viewer.actorId = owner.actorId;
  viewer.canAccess.mockResolvedValue(true);
  viewer.canDecide.mockResolvedValue(true);
  member.mockResolvedValue(live);
  resolve.mockImplementation(async refs => ({ ...refs, ...scope }));
  expect(await change("initial")).toBe("accepted");
  expect((await initialiseMarketingPlan(database, viewer, identity, membership, {
    ...target, kind: "confirm_story", designationId: owner.designationId, retryId: "confirm", profileId,
    profileSiteId: null, profileRevision: 3, contextRevision: 1, expectedStoryJson: storyJson,
  })).state).toBe("recorded");
  member.mockClear();
});
afterEach(() => fixture.sqlite.close());

describe("Private Marketing investigation inputs", () => {
  it("projects the current story and only effective business and selected-site facts from the same accepted history", async () => {
    expect(await change("local", { siteId, value: "Weekdays", kind: "constraint" })).toBe("accepted");
    expect(await change("foreign", { siteId: "sibling", value: "Private" })).toBe("accepted");
    expect(await change("replace", { baseRevision: 1, value: "Schedule online", kind: "goal" })).toBe("accepted");
    expect(await change("stale", { baseRevision: 1, value: "Stale" })).toBe("retained_stale");
    const facts = [
      { scope: "business", factId: "hours", revision: 2, value: "Schedule online", kind: "goal" },
      { scope: "site", factId: "hours", revision: 1, value: "Weekdays", kind: "constraint" },
    ];
    const result = await read();
    expect(result).toEqual({ scope, owner, storyJson, contextRevision: 4, storyRevision: 1, planRevision: 0,
      facts: expect.arrayContaining(facts) });
    expect(result?.facts).toHaveLength(2);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(await read()).toEqual(result);
    expect(await change("withdraw", { siteId, baseRevision: 1, value: null })).toBe("accepted");
    expect(await read()).toEqual({ ...result, contextRevision: 5, facts: [facts[0]] });
  });

  it("rejects authority fields, foreign sites and unconfirmed siblings", async () => {
    for (const patch of [{ scope }, { owner }, { storyJson }, { facts: [] }, { contextRevision: 1 },
      { customerId: "other" }, { siteId: "sibling" }, { siteId: " selected" }]) {
      expect(await read({ ...target, ...patch })).toBeNull();
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("declines denied access before asking the remote mapping service", async () => {
    viewer.canDecide.mockResolvedValueOnce(false);
    expect(await read()).toBeNull();
    member.mockRejectedValueOnce(new Error("membership unavailable"));
    expect(await read()).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(["business", "customerId", "siteId", "siteRef", "projectRef", "site", "project"] as const)(
    "declines a changed %s in the second mapping", async field => {
      resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope }))
        .mockImplementationOnce(async refs => ({ ...refs, ...scope, [field]: "foreign" }));
      expect(await read()).toBeNull();
    },
  );

  it.each([
    "UPDATE business_profiles SET revision=revision+1",
    "UPDATE marketing_owner_designations SET replaced_by='other'",
    "UPDATE marketing_owner_designations SET designated_at='2024-01-01T00:00:00Z'",
    "UPDATE marketing_plans SET plan_revision=plan_revision+1",
    "UPDATE marketing_facts SET value='injected'",
    "UPDATE marketing_fact_events SET payload_json='{}'",
    "UPDATE marketing_plans SET context_revision=0",
    "DELETE FROM tenant_provisioning WHERE step='crawlseo_site:selected'",
    "UPDATE sites SET status='failed' WHERE id='selected'",
  ])("withholds inputs if local state moves during mapping: %s", async sql => {
    let changed = false;
    resolve.mockImplementationOnce(async refs => ({ ...refs, ...scope })).mockImplementationOnce(async refs => {
      fixture.sqlite.exec(sql);
      changed = true;
      return { ...refs, ...scope };
    });
    expect(await read()).toBeNull();
    expect(changed).toBe(true);
  });

  it("refuses a legitimate new fact during the read; a new read can see it", async () => {
    let accepted: string | undefined;
    resolve.mockImplementationOnce(async refs => {
      accepted = await change("new", { baseRevision: 1, value: "New hours" });
      return { ...refs, ...scope };
    });
    expect(await read()).toBeNull();
    expect(accepted).toBe("accepted");
    expect(await read()).toMatchObject({ contextRevision: 2, facts: [{ value: "New hours" }] });
  });

  it("rechecks permission and membership after resolution", async () => {
    resolve.mockImplementationOnce(async refs => {
      member.mockResolvedValue(null);
      return { ...refs, ...scope };
    });
    expect(await read()).toBeNull();
    member.mockResolvedValue(live);
    resolve.mockImplementationOnce(async refs => {
      viewer.canAccess.mockResolvedValue(false);
      return { ...refs, ...scope };
    });
    expect(await read()).toBeNull();
  });

  it("checks the profile after the final membership lookup", async () => {
    member.mockResolvedValueOnce(live).mockImplementationOnce(async () => {
      fixture.sqlite.exec("UPDATE business_profiles SET revision=revision+1");
      return live;
    });
    expect(await read()).toBeNull();
    expect(member).toHaveBeenCalledTimes(2);
  });

  it("rejects a matching replacement ledger and projection at the same revision during mapping", async () => {
    resolve.mockImplementationOnce(async refs => {
      fixture.sqlite.exec(`UPDATE marketing_fact_events
        SET payload_json=replace(payload_json,'By appointment','New value');
        UPDATE marketing_facts SET value='New value'`);
      return { ...refs, ...scope };
    });
    expect(await read()).toBeNull();
    expect(await read()).toMatchObject({ contextRevision: 1, facts: [{ value: "New value" }] });
  });
});
