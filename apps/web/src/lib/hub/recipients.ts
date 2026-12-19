/**
 * Who a site's message is delivered to: the account owner's verified emails.
 *
 * The site's customer is a Clerk organisation (a `clerk_org` binding). Its administrators are
 * the owners; each admin's verified email addresses are the recipients. Clerk's own API is the
 * only source, so an address the owner has not verified is never used.
 *
 * When the account has no Clerk organisation admins, the hub falls back to the site's forward-to
 * owner address (`site-mail-forwarding.ts`), never to a public same-domain contact address that
 * could route back into a legacy inbox Worker.
 */
import { clerkClient } from "@clerk/nextjs/server";

import { userProfile } from "../accounts";
import { db, first } from "../db";

const PAGE = 100;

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
