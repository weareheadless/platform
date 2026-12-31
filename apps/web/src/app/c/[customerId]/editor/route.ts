/** The account's editor link opens a selected or sole ready site. */
import { NextResponse } from "next/server";

import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { listSitesForSwitcher } from "@/lib/sites";

export async function GET(request: Request, { params }: { params: Promise<{ customerId: string }> }): Promise<Response> {
  const { customerId } = await params;
  await requireAccess(customerId);
  const account = `/c/${encodeURIComponent(customerId)}`;
  const fallback = () => NextResponse.redirect(new URL(`${account}/opportunities`, request.url), { status: 303 });
  if (customerId === "all") return fallback();

  const sites = await listSitesForSwitcher(await db(), customerId);
  const requested = new URL(request.url).searchParams.getAll("siteId");
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), requested.length > 1 ? requested : requested[0]);
  if (!selection.ok) {
    const cms = new URL(`${account}/cms`, request.url);
    // Keep invalid selections intact so CMS does not infer a sole-site selection.
    for (const value of requested) cms.searchParams.append("siteId", value);
    return NextResponse.redirect(cms, { status: 303 });
  }
  const site = sites.find((site) => site.id === selection.siteId);
  if (site?.status !== "ready") return fallback();
  return NextResponse.redirect(new URL(`${account}/site/${encodeURIComponent(site.id)}/editor`, request.url), { status: 303 });
}
