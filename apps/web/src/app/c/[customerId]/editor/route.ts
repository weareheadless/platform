/** The account's editor link: it sends the viewer to the most recent site's editor. */
import { NextResponse } from "next/server";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string }> }): Promise<Response> {
  const { customerId } = await params;
  await requireAccess(customerId);
  const site = customerId === "all" ? null : await readSite(await db(), customerId);
  if (!site || site.status !== "ready") return NextResponse.redirect(new URL(`/c/${customerId}/opportunities`, request.url), { status: 303 });
  return NextResponse.redirect(new URL(`/c/${customerId}/site/${site.id}/editor`, request.url), { status: 303 });
}
