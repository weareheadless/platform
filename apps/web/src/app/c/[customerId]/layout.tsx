import { Suspense } from "react";
import { AssistantDock } from "@/components/assistant-dock";
import { WorkspaceSections } from "@/components/section-nav";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { readSite } from "@/lib/sites";

/**
 * The same screens for every scope: one customer, or every customer for the operator.
 *
 * A customer's section also carries the assistant: one side panel, reachable from every screen,
 * that continues the site's own conversation. It needs a site to talk about, so a viewer without
 * one gets the intake instead — and it is not offered in the operator's "all customers" scope,
 * which has no single conversation to continue.
 */
export default async function CustomerLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  let hasSite = false;
  let needsRecord = false;
  if (customerId !== "all") {
    const database = await db();
    const [profile, site] = await Promise.all([readProfile(database, customerId), readSite(database, customerId)]);
    hasSite = Boolean(site && site.status === "ready");
    needsRecord = recordGaps(profile).length > 0;
  }
  return (
    <div className="page">
      <Suspense><WorkspaceSections customerId={customerId} /></Suspense>
      {children}
      {hasSite ? <AssistantDock customerId={customerId} needsRecord={needsRecord} /> : null}
    </div>
  );
}
