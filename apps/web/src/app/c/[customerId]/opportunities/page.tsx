import Link from "next/link";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { CrawlSeoNotConfigured, listOpportunities, platformOf } from "@/lib/crawlseo";
import { readBindings } from "@/lib/views";

export default async function OpportunitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ all?: string; cursor?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  if (customerId === "all") {
    return (
      <>
        <h1>Opportunities</h1>
        <p className="empty">Pick a customer: an opportunity belongs to one project.</p>
      </>
    );
  }

  const database = await db();
  const bindings = await readBindings(database, customerId);
  const projectId = bindings.find((binding) => binding.system === "crawlseo_project")?.value;
  if (!projectId) {
    return (
      <>
        <h1>Opportunities</h1>
        <p className="empty">This customer is not connected to CrawlSEO.</p>
      </>
    );
  }

  const platform = platformOf(bindings);
  let list;
  try {
    list = await listOpportunities(projectId, { cursor: query.cursor });
  } catch (error) {
    return (
      <>
        <h1>Opportunities</h1>
        <p className="empty">
          CrawlSEO could not be read: {error instanceof CrawlSeoNotConfigured ? "the platform is not configured with a CrawlSEO URL" : String(error)}
        </p>
      </>
    );
  }

  const showAll = query.all === "1";
  const rows = showAll ? list.items : list.items.filter((item) => item.decisionReady);

  return (
    <>
      <h1>Opportunities</h1>
      <p className="sub">
        {list.total} rows in CrawlSEO for this project · showing {rows.length} on this page
      </p>
      <p className="note">
        <Link href={`/c/${customerId}/opportunities${showAll ? "" : "?all=1"}`}>
          {showAll ? "Show only rows a person can act on" : "Show every row in this slice"}
        </Link>
      </p>

      {rows.length === 0 ? (
        <p className="empty">No row on this page is ready to act on. Use the toggle to see the rest.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Opportunity</th>
              <th>Page</th>
              <th>Status</th>
              <th>Platform</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.id}>
                <td>
                  <Link href={`/c/${customerId}/opportunities/${item.id}`}>{item.title}</Link>
                  <div className="note">{item.action ?? "no action recorded"}</div>
                </td>
                <td>{item.newPage ? "new page" : (item.pageUrl ?? "—")}</td>
                <td>{item.status}</td>
                <td>{platform}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {list.nextCursor ? (
        <p className="note">
          <Link href={`/c/${customerId}/opportunities?cursor=${encodeURIComponent(list.nextCursor)}${showAll ? "&all=1" : ""}`}>
            Next page
          </Link>
        </p>
      ) : null}
    </>
  );
}
