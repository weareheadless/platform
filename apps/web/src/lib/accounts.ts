/**
 * Accounts: a customer is a Clerk organisation. The organisation's id is a binding
 * (system 'clerk_org'), issued by Clerk; the customer row is created the first time a member
 * of a new organisation arrives, named after it.
 */
import { clerkClient } from "@clerk/nextjs/server";

import { db, first, nowIso } from "./db";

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

/** The customer for this organisation, created on first use. */
export async function customerForOrganization(orgId: string): Promise<string> {
  const database = await db();
  const found = await first<{ customer_id: string }>(database.prepare("SELECT customer_id FROM bindings WHERE system = 'clerk_org' AND value = ?1").bind(orgId));
  if (found) return found.customer_id;
  const organization = await (await clerkClient()).organizations.getOrganization({ organizationId: orgId });
  const id = slug(organization.name);
  try {
    // One transaction: a customer never exists without its binding.
    await database.batch([
      database.prepare("INSERT INTO customers (id, name, status, created_at) VALUES (?1, ?2, 'active', ?3)").bind(id, organization.name, nowIso()),
      database.prepare("INSERT INTO bindings (customer_id, system, value, note) VALUES (?1, 'clerk_org', ?2, 'Clerk organisation')").bind(id, orgId),
    ]);
  } catch (error) {
    // Two first requests raced and the other one won (unique binding); use its customer.
    console.warn("[accounts] customer creation", error instanceof Error ? error.message : error);
  }
  return (await first<{ customer_id: string }>(database.prepare("SELECT customer_id FROM bindings WHERE system = 'clerk_org' AND value = ?1").bind(orgId)))!.customer_id;
}

/** A person's primary email, for the identity the hosted site's admin sees. */
export async function emailOf(userId: string): Promise<string | null> {
  const user = await (await clerkClient()).users.getUser(userId);
  return user.primaryEmailAddress?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
}
