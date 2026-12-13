"use server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSiteAgent, wakeSandbox } from "@/lib/site-agent-api";
import { readSiteForCustomer } from "@/lib/sites";

/**
 * Start the site's workspace from the owner's chat.
 *
 * The browser never holds the workspace's address or its token: this runs on the server, resolves
 * the workspace row for a site the caller can actually see, and asks it to come up. The result is
 * ignored on purpose — `/wake` may not exist yet, and the chat works without it.
 */
export async function wakeSandboxAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;
  const agent = await readSiteAgent(database, site.id).catch(() => null);
  if (agent) await wakeSandbox(agent);
}
