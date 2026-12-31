import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ context: vi.fn(), clerkAuth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.clerkAuth, clerkClient: mocks.clerkClient }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { designateMarketingOwnerAction, revokeMarketingOwnerAction } from "@/app/c/[customerId]/settings/actions";
import { readMarketingOwner } from "@/lib/auth";
import {
  currentMarketingOwner, designateMarketingOwner, marketingOwnerAuthority, revokeMarketingOwner, type MembershipLookup,
} from "@/lib/marketing-owner";

const business = "fixture-business";
const other = "fixture-other";
const org = "org_fixture_business";
const otherOrg = "org_fixture_other";
const admin = "user_admin";
const member = "user_member";
const outsider = "user_outsider";

let fixture: ReturnType<typeof testDatabase>;
/** Clerk's current answer: organisation → user → role. Tests change it to model a removal. */
let memberships: Record<string, Record<string, string>>;
const members = (organizationId: string) => memberships[organizationId] ??= {};
let clerkDown: boolean;
/** Runs inside a membership lookup, to model a concurrent change while Clerk is being asked. */
let duringLookup: (() => void) | null;

const lookup: MembershipLookup = {
  async member(organizationId, userId) {
    if (clerkDown) throw new Error("Clerk unreachable");
    const hook = duringLookup;
    duringLookup = null;
    hook?.();
    const role = memberships[organizationId]?.[userId];
    return role ? { userId, role, name: userId } : null;
  },
  async members(organizationId) {
    if (clerkDown) throw new Error("Clerk unreachable");
    return Object.entries(memberships[organizationId] ?? {}).map(([userId, role]) => ({ userId, role, name: userId }));
  },
};

function signIn(userId: string, orgId: string, orgRole = "org:member") {
  mocks.clerkAuth.mockResolvedValue({ userId, orgId, orgRole });
}

function form(data: Record<string, string>) {
  const values = new FormData();
  for (const [key, value] of Object.entries(data)) values.set(key, value);
  return values;
}

async function redirected(action: Promise<unknown>, result: string) {
  await expect(action).rejects.toMatchObject({ digest: expect.stringContaining(`marketingOwner=${result}#`) });
}

beforeEach(() => {
  fixture = testDatabase();
  memberships = { [org]: { [admin]: "org:admin", [member]: "org:member" }, [otherOrg]: { [outsider]: "org:admin" } };
  clerkDown = false;
  duringLookup = null;
  mocks.context.mockResolvedValue({ env: { DB: fixture.database } });
  mocks.clerkClient.mockReset().mockImplementation(async () => ({ organizations: {
    getOrganizationMembershipList: async ({ organizationId, userId }: { organizationId: string; userId?: string[] }) => {
      const all = await lookup.members(organizationId);
      const data = all.filter((entry) => !userId || userId.includes(entry.userId)).map((entry) => ({
        role: entry.role, publicUserData: { userId: entry.userId, firstName: null, lastName: null, identifier: entry.userId },
      }));
      return { data, totalCount: data.length };
    },
  } }));
  seedCustomer(fixture.sqlite, business);
  seedCustomer(fixture.sqlite, other);
  seedBinding(fixture.sqlite, business, "clerk_org", org);
  seedBinding(fixture.sqlite, other, "clerk_org", otherOrg);
});

afterEach(() => fixture.sqlite.close());

const asAdmin = { userId: admin, orgId: org };
const asMember = { userId: member, orgId: org };

describe("designated marketing owner", () => {
  it("grants nothing to an organisation admin without a designation", async () => {
    await expect(marketingOwnerAuthority(fixture.database, business, asAdmin, lookup)).resolves.toBeNull();
    signIn(admin, org, "org:admin");
    await expect(readMarketingOwner(business)).resolves.toBeNull();
  });

  it("lets an admin designate a current member, who then holds authority checked against Clerk now", async () => {
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup))
      .resolves.toBe("designated");
    const grant = await currentMarketingOwner(fixture.database, business);
    expect(grant).toMatchObject({ customerId: business, organizationId: org, userId: member, designatedBy: admin });
    await expect(marketingOwnerAuthority(fixture.database, business, asMember, lookup))
      .resolves.toEqual({ actorId: member, organizationId: org, designationId: grant!.id });
    // The admin who designated someone else is still not the owner.
    await expect(marketingOwnerAuthority(fixture.database, business, asAdmin, lookup)).resolves.toBeNull();
    signIn(member, org);
    await expect(readMarketingOwner(business)).resolves.toEqual({ actorId: member, organizationId: org, designationId: grant!.id });
  });

  it("refuses designation by a non-admin, an admin of another business, or for a non-member", async () => {
    await expect(designateMarketingOwner(fixture.database, business, asMember, { userId: member, replaces: null }, lookup))
      .resolves.toBe("refused");
    await expect(designateMarketingOwner(fixture.database, business, { userId: outsider, orgId: otherOrg },
      { userId: outsider, replaces: null }, lookup)).resolves.toBe("refused");
    // A request claiming the business's organisation but not a member of it per Clerk.
    await expect(designateMarketingOwner(fixture.database, business, { userId: outsider, orgId: org },
      { userId: outsider, replaces: null }, lookup)).resolves.toBe("refused");
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: outsider, replaces: null }, lookup))
      .resolves.toBe("not-member");
    // A session claiming admin is not enough: Clerk's current role decides.
    members(org)[admin] = "org:member";
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup))
      .resolves.toBe("refused");
    await expect(currentMarketingOwner(fixture.database, business)).resolves.toBeNull();
  });

  it("denies stale authority: removed from the organisation, revoked, or Clerk unreachable", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    clerkDown = true;
    await expect(marketingOwnerAuthority(fixture.database, business, asMember, lookup)).resolves.toBeNull();
    clerkDown = false;
    delete members(org)[member];
    await expect(marketingOwnerAuthority(fixture.database, business, asMember, lookup)).resolves.toBeNull();
    members(org)[member] = "org:member";
    const grant = (await currentMarketingOwner(fixture.database, business))!;
    await expect(revokeMarketingOwner(fixture.database, business, asAdmin, grant.id, lookup)).resolves.toBe("revoked");
    await expect(marketingOwnerAuthority(fixture.database, business, asMember, lookup)).resolves.toBeNull();
    await expect(revokeMarketingOwner(fixture.database, business, asAdmin, grant.id, lookup)).resolves.toBe("stale");
    // The revoked grant stays as the record of who held authority.
    expect(fixture.sqlite.prepare("SELECT user_id, revoked_by FROM marketing_owner_designations").all())
      .toEqual([{ user_id: member, revoked_by: admin }]);
  });

  it("denies a grant made in an organisation the business is no longer bound to", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    fixture.sqlite.prepare("UPDATE bindings SET value = ? WHERE customer_id = ? AND system = 'clerk_org'").run("org_moved", business);
    memberships.org_moved = { [member]: "org:member" };
    await expect(marketingOwnerAuthority(fixture.database, business, { userId: member, orgId: "org_moved" }, lookup)).resolves.toBeNull();
    await expect(marketingOwnerAuthority(fixture.database, business, asMember, lookup)).resolves.toBeNull();
  });

  it("never carries one business's designation to another", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    members(otherOrg)[member] = "org:member";
    await expect(marketingOwnerAuthority(fixture.database, other, { userId: member, orgId: otherOrg }, lookup)).resolves.toBeNull();
    await expect(marketingOwnerAuthority(fixture.database, other, asMember, lookup)).resolves.toBeNull();
  });

  it("refuses a stale form and keeps exactly one current grant", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    const first = (await currentMarketingOwner(fixture.database, business))!;
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: admin, replaces: null }, lookup))
      .resolves.toBe("conflict");
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: first.id }, lookup))
      .resolves.toBe("unchanged");
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: admin, replaces: first.id }, lookup))
      .resolves.toBe("designated");
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: first.id }, lookup))
      .resolves.toBe("conflict");
    expect(fixture.sqlite.prepare("SELECT user_id FROM marketing_owner_designations WHERE revoked_at IS NULL").all())
      .toEqual([{ user_id: admin }]);
  });

  it("lets the designated person step down but no other member revoke", async () => {
    members(org).user_peer = "org:member";
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    const grant = (await currentMarketingOwner(fixture.database, business))!;
    await expect(revokeMarketingOwner(fixture.database, business, { userId: "user_peer", orgId: org }, grant.id, lookup))
      .resolves.toBe("refused");
    await expect(revokeMarketingOwner(fixture.database, business, asMember, grant.id, lookup)).resolves.toBe("revoked");
  });
});

describe("Settings designation workflow", () => {
  it("designates and revokes through the protected actions, refusing a non-admin and another business", async () => {
    signIn(member, org);
    await redirected(designateMarketingOwnerAction(business, null, form({ userId: member })), "refused");
    signIn(outsider, otherOrg, "org:admin");
    await expect(designateMarketingOwnerAction(business, null, form({ userId: outsider }))).rejects.toThrow("NEXT_REDIRECT");
    await expect(currentMarketingOwner(fixture.database, business)).resolves.toBeNull();
    signIn(admin, org, "org:admin");
    await expect(designateMarketingOwnerAction(business, null, form({ userId: member, siteId: "site-a" }))).rejects.toMatchObject({
      digest: expect.stringContaining("settings?siteId=site-a&marketingOwner=designated#marketing-owner"),
    });
    const grant = (await currentMarketingOwner(fixture.database, business))!;
    expect(grant.userId).toBe(member);
    signIn(member, org);
    await expect(readMarketingOwner(business)).resolves.toEqual({ actorId: member, organizationId: org, designationId: grant.id });
    signIn(admin, org, "org:admin");
    await expect(revokeMarketingOwnerAction(business, grant.id, form({ siteId: "site-a" }))).rejects.toMatchObject({
      digest: expect.stringContaining("settings?siteId=site-a&marketingOwner=revoked#marketing-owner"),
    });
    signIn(member, org);
    await expect(readMarketingOwner(business)).resolves.toBeNull();
  });
});

describe("designation races", () => {
  const current = () => fixture.sqlite.prepare(
    "SELECT user_id FROM marketing_owner_designations WHERE customer_id = ? AND revoked_at IS NULL").all(business);
  const revokeAll = () => fixture.sqlite.prepare(`UPDATE marketing_owner_designations SET revoked_by = 'user_other_admin',
    revoked_at = '2026-12-31T00:00:00Z' WHERE customer_id = ? AND revoked_at IS NULL`).run(business);

  it("does not replace a grant someone else revoked during the membership lookup", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    const seen = (await currentMarketingOwner(fixture.database, business))!;
    // The designator lookup runs first, then the designee lookup; revoke during the second.
    let lookups = 0;
    const racing: MembershipLookup = { ...lookup, async member(organizationId, userId) {
      lookups += 1;
      if (lookups === 2) revokeAll();
      return lookup.member(organizationId, userId);
    } };
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: admin, replaces: seen.id }, racing))
      .resolves.toBe("conflict");
    expect(current()).toEqual([]);
    expect(fixture.sqlite.prepare("SELECT replaced_by FROM marketing_owner_designations WHERE id = ?").get(seen.id))
      .toEqual({ replaced_by: null });
  });

  it("does not overwrite a replacement made concurrently from another form", async () => {
    await designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, lookup);
    const seen = (await currentMarketingOwner(fixture.database, business))!;
    let lookups = 0;
    const racing: MembershipLookup = { ...lookup, async member(organizationId, userId) {
      lookups += 1;
      if (lookups === 2) {
        revokeAll();
        fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
          (id, customer_id, organization_id, user_id, designated_by, designated_at)
          VALUES ('grant-concurrent', ?, ?, 'user_concurrent', 'user_other_admin', '2026-12-31T00:00:00Z')`).run(business, org);
      }
      return lookup.member(organizationId, userId);
    } };
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: admin, replaces: seen.id }, racing))
      .resolves.toBe("conflict");
    expect(current()).toEqual([{ user_id: "user_concurrent" }]);
  });

  it("writes no grant when the business is rebound to another organisation during the lookup", async () => {
    let lookups = 0;
    const racing: MembershipLookup = { ...lookup, async member(organizationId, userId) {
      lookups += 1;
      if (lookups === 2) fixture.sqlite.prepare("UPDATE bindings SET value = 'org_moved' WHERE customer_id = ? AND system = 'clerk_org'")
        .run(business);
      return lookup.member(organizationId, userId);
    } };
    await expect(designateMarketingOwner(fixture.database, business, asAdmin, { userId: member, replaces: null }, racing))
      .resolves.toBe("conflict");
    expect(current()).toEqual([]);
  });
});
