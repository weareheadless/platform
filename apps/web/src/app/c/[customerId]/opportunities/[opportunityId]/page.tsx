import Link from "next/link";
import { notFound } from "next/navigation";

import { renderAgentPrompt } from "@platform/prompt";

import { requireAccess } from "@/lib/auth";
import { CrawlSeoNotConfigured, platformOf, readBrief } from "@/lib/crawlseo";
import { readBindings } from "@/lib/views";
import { db } from "@/lib/db";

import { CopyPrompt } from "./copy-prompt";

export default async function OpportunityPage({
  params,
}: {
  params: Promise<{ customerId: string; opportunityId: string }>;
}) {
  const { customerId, opportunityId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") notFound();

  const database = await db();
  const bindings = await readBindings(database, customerId);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  if (!projectId) notFound();

  let brief;
  try {
    brief = await readBrief(projectId, opportunityId);
  } catch (error) {
    return (
      <>
        <p className="note">
          <Link href={`/c/${customerId}/opportunities`}>← Opportunities</Link>
        </p>
        <h1>Opportunity unavailable</h1>
        <p className="empty">
          {error instanceof CrawlSeoNotConfigured ? "CrawlSEO is not configured on this deployment." : String(error)}
        </p>
      </>
    );
  }

  const customer = (await database.prepare("SELECT name, domain FROM customers WHERE id = ?1").bind(customerId).first<{
    name: string;
    domain: string | null;
  }>()) ?? { name: customerId, domain: null };
  const prompt = renderAgentPrompt(brief, { domain: customer.domain ?? customer.name, platform: platformOf(bindings) });

  return (
    <>
      <p className="note">
        <Link href={`/c/${customerId}/opportunities`}>← Opportunities</Link>
      </p>
      <h1>{brief.title}</h1>
      <p className="sub">{brief.summary ?? "No summary recorded."}</p>

      <dl className="facts">
        <dt>Page</dt>
        <dd>{brief.newPage ? "new page" : (brief.pageUrl ?? "not recorded")}</dd>
        <dt>Status</dt>
        <dd>{brief.status}</dd>
        <dt>Action</dt>
        <dd>{brief.action ?? "not recorded"}</dd>
        <dt>Success measure</dt>
        <dd>{brief.successMeasure ?? "not recorded"}</dd>
        <dt>Measured queries</dt>
        <dd>
          {brief.pageQueries.length === 0
            ? "none recorded"
            : brief.pageQueries
                .map((query) => `${query.query} — ${query.impressions} impressions${query.position != null ? `, position ${query.position}` : ""}`)
                .join("; ")}
          {brief.pageQueryWindowDays ? ` (${brief.pageQueryWindowDays} day window)` : ""}
        </dd>
        <dt>Earlier attempts</dt>
        <dd>{brief.executions.length === 0 ? "none recorded" : `${brief.executions.length} recorded`}</dd>
      </dl>

      <h2>Agent prompt</h2>
      <p className="note">
        Copied as-is. It names the page, the evidence, what to change and how the result will be judged; nothing in it is invented.
      </p>
      <CopyPrompt text={prompt} />
    </>
  );
}
