import { Suspense } from "react";
import { AssistantDock } from "@/components/assistant-dock";
import { readyAssistantSites } from "@/lib/assistant-site";
import { WorkspaceSections } from "@/components/section-nav";
import { db } from "@/lib/db";
import { readProfile } from "@/lib/profile";
import { recordGaps } from "@/lib/record";
import "@/components/owner-preview/shell.css";

/**
 * The same screens for every scope: one customer, or every customer for the operator.
 *
 * A customer's section also carries the assistant: one side panel, reachable from every screen,
 * that continues the site's own conversation. It needs a site to talk about, so a viewer without
 * one gets the intake instead — and it is not offered in the operator's "all customers" scope,
 * which has no single conversation to continue.
 *
 * Navigation is the root layout's top bar: the business and site selector, the six destinations
 * and sign-out. The screen gets the whole width under it; `.page` is the direct child of `main`, so
 * the studio's full-height and full-screen rules apply unchanged. The owner screens' own `.ow`
 * styles (Today's notes, the workspace views) come from `shell.css`.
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
    // Any ready website offers the assistant; which one it talks about is the owner's selection,
    // checked on the server for every read and turn (lib/assistant-site.ts).
    const [profile, sites] = await Promise.all([readProfile(database, customerId), readyAssistantSites(database, customerId)]);
    hasSite = sites.length > 0;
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
