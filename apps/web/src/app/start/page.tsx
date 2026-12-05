/**
 * After sign-up or sign-in: a person works inside one business (a Clerk organisation, which is
 * one customer). Without one, they name their business here; with one, they go to their site.
 */
import { OrganizationList } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { customerForOrganization } from "@/lib/accounts";

export default async function StartPage() {
  const { userId, orgId } = await auth();
  if (!userId) redirect("/sign-in");
  if (orgId) redirect(`/c/${await customerForOrganization(orgId)}/opportunities`);
  return (
    <div className="auth-page">
      <h1 className="auth-title">What is your business called?</h1>
      <p className="auth-lead">Your website, your team and your plan belong to your business. You can invite people later.</p>
      <Suspense>
        <OrganizationList hidePersonal afterCreateOrganizationUrl="/start" afterSelectOrganizationUrl="/start" />
      </Suspense>
    </div>
  );
}
