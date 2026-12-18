/**
 * Who a site's message is delivered to: the account owner's verified emails.
 *
 * The site's customer is a Clerk organisation (a `clerk_org` binding). Its administrators are
 * the owners; each admin's verified email addresses are the recipients. Clerk's own API is the
 * only source, so an address the owner has not verified is never used.
 */
import { clerkClient } from "@clerk/nextjs/server";
import { siteApi, type SigningJwk } from "@platform/sites";

import { userProfile } from "../accounts";
import { db, first } from "../db";
import { requireSetting } from "../env";

const PAGE = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The verified email addresses of the organisation's administrators, deduplicated. */
export async function ownerEmails(customerId: string): Promise<string[]> {
  const database = await db();
  const binding = await first<{ value: string }>(
    database.prepare("SELECT value FROM bindings WHERE customer_id = ?1 AND system = 'clerk_org' LIMIT 1").bind(customerId),
  );
  if (!binding) return [];
  const client = await clerkClient();
  const emails = new Set<string>();
  // Page through every membership: an organisation with more admins than one page must not lose
  // a recipient (no silent truncation).
  for (let offset = 0; ; offset += PAGE) {
    const page = await client.organizations.getOrganizationMembershipList({ organizationId: binding.value, limit: PAGE, offset });
    for (const membership of page.data) {
      if (membership.role !== "org:admin") continue;
      const userId = membership.publicUserData?.userId;
      if (!userId) continue;
      const profile = await userProfile(userId);
      for (const address of profile.emails) if (address.verified) emails.add(address.email);
    }
    if (page.data.length < PAGE) break;
  }
  return [...emails];
}

/**
 * The owner's contact email from the site's own published `site_settings` content.
 *
 * Sites created before Clerk organisations (for example an imported legacy site whose people
 * have not signed up on the platform yet) have no organisation to read admins from. Their public
 * site still names the mailbox the owner reads: the `email` field of `site_settings`. That is the
 * fallback recipient, never a replacement for a verified organisation admin.
 */
export async function siteContactEmail(siteId: string): Promise<string | null> {
  try {
    const key = JSON.parse(await requireSetting("SITE_SIGNING_JWK")) as SigningJwk;
    const page = await siteApi<{ items?: Array<{ status?: string; data?: { email?: unknown } }> }>(
      siteId,
      key,
      "/_emdash/api/content/site_settings?limit=10",
    );
    for (const item of page.items ?? []) {
      if (item.status && item.status !== "published") continue;
      const email = typeof item.data?.email === "string" ? item.data.email.trim() : "";
      if (email && EMAIL_RE.test(email)) return email;
    }
  } catch (error) {
    console.error("[hub] site contact email lookup failed", siteId, error instanceof Error ? error.message : error);
  }
  return null;
}
