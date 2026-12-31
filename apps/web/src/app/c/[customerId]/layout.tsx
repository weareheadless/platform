import { Suspense } from "react";
import { AssistantDock } from "@/components/assistant-dock";
import { OwnerNav } from "@/components/owner-nav";
import { WorkspaceSections } from "@/components/section-nav";
import { readSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import { readSite } from "@/lib/sites";
import "@/components/owner-preview/shell.css";

/**
 * The same screens for every scope: one customer, or every customer for the operator.
 *
 * A customer's section also carries the assistant: one side panel, reachable from every screen,
 * that continues the site's own conversation. It needs a site to talk about, so a viewer without
 * one gets the intake instead — and it is not offered in the operator's "all customers" scope,
 * which has no single conversation to continue.
 *
 * Every screen sits in the owner workspace frame (`.ow`): the six destinations as a sticky rail, or
 * a bottom tab bar on phones, beside the screen itself. The business and site switcher and sign-out
 * stay in the top bar the root layout owns. `.page` stays the screen's direct parent, so the
 * studio's full-height and full-screen rules apply unchanged.
 */
export default async function CustomerLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ customerId: string }>;
}) {
  const { customerId } = await params;
  const session = await readSession();
  let hasSite = false;
  let needsRecord = false;
  if (customerId !== "all") {
    const database = await db();
    const [profile, site] = await Promise.all([readProfile(database, customerId), readSite(database, customerId)]);
    hasSite = Boolean(site && site.status === "ready");
    needsRecord = recordGaps(profile).length > 0;
  }
  return (
    <div className="ow ow-live">
      <div className="ow-frame">
        <Suspense fallback={null}>
          <OwnerNav customerId={customerId} operator={session?.role === "operator"} />
        </Suspense>
        <div className="ow-main">
          <div className="page">
            <Suspense><WorkspaceSections customerId={customerId} /></Suspense>
            {children}
            {hasSite ? <AssistantDock customerId={customerId} needsRecord={needsRecord} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
