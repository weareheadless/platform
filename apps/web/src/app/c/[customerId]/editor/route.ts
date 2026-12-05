/** Opens the site's advanced editor (EmDash) in its own tab, signed in with a one-time code. */
import { NextResponse } from "next/server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { editorLink, readSite } from "@/lib/sites";

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string }> }): Promise<Response> {
  const { customerId } = await params;
  const session = await requireAccess(customerId);
  const site = await readSite(await db(), customerId);
  if (!site || site.status !== "ready") return NextResponse.redirect(new URL(`/c/${customerId}/opportunities`, request.url), { status: 303 });
  return NextResponse.redirect(await editorLink(site.id, session), { status: 303 });
}
