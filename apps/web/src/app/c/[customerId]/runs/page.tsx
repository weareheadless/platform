import Link from "next/link";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { STATUS_LABEL, shortTime } from "@/lib/format";
import { readRuns } from "@/lib/views";

const PER_PAGE = 50;
const LANES = ["website", "social", "articles", "newsletter"];
const STATUSES = ["running", "succeeded", "failed", "skipped", "waiting_human", "stalled", "unknown"];

export default async function RunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ lane?: string; stage?: string; status?: string; unmapped?: string; page?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const query = await searchParams;
  const page = Math.max(1, Number(query.page ?? "1") || 1);
  const unmapped = query.unmapped === "1";
  const database = await db();
  const { rows, total } = await readRuns(database, {
    customerId: customerId === "all" ? (unmapped ? null : null) : customerId,
    unmapped: customerId === "all" && unmapped,
    lane: query.lane,
    stage: query.stage,
    status: query.status,
    page,
    perPage: PER_PAGE,
  });
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));

  const link = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ lane: query.lane, stage: query.stage, status: query.status, unmapped: query.unmapped, ...changes })) {
      if (value) next.set(key, value);
    }
    const suffix = next.toString();
    return `/c/${customerId}/runs${suffix ? `?${suffix}` : ""}`;
  };

  return (
    <>
      <section className="hero hero-small"><h1 className="display-sm">Activity</h1><p className="lede">Every time a channel ran, and how it went. Mostly for our team.</p></section>
      <p className="muted">
        Showing {rows.length} of {total}
        {query.stage ? ` ${query.stage} runs` : ""}
        {unmapped ? " unmapped runs" : ""}
        {rows.length < total ? " — page " + page + " of " + pages : ""}
      </p>

      <p className="note">
        {LANES.map((lane) => (
          <Link key={lane} href={link({ lane: query.lane === lane ? undefined : lane, page: undefined })} style={{ marginRight: 10 }}>
            {query.lane === lane ? `• ${lane}` : lane}
          </Link>
        ))}
        {STATUSES.map((status) => (
          <Link key={status} href={link({ status: query.status === status ? undefined : status, page: undefined })} style={{ marginRight: 10 }}>
            {query.status === status ? `• ${STATUS_LABEL[status]}` : STATUS_LABEL[status]}
          </Link>
        ))}
        {customerId === "all" ? (
          <Link href={link({ unmapped: unmapped ? undefined : "1", page: undefined })}>
            {unmapped ? "• unmapped" : "unmapped"}
          </Link>
        ) : null}
      </p>

      {rows.length === 0 ? (
        <p className="empty">No runs match this filter.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Started</th>
              {customerId === "all" ? <th>Customer</th> : null}
              <th>Lane</th>
              <th>Stage</th>
              <th>Status</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((run) => (
              <tr key={run.id}>
                <td>{shortTime(run.startedAt)}</td>
                {customerId === "all" ? <td>{run.customerName ?? <span className="note">{run.customerKey}</span>}</td> : null}
                <td>{run.lane}</td>
                <td>{run.stage}</td>
                <td>
                  <span className="chip" data-status={run.status}>
                    {STATUS_LABEL[run.status] ?? run.status}
                  </span>
                </td>
                <td>
                  <Link href={`/c/${customerId}/runs/${run.id}`}>{run.summary ?? run.errorCode ?? "—"}</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {pages > 1 ? (
        <p className="note">
          {page > 1 ? <Link href={link({ page: String(page - 1) })}>Previous</Link> : null}
          {page > 1 && page < pages ? " · " : null}
          {page < pages ? <Link href={link({ page: String(page + 1) })}>Next</Link> : null}
        </p>
      ) : null}
    </>
  );
}
