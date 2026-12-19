"use server";

import { revalidatePath } from "next/cache";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { revertWrites } from "@/lib/site-undo";
import { readSiteForCustomer } from "@/lib/sites";

const editorPath = (customerId: string, siteId: string) => `/c/${customerId}/site/${siteId}/edit`;

/**
 * Put back one change from the site's history.
 *
 * The entry is a list of the writes that change made; each carries the value it replaced, so the
 * reversal sends those values back and nothing else. The reversal is itself a write in the same
 * ledger, and the chat gets a message whose own Undo point is that reversal — so a rollback can be
 * rolled back, and the history reads as one story instead of two mechanisms.
 */
export async function undoHistoryAction(customerId: string, siteId: string, ids: string): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const writes = ids.split(",").filter(Boolean).slice(0, 60);
  try {
    const { count, reversed } = await revertWrites(database, site, writes, session.sub);
    if (!count) throw new Error("There was nothing on the site to put back for that change.");
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at, undo_writes) VALUES (?1, ?2, 'assistant', ?3, ?4, ?5, ?6)")
      .bind(
        crypto.randomUUID(),
        site.id,
        "Rolled back: that change is off your site and it is as it was before.",
        "webmaster",
        new Date().toISOString(),
        reversed.length ? JSON.stringify(reversed) : null,
      )
      .run();
  } catch (error) {
    console.error("[history] undo failed", error);
    await database
      .prepare("INSERT INTO chat_messages (id, site_id, role, body, author, created_at) VALUES (?1, ?2, 'assistant', ?3, 'webmaster', ?4)")
      .bind(
        crypto.randomUUID(),
        site.id,
        `That change could not be rolled back, and nothing on your live site moved. (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"})`,
        new Date().toISOString(),
      )
      .run();
  }
  revalidatePath(`/c/${customerId}/site/${siteId}/history`);
  revalidatePath(editorPath(customerId, siteId));
}
