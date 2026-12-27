import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  FAILURE_PAGE,
  isBoundedCursor,
  readFailedOwnerNotifications,
  readInbox,
  readOlderInbox,
  type FeedMessage,
} from "@/lib/submissions";
import { readSiteForCustomer } from "@/lib/sites";

import "./leads.css";

/**
 * The messages and booking requests visitors sent through this site, newest first.
 *
 * It is the same join the Today feed reads, shown in full rather than as one line: who wrote,
 * what they wrote, when it arrived, the slot they asked for, and whether the owner's
 * notification email went out. Sending does not prove receipt.
 *
 * The recent page reads the first 30 stored messages. When the site offers a next cursor, that
 * opaque cursor is the only way to the page before it: the link carries it as a query value,
 * the page accepts it under the same customer and site authorization, and the reader repeats it
 * to the site's own list route. Older pages show the site's messages only, never a hub row that
 * has no stored message behind it.
 */
const when = (iso: string | null): string =>
  iso && !Number.isNaN(Date.parse(iso))
    ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : "Time not recorded";

const slot = (booking: { date: string; time: string | null }): string => {
  const day = new Date(`${booking.date}T00:00:00Z`);
  const label = Number.isNaN(day.getTime())
    ? booking.date
    : day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return booking.time ? `${label}, ${booking.time}` : label;
};

function statusText(message: FeedMessage): string {
  if (message.status === "failed") return "We couldn’t send you the notification email.";
  if (message.status === "queued") return "The email notification is being sent.";
  if (message.status === "sent") return "Email sent to you.";
  return message.preview
    ? "Received on your website; no email notification was recorded."
    : "Received on your website.";
}

export default async function SiteLeadsPage({ params, searchParams }: {
  params: Promise<{ customerId: string; siteId: string }>;
  searchParams: Promise<{ failed?: string; cursor?: string }>;
}) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const query = await searchParams;
  const path = `/c/${customerId}/site/${site.id}/leads`;
  const olderHref = (cursor: string): string => `${path}?${new URLSearchParams({ cursor }).toString()}`;

  // A cursor is the only way into an older page. Anything the site's list route could not have
  // issued is treated as an unreadable page and is never forwarded to the site.
  const olderView = query.cursor !== undefined;
  const cursor = olderView && isBoundedCursor(query.cursor) ? query.cursor : null;

  const count = await readFailedOwnerNotifications(database, site);
  const failed = Number(query.failed);
  const page = !olderView && Number.isSafeInteger(failed) && failed > 0 ? Math.min(failed, Math.max(1, Math.ceil(count / FAILURE_PAGE))) : undefined;

  const inbox = olderView ? null : await readInbox(database, site, page);
  const older = olderView
    ? cursor
      ? await readOlderInbox(database, site, cursor)
      : { messages: [] as FeedMessage[], available: false, nextCursor: null }
    : null;
  const messages = older ? older.messages : inbox!.messages;
  const textAvailable = older ? older.available : inbox!.available;
  const nextCursor = older ? older.nextCursor : inbox!.nextCursor;
  const retryHref = olderView && cursor ? olderHref(cursor) : null;

  return (
    <section className="leads">
      <header className="leads-head">
        <Link className="leads-back" href={`/c/${customerId}/site/${site.id}`}>
          ← Today
        </Link>
        <h1>Leads</h1>
        <p className="muted">
          {olderView
            ? "Older messages and booking requests."
            : page
              ? "Messages with failed email notifications."
              : "Recent messages and booking requests (latest 30 records from each source)."}
        </p>
        {olderView || page ? <Link href={path}>Show recent messages</Link> : null}
        {!olderView && !page && count > 0 ? <Link href={`${path}?failed=1`}>Failed notifications ({count})</Link> : null}
        {!olderView && !page && nextCursor ? <Link href={olderHref(nextCursor)}>Older messages</Link> : null}
      </header>

      {!textAvailable ? (
        <p className="heads-up">
          <Icon name="alert" size={18} />
          <span>
            {olderView ? (
              <>
                We can’t read older messages from your website right now.
                {retryHref ? (
                  <>
                    {" "}
                    <Link href={retryHref}>Try again</Link> or
                  </>
                ) : null}{" "}
                <Link href={path}>show recent messages</Link>.
              </>
            ) : (
              "We can’t read messages from your website right now. Only email notification records are available."
            )}
          </span>
        </p>
      ) : null}

      {messages.length ? (
        <ol className="leads-list">
          {messages.map((message) => (
            <li className="leads-item" key={message.ref} data-tone={message.status === "failed" ? "bad" : undefined}>
              <div className="leads-when">
                <span>{when(message.at)}</span>
                <span className="muted">{message.booking ? "Booking request" : "Website message"}</span>
              </div>
              <div className="leads-body">
                <p className="leads-who">
                  {message.from}
                  {message.email && message.email !== message.from ? <span className="muted"> · {message.email}</span> : null}
                </p>
                {message.booking ? (
                  <p className="leads-slot">
                    <span className="leads-label">Requested</span> {slot(message.booking)}
                  </p>
                ) : null}
                <p className="leads-message">{message.message || (message.preview ? "No message left." : "The message text could not be read.")}</p>
                <p className="leads-status" data-tone={message.status === "failed" ? "bad" : undefined}>
                  {statusText(message)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : textAvailable ? (
        <p className="leads-empty">
          {page
            ? "No failed notifications."
            : olderView
              ? "No older messages."
              : "No messages yet. Messages and booking requests will appear here."}
        </p>
      ) : null}
      {page && page > 1 ? <Link href={`${path}?failed=${page - 1}`}>Newer failures</Link> : null}{" "}
      {page && page * FAILURE_PAGE < count ? <Link href={`${path}?failed=${page + 1}`}>Older failures</Link> : null}
      {olderView && nextCursor ? <Link href={olderHref(nextCursor)}>Older messages</Link> : null}
    </section>
  );
}
