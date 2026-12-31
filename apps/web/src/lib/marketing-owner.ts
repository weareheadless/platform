/**
 * The business's designated human marketing owner.
 *
 * Marketing decisions (messages, confirmed knowledge, withdrawals) are made by one named person of
 * the business, designated explicitly in Settings. The grant is persisted per business, names the
 * Clerk organisation it was made in, and is revocable. It is never implied: holding the
 * organisation's admin role, being a platform operator, or a Marketing assessment grants nothing.
 * Without a current grant the assessment stays read-only.
 *
 * Authority is decided on the server for every request from three facts, none of them a cached
 * session claim alone:
 *   1. the business's Clerk organisation binding is the organisation of this request;
 *   2. an unrevoked grant names this person in that organisation;
 *   3. Clerk says, now, that this person is still a member of that organisation.
 * Any lookup that fails answers "no authority": a missed Clerk call costs one read-only page,
 * never a decision by someone who has left.
 */
import { clerkClient } from "@clerk/nextjs/server";

import type { D1Database } from "./d1";

export const ORGANIZATION_ADMIN_ROLE = "org:admin";

/** A person's current membership of an organisation, as Clerk reports it. */
export type OrganizationMember = { userId: string; role: string; name: string };

/** Clerk's current membership answers. Throws when Clerk cannot be reached. */
export type MembershipLookup = {
  member(organizationId: string, userId: string): Promise<OrganizationMember | null>;
  members(organizationId: string): Promise<OrganizationMember[]>;
};

/** The signed-in identity of a request: the Clerk user and their active organisation. */
export type RequestIdentity = { userId: string; orgId: string };

export type MarketingOwnerDesignation = {
  id: string;
  customerId: string;
  organizationId: string;
  userId: string;
  designatedBy: string;
  designatedAt: string;
};

/** What a marketing command may act as. Shape matches the marketing conversation's `Owner`. */
export type MarketingOwnerAuthority = { actorId: string; organizationId: string; designationId: string };

type MembershipRecord = {
  role: string;
  publicUserData?: { userId: string; firstName: string | null; lastName: string | null; identifier: string } | null;
};

function memberFrom(record: MembershipRecord): OrganizationMember | null {
  const data = record.publicUserData;
  if (!data?.userId) return null;
  const name = [data.firstName, data.lastName].filter(Boolean).join(" ").trim() || data.identifier || data.userId;
  return { userId: data.userId, role: record.role, name };
}

/** Page size for listing an organisation's members; every page is read, none dropped. */
const MEMBERS_PAGE = 100;

export const clerkMemberships: MembershipLookup = {
  async member(organizationId, userId) {
    const client = await clerkClient();
    const page = await client.organizations.getOrganizationMembershipList({ organizationId, userId: [userId], limit: 10 });
    for (const record of page.data as MembershipRecord[]) {
      const member = memberFrom(record);
      if (member?.userId === userId) return member;
    }
    return null;
  },
  async members(organizationId) {
    const client = await clerkClient();
    const found: OrganizationMember[] = [];
    for (let offset = 0; ; offset += MEMBERS_PAGE) {
      const page = await client.organizations.getOrganizationMembershipList({ organizationId, limit: MEMBERS_PAGE, offset });
      for (const record of page.data as MembershipRecord[]) {
        const member = memberFrom(record);
        if (member) found.push(member);
      }
      if (page.data.length < MEMBERS_PAGE || offset + page.data.length >= page.totalCount) return found;
    }
  },
};

/**
 * The business's Clerk organisation, or null when it has none or more than one binding (an
 * ambiguous binding is unknown, not a choice).
 */
export async function businessOrganization(database: D1Database, customerId: string): Promise<string | null> {
  const rows = (await database
    .prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'clerk_org'")
    .bind(customerId)
    .all<{ value: string }>()).results;
  return rows.length === 1 ? rows[0]?.value ?? null : null;
}

/** The business's unrevoked grant, if any. */
export async function currentMarketingOwner(database: D1Database, customerId: string): Promise<MarketingOwnerDesignation | null> {
  return database.prepare(
    `SELECT id, customer_id AS customerId, organization_id AS organizationId, user_id AS userId,
       designated_by AS designatedBy, designated_at AS designatedAt
     FROM marketing_owner_designations WHERE customer_id = ?1 AND revoked_at IS NULL`,
  ).bind(customerId).first<MarketingOwnerDesignation>();
}

/** SQL: the business `customer` is bound to exactly one Clerk organisation, `organization`. */
function boundToOnly(customer: string, organization: string): string {
  return `EXISTS (SELECT 1 FROM bindings WHERE customer_id = ${customer} AND system = 'clerk_org' AND value = ${organization})
    AND NOT EXISTS (SELECT 1 FROM bindings WHERE customer_id = ${customer} AND system = 'clerk_org' AND value <> ${organization})`;
}

/** What an owner write is fenced on: the exact grant it was authorised by. */
export type MarketingOwnerFence = Pick<MarketingOwnerAuthority, "actorId" | "organizationId" | "designationId">;

/**
 * SQL condition for an owner write, evaluated by D1 in the same statement as the write: the exact
 * grant is still unrevoked, names this actor in this organisation for this business, and the
 * business is still bound to exactly that organisation. Placeholders are passed in so the fragment
 * fits both `?` and `?N` statements; with plain `?`, bind `ownerFenceValues` in that order.
 */
export function ownerFenceSql(placeholders: { designation: string; customer: string; actor: string; organization: string }
  = { designation: "?", customer: "?", actor: "?", organization: "?" }): string {
  const { designation, customer, actor, organization } = placeholders;
  return `EXISTS (SELECT 1 FROM marketing_owner_designations d
    JOIN bindings b ON b.customer_id = d.customer_id AND b.system = 'clerk_org' AND b.value = d.organization_id
    WHERE d.id = ${designation} AND d.customer_id = ${customer} AND d.user_id = ${actor}
      AND d.organization_id = ${organization} AND d.revoked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM bindings x
        WHERE x.customer_id = d.customer_id AND x.system = 'clerk_org' AND x.value <> d.organization_id))`;
}

/** Values for `ownerFenceSql()` with plain `?` placeholders, in its order. */
export function ownerFenceValues(customerId: string, owner: MarketingOwnerFence): [string, string, string, string] {
  return [owner.designationId, customerId, owner.actorId, owner.organizationId];
}

/** Whether the fence holds now, for a check before work that writes nothing on its own. */
export async function ownerFenceHolds(database: D1Database, customerId: string, owner: MarketingOwnerFence): Promise<boolean> {
  return Boolean(await database.prepare(`SELECT 1 AS held WHERE ${ownerFenceSql()}`)
    .bind(...ownerFenceValues(customerId, owner)).first());
}

async function safely<T>(label: string, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    console.error(`[marketing-owner] ${label}`, error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * Whether this request may act as the business's marketing owner. Null for everyone else,
 * including an organisation admin who holds no grant, a person whose grant was revoked, a grant
 * made in an organisation the business is no longer bound to, and a person no longer a member.
 */
export async function marketingOwnerAuthority(
  database: D1Database, customerId: string, identity: RequestIdentity, lookup: MembershipLookup = clerkMemberships,
): Promise<MarketingOwnerAuthority | null> {
  const organizationId = await businessOrganization(database, customerId);
  if (!organizationId || organizationId !== identity.orgId) return null;
  const grant = await currentMarketingOwner(database, customerId);
  if (!grant || grant.organizationId !== organizationId || grant.userId !== identity.userId) return null;
  const member = await safely("membership lookup", () => lookup.member(organizationId, identity.userId));
  if (!member || member.userId !== identity.userId) return null;
  return { actorId: identity.userId, organizationId, designationId: grant.id };
}

/**
 * Whether this request may designate or revoke: a current admin of the business's organisation,
 * checked with Clerk now. A designation is a business decision, so a platform operator is never
 * asked here (they have no organisation identity in the request).
 */
export async function mayDesignateMarketingOwner(
  database: D1Database, customerId: string, identity: RequestIdentity, lookup: MembershipLookup = clerkMemberships,
): Promise<{ organizationId: string } | null> {
  const organizationId = await businessOrganization(database, customerId);
  if (!organizationId || organizationId !== identity.orgId) return null;
  const member = await safely("designator lookup", () => lookup.member(organizationId, identity.userId));
  if (!member || member.userId !== identity.userId || member.role !== ORGANIZATION_ADMIN_ROLE) return null;
  return { organizationId };
}

export type DesignationResult = "designated" | "unchanged" | "refused" | "not-member" | "conflict";

/**
 * Designate `userId` as the business's marketing owner. `replaces` is the grant the designator
 * saw (null for none): a form opened before someone else's change cannot overwrite it.
 */
export async function designateMarketingOwner(
  database: D1Database, customerId: string, identity: RequestIdentity,
  input: { userId: string; replaces: string | null }, lookup: MembershipLookup = clerkMemberships,
): Promise<DesignationResult> {
  const allowed = await mayDesignateMarketingOwner(database, customerId, identity, lookup);
  if (!allowed) return "refused";
  const userId = input.userId.trim();
  if (!userId) return "not-member";
  const current = await currentMarketingOwner(database, customerId);
  if ((current?.id ?? null) !== input.replaces) return "conflict";
  if (current && current.userId === userId && current.organizationId === allowed.organizationId) return "unchanged";
  const designee = await safely("designee lookup", () => lookup.member(allowed.organizationId, userId));
  if (!designee || designee.userId !== userId) return "not-member";
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const organization = allowed.organizationId;
  // Both statements re-check at write time that the business is still bound to exactly the
  // designator's organisation. The revoke records which grant replaced it; the insert happens only
  // when the grant the form saw was revoked by this very write (or, with no prior grant, when none
  // is current). A grant revoked or replaced by someone else during the membership lookups leaves
  // both statements without effect, so there is never a half-applied replacement.
  const statements = [
    ...(current ? [database.prepare(
      `UPDATE marketing_owner_designations SET revoked_by = ?1, revoked_at = ?2, replaced_by = ?3
       WHERE id = ?4 AND customer_id = ?5 AND organization_id = ?6 AND revoked_at IS NULL AND ${boundToOnly("?5", "?6")}`,
    ).bind(identity.userId, now, id, current.id, customerId, organization)] : []),
    database.prepare(
      `INSERT INTO marketing_owner_designations (id, customer_id, organization_id, user_id, designated_by, designated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE ${boundToOnly("?2", "?3")}
         AND NOT EXISTS (SELECT 1 FROM marketing_owner_designations WHERE customer_id = ?2 AND revoked_at IS NULL)
         AND (?7 IS NULL OR EXISTS (SELECT 1 FROM marketing_owner_designations
           WHERE id = ?7 AND customer_id = ?2 AND replaced_by = ?1 AND revoked_by = ?5))`,
    ).bind(id, customerId, organization, userId, identity.userId, now, current?.id ?? null),
  ];
  const results = await database.batch(statements);
  return results[results.length - 1]?.meta?.changes === 1 ? "designated" : "conflict";
}

export type RevocationResult = "revoked" | "refused" | "stale";

/**
 * Revoke the current grant. An organisation admin may revoke it; the designated person may step
 * down from their own grant. `designationId` must be the current grant.
 */
export async function revokeMarketingOwner(
  database: D1Database, customerId: string, identity: RequestIdentity, designationId: string,
  lookup: MembershipLookup = clerkMemberships,
): Promise<RevocationResult> {
  const current = await currentMarketingOwner(database, customerId);
  if (!current || current.id !== designationId) return "stale";
  const self = current.userId === identity.userId && current.organizationId === identity.orgId
    && (await businessOrganization(database, customerId)) === identity.orgId;
  if (!self && !(await mayDesignateMarketingOwner(database, customerId, identity, lookup))) return "refused";
  const result = await database.prepare(
    `UPDATE marketing_owner_designations SET revoked_by = ?1, revoked_at = ?2
     WHERE id = ?3 AND customer_id = ?4 AND revoked_at IS NULL`,
  ).bind(identity.userId, new Date().toISOString(), designationId, customerId).run();
  return result.meta?.changes ? "revoked" : "stale";
}
