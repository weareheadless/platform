import Link from "next/link";
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  FAILURE_PAGE,
  canReadSubmissions,
  isBoundedCursor,
  readFailedOwnerNotifications,
  readInbox,
  readOlderInbox,
  type FeedMessage,
} from "@/lib/submissions";
import { CONVERSATION_ROLES } from "@/lib/conversation-roles";
import { readSiteForCustomer } from "@/lib/sites";

import "@/components/owner-preview/spaces.css";

/**
 * The messages and booking requests visitors sent through this site, newest first.
 *
 * It is the same join the Today feed reads, shown in full rather than as one line: who wrote,
 * what they wrote, when it arrived, the slot they asked for, and whether the owner's
 * notification email went out. Sending does not prove receipt.
 *
 * Coverage comes before any count: which sources were read for this page and which records it
 * holds. When the site's own messages cannot be read, the page says it shows notification records
 * only and links to the connection, rather than presenting those records as the inbox. A sender,
 * the message and the page it was sent from are shown only when the site's stored message carries
 * them.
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

const day = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const slot = (booking: { date: string; time: string | null }): string => {
  const date = new Date(`${booking.date}T00:00:00Z`);
  const label = Number.isNaN(date.getTime())
    ? booking.date
    : date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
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

/** The span of arrival times the listed records carry; records without a time are counted apart. */
function span(messages: FeedMessage[]): { first: string; last: string; untimed: number } | null {
  const times = messages.map((message) => Date.parse(message.at ?? "")).filter((value) => !Number.isNaN(value));
  if (!times.length) return null;
  return { first: new Date(Math.min(...times)).toISOString(), last: new Date(Math.max(...times)).toISOString(), untimed: messages.length - times.length };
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
  const connectionHref = `/c/${customerId}/site/${site.id}/settings`;
  const olderHref = (cursor: string): string => `${path}?${new URLSearchParams({ cursor }).toString()}`;

  // A cursor is the only way into an older page. Anything the site's list route could not have
  // issued is treated as an unreadable page and is never forwarded to the site.
  const olderView = query.cursor !== undefined;
  const cursor = olderView && isBoundedCursor(query.cursor) ? query.cursor : null;

  const count = await readFailedOwnerNotifications(database, site);
  const failed = Number(query.failed);
  const pages = Math.max(1, Math.ceil(count / FAILURE_PAGE));
  const page = !olderView && Number.isSafeInteger(failed) && failed > 0 ? Math.min(failed, pages) : undefined;

  const { messages, available: textAvailable, nextCursor } = olderView
    ? await readOlderInbox(database, site, cursor)
    : await readInbox(database, site, page);
  const retryHref = olderView && cursor ? olderHref(cursor) : null;
  const offered = canReadSubmissions(site);
  const listed = span(messages);
  const bookings = messages.filter((message) => message.booking).length;
  const verified = messages.filter((message) => message.preview).length;

  const scope = olderView
    ? "An older page of the website’s stored messages."
    : page
      ? `Failed email notifications, page ${page} of ${pages} (${FAILURE_PAGE} per page).`
      : "The latest 30 records from each source: the website’s stored messages and the email notification records.";

  return (
    <div className="ws-root">
      <section className="ws-space ws-leads" aria-labelledby="ws-leads-title">
        <Link className="ws-back" href={`/c/${customerId}/site/${site.id}`}>
          ← Today
        </Link>
        <p className="ws-eyebrow">Leads{site.name ? ` · ${site.name}` : ""}</p>
        <h1 id="ws-leads-title" className="ws-title">Leads</h1>
        <p className="ws-lede">
          {olderView
            ? "Older messages and booking requests."
            : page
              ? "Messages with failed email notifications."
              : "Recent messages and booking requests (latest 30 records from each source)."}
          {" "}{CONVERSATION_ROLES.leads.does}
        </p>

        <div className="ws-card" aria-labelledby="ws-leads-coverage">
          <p className="ws-eyebrow">Coverage</p>
          <h2 id="ws-leads-coverage" className="ws-h3">What this page read</h2>
          <ul className="ws-coverage">
            <li className="ws-coverage-item">
              <b>Website messages</b>
              <span className="ws-badge" data-tone={textAvailable ? "ok" : offered ? "bad" : "muted"}>
                <span aria-hidden="true">{textAvailable ? "✓" : offered ? "!" : "–"}</span> {textAvailable ? "Read" : offered ? "Unavailable" : "Not offered"}
              </span>
              <small>
                {textAvailable
                  ? "The message text, sender and page, as the site stored them."
                  : offered
                    ? "The site did not answer, so no message text was read."
                    : "This site’s forms are not stored here, so no message text can be read."}
              </small>
            </li>
            {!olderView ? (
              <li className="ws-coverage-item">
                <b>Email notification records</b>
                <span className="ws-badge" data-tone="ok"><span aria-hidden="true">✓</span> Read</span>
                <small>Whether the email telling you about a message went out. Sending does not prove it was received.</small>
              </li>
            ) : null}
          </ul>
          <p className="ws-muted ws-small">
            {scope}{" "}
            {listed
              ? `The records listed arrived between ${day(listed.first)} and ${day(listed.last)}${listed.untimed ? `; ${listed.untimed} carry no time` : ""}.`
              : messages.length
                ? "The records listed carry no arrival time."
                : ""}{" "}
            This is not a count of every message the site has received.
          </p>
          <p className="ws-small"><Link href={connectionHref}>Connection details →</Link></p>
        </div>

        {!textAvailable ? (
          <div className="ws-alert" role="status">
            <p>
              {olderView ? (
                <>
                  We can’t read older messages from your website right now.
                  {retryHref ? (
                    <>
                      {" "}
                      <Link href={retryHref}>Try again</Link> or
                    </>
                  ) : null}{" "}
                  <Link href={path}>{retryHref ? "show recent messages" : "Show recent messages"}</Link>.
                </>
              ) : (
                "We can’t read messages from your website right now. Only email notification records are available."
              )}
            </p>
            {!olderView ? (
              <p className="ws-muted ws-small">
                Each record below says a message arrived and whether its email went out; who wrote and what they wrote are unknown until the website’s messages can be read.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="ws-bar">
          <p className="ws-muted ws-small" aria-label="On this page">
            {messages.length} {messages.length === 1 ? "record" : "records"} on this page
            {bookings ? ` · ${bookings} booking ${bookings === 1 ? "request" : "requests"}` : ""}
            {textAvailable && verified < messages.length ? ` · ${messages.length - verified} without stored text` : ""}
            {count > 0 ? ` · ${count} failed ${count === 1 ? "notification" : "notifications"} in all` : ""}
          </p>
          <span className="ws-actions">
            {(olderView && textAvailable) || page ? <Link className="ws-ghost" href={path}>Show recent messages</Link> : null}
            {!olderView && !page && count > 0 ? <Link className="ws-ghost" href={`${path}?failed=1`}>Failed notifications ({count})</Link> : null}
            {!olderView && !page && nextCursor ? <Link className="ws-ghost" href={olderHref(nextCursor)}>Older messages</Link> : null}
          </span>
        </div>

        {messages.length ? (
          <ol className="ws-list">
            {messages.map((message) => (
              <li key={message.ref} data-lead={message.ref}>
                <div className="ws-row ws-row-static" data-tone={message.status === "failed" ? "bad" : undefined}>
                  <span className="ws-row-main">
                    <small>
                      {when(message.at)} · {message.booking ? "Booking request" : "Website message"}
                    </small>
                    <b>
                      {message.from}
                      {message.email && message.email !== message.from ? <span className="ws-muted"> · {message.email}</span> : null}
                    </b>
                    {message.booking ? (
                      <span>
                        <span className="ws-muted">Requested</span> {slot(message.booking)}
                      </span>
                    ) : null}
                    <span className="ws-quote">{message.message || (message.preview ? "No message left." : "The message text could not be read.")}</span>
                    {message.preview && (message.page || message.form) ? (
                      <small>
                        {message.form ? `Form: ${message.form}` : ""}
                        {message.form && message.page ? " · " : ""}
                        {message.page ? `Sent from ${message.page}` : ""}
                      </small>
                    ) : null}
                    <small className="ws-lead-status" data-tone={message.status === "failed" ? "bad" : undefined}>
                      {statusText(message)}
                    </small>
                  </span>
                </div>
              </li>
            ))}
          </ol>
        ) : textAvailable ? (
          <p className="ws-empty">
            {page
              ? "No failed notifications."
              : olderView
                ? "No older messages."
                : "No messages yet. Messages and booking requests will appear here."}
          </p>
        ) : null}
        <div className="ws-actions">
          {page && page > 1 ? <Link className="ws-ghost" href={`${path}?failed=${page - 1}`}>Newer failures</Link> : null}
          {page && page * FAILURE_PAGE < count ? <Link className="ws-ghost" href={`${path}?failed=${page + 1}`}>Older failures</Link> : null}
          {olderView && nextCursor ? <Link className="ws-ghost" href={olderHref(nextCursor)}>Older messages</Link> : null}
        </div>
        <p className="ws-provenance">
          Messages come from the website’s own store; notification records come from the platform’s delivery log. Nothing here is estimated, and no message is attributed to a search, a page change or a campaign.
        </p>
      </section>
    </div>
  );
}
