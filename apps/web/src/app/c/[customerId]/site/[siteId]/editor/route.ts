/** Opens one site's advanced editor (EmDash) in its own tab, signed in with a one-time code. */
import { NextResponse } from "next/server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { editorLink, readSiteForCustomer } from "@/lib/sites";

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string; siteId: string }> }): Promise<Response> {
  const { customerId, siteId } = await params;
  const session = await requireAccess(customerId);
  const site = await readSiteForCustomer(await db(), customerId, siteId);
  if (!site || site.status !== "ready") return NextResponse.redirect(new URL(`/c/${customerId}/site/${siteId}`, request.url), { status: 303 });
  return NextResponse.redirect(await editorLink(site.id, session), { status: 303 });
}
