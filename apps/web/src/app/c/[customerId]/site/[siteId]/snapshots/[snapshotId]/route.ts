import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSiteForCustomer } from "@/lib/sites";
import { snapshotFile } from "@/lib/snapshots";

/** Download one saved version of a site as its JSON file. */
export async function GET(_request: Request, { params }: { params: Promise<{ customerId: string; siteId: string; snapshotId: string }> }) {
  const { customerId, siteId, snapshotId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();
  const found = await snapshotFile(database, site.id, snapshotId);
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(found.body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${site.id}-${found.row.created_at.replace(/[:.]/g, "-")}.json"`,
    },
  });
}
