import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";
import { snapshotFile } from "@/lib/snapshots";

/** Download one saved version of the site as its JSON file. */
export async function GET(_request: Request, { params }: { params: Promise<{ customerId: string; snapshotId: string }> }) {
  const { customerId, snapshotId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSite(database, customerId);
  const found = site ? await snapshotFile(database, site.id, snapshotId) : null;
  if (!found) return new Response("Not found", { status: 404 });
  return new Response(found.body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${site!.id}-${found.row.created_at.replace(/[:.]/g, "-")}.json"`,
    },
  });
}
