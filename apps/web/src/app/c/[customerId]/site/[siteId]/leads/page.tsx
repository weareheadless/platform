import Link from "next/link";
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { canReadSubmissions, readFeedMessages, type FeedMessage } from "@/lib/submissions";
import { readSiteForCustomer } from "@/lib/sites";

import "./leads.css";

/**
 * The messages and booking requests visitors sent through this site, newest first.
 *
 * It is the same join the Today feed reads, shown in full rather than as one line: who wrote,
 * what they wrote, when it arrived, the slot they asked for, and whether the owner's
 * notification email went out. "Sent" here means the email was delivered to the owner, never
 * that the message reached an inbox of ours; the raw delivery error stays out of the page.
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
  if (message.status === "failed") return "The email notification to you failed. The message is still here.";
  if (message.status === "queued") return "The email notification is being sent.";
  if (message.status === "sent") return "Email sent to you.";
  return message.preview
    ? "Received on your website; no email notification was recorded."
    : "Received on your website.";
}

export default async function SiteLeadsPage({ params }: { params: Promise<{ customerId: string; siteId: string }> }) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const messages = await readFeedMessages(database, site);
  const textAvailable = canReadSubmissions(site);

  return (
    <section className="leads">
      <header className="leads-head">
        <Link className="leads-back" href={`/c/${customerId}/site/${site.id}`}>
          ← Today
        </Link>
        <h1>Leads</h1>
        <p className="muted">Messages and booking requests from your website, newest first.</p>
      </header>

      {!textAvailable ? (
        <p className="heads-up">
          <Icon name="alert" size={18} />
          <span>Your website&apos;s stored messages cannot be read yet, so only our delivery record is shown. The visitor&apos;s words appear once the website is ready.</span>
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
                <p className="leads-message">{message.message || "The message text could not be read."}</p>
                <p className="leads-status" data-tone={message.status === "failed" ? "bad" : undefined}>
                  {statusText(message)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="leads-empty">No messages yet. When a visitor sends a message or asks for a booking, it appears here.</p>
      )}
    </section>
  );
}
