/**
 * Accounts: a customer is a Clerk organisation. The organisation's id is a binding
 * (system 'clerk_org'), issued by Clerk; the customer row is created the first time a member
 * of a new organisation arrives, named after it.
 */
import { clerkClient } from "@clerk/nextjs/server";

import type { D1Database } from "./d1";
import { db, first, nowIso } from "./db";
import { enqueueTenantProvisioning } from "./tenant-provisioning";

function slug(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "site"}-${crypto.randomUUID().slice(0, 6)}`;
}

/**
 * Create a customer named `name`: its row, its canonical Editorial tenant binding and its pending
 * CrawlSEO project step in one transaction, then the provisioning enqueue. `clerkOrg` binds the
 * Clerk organisation it belongs to; an operator-made customer has none until an owner is invited.
 * Answers the new id, or null when the insert was refused (the id or the organisation exists).
 */
export async function createCustomer(database: D1Database, name: string, clerkOrg: string | null): Promise<string | null> {
  const id = slug(name);
  try {
    // One transaction: a customer never exists without its bindings and its provisioning record.
    // Its canonical Editorial tenant is its customer id, established here once and never computed
    // at read time; provisioning starts as `pending` and is queued below.
    const now = nowIso();
    await database.batch([
      database.prepare("INSERT INTO customers (id, name, status, created_at) VALUES (?1, ?2, 'active', ?3)").bind(id, name, now),
      ...(clerkOrg
        ? [database.prepare("INSERT INTO bindings (customer_id, system, value, note) VALUES (?1, 'clerk_org', ?2, 'Clerk organisation')").bind(id, clerkOrg)]
        : []),
      database
        .prepare(
          "INSERT OR IGNORE INTO bindings (customer_id, system, value, note) VALUES (?1, 'editorial_tenant', ?1, 'Canonical Editorial tenant')",
        )
        .bind(id),
      database
        .prepare(
          "INSERT OR IGNORE INTO tenant_provisioning (customer_id, step, state, attempts, last_error, next_attempt_at, updated_at) VALUES (?1, 'crawlseo_project', 'pending', 0, NULL, ?2, ?2)",
        )
        .bind(id, now),
    ]);
  } catch (error) {
    console.warn("[accounts] customer creation", error instanceof Error ? error.message : error);
    return null;
  }
  // Creation is the only input: record and queue the CrawlSEO project step. Never fail the
  // caller because provisioning could not be queued; the sweep picks it up.
  await enqueueTenantProvisioning(database, id).catch((error) => {
    console.error("[accounts] tenant provisioning enqueue", error instanceof Error ? error.message : error);
  });
  return id;
}

/** The customer for this organisation, created on first use. */
export async function customerForOrganization(orgId: string): Promise<string> {
  const database = await db();
  const found = await first<{ customer_id: string }>(database.prepare("SELECT customer_id FROM bindings WHERE system = 'clerk_org' AND value = ?1").bind(orgId));
  if (found) return found.customer_id;
  const organization = await (await clerkClient()).organizations.getOrganization({ organizationId: orgId });
  const created = await createCustomer(database, organization.name, orgId);
  if (created) return created;
  // Two first requests raced and the other one won (unique binding); use its customer.
  return (await first<{ customer_id: string }>(database.prepare("SELECT customer_id FROM bindings WHERE system = 'clerk_org' AND value = ?1").bind(orgId)))!.customer_id;
}

/**
 * A person's email addresses, with whether each is verified, and their display name.
 *
 * Every signed-in request asks whether the person is a platform administrator, which needs
 * Clerk's own view of their addresses; without a cache that would be one Clerk API call per
 * request. Cached per isolate by user id for a few minutes: a verification or a name rarely
 * changes, and a changed list is picked up within the window.
 */
export type UserEmail = { email: string; verified: boolean; primary: boolean };

const PROFILE_TTL_MS = 5 * 60 * 1000;
const profiles = new Map<string, { at: number; name: string; emails: UserEmail[] }>();

export async function userProfile(userId: string): Promise<{ name: string; emails: UserEmail[] }> {
  const cached = profiles.get(userId);
  if (cached && Date.now() - cached.at < PROFILE_TTL_MS) return cached;
  let profile: { at: number; name: string; emails: UserEmail[] };
  try {
    const user = await (await clerkClient()).users.getUser(userId);
    const emails = user.emailAddresses.map((address) => ({
      email: address.emailAddress,
      verified: address.verification?.status === "verified",
      primary: address.id === user.primaryEmailAddressId,
    }));
    profile = {
      at: Date.now(),
      name: user.fullName ?? user.username ?? user.primaryEmailAddress?.emailAddress ?? emails[0]?.email ?? userId,
      emails,
    };
  } catch (error) {
    /* A stale profile is the better answer: the caller asks for a name and verified addresses,
       which do not change between one Clerk call and the next, and an empty answer here reads as
       "this person has no verified address" and can demote an administrator for a request. */
    if (!cached) throw error;
    console.error("[accounts] profile lookup, serving the remembered one", error instanceof Error ? error.message : error);
    return cached;
  }
  profiles.set(userId, profile);
  return profile;
}

/** A person's primary email, for the identity the hosted site's admin sees. */
export async function emailOf(userId: string): Promise<string | null> {
  const { emails } = await userProfile(userId);
  return emails.find((address) => address.primary)?.email ?? emails[0]?.email ?? null;
}
