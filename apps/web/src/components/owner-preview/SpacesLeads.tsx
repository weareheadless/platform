"use client";

/**
 * Leads: source coverage before totals.
 *
 * When website messages cannot be read, the page says so first, says where to look instead, and
 * links to the connection. A count is only shown with the source it counts; an empty list never
 * reads as "nobody contacted you". Message text, requested time and originating page appear only
 * when the record carries them.
 */
import { useState } from "react";

import {
  Back,
  connection,
  Eyebrow,
  Go,
  Missing,
  Provenance,
  sitePage,
  StateBadge,
  withFrom,
  type LeadRecord,
  type SpaceProps,
} from "./SpacesShared";

const NOTIFICATION_COPY: Record<LeadRecord["notification"], { text: string; tone: string }> = {
  sent: { text: "Notification email sent", tone: "ok" },
  queued: { text: "Notification email queued", tone: "info" },
  failed: { text: "Notification email failed", tone: "bad" },
  none: { text: "No notification recorded", tone: "muted" },
};

function kindLabel(kind: LeadRecord["kind"]) {
  return kind === "booking" ? "Booking request" : "Contact form";
}

export function SpacesLeads(props: SpaceProps) {
  const [, id] = props.path;
  return id ? <LeadDetail {...props} id={id} /> : <LeadsHome {...props} />;
}

function LeadsHome({ go, data, page }: SpaceProps) {
  const [filter, setFilter] = useState<"all" | "failed">("all");
  const messages = connection(data, data.leads.messagesConnectionId);
  const notifications = connection(data, data.leads.notificationsConnectionId);
  const readable = messages?.state === "available";
  const records = data.leads.records.filter((record) => filter === "all" || record.notification === "failed");
  const failed = data.leads.records.filter((record) => record.notification === "failed").length;
  const samples = data.leads.records.filter((record) => record.illustrative).length;

  return (
    <section className="ws-space" aria-labelledby="ws-leads-title">
      <Eyebrow>Leads · {data.business.domain}</Eyebrow>
      <h1 id="ws-leads-title" className="ws-title">Buyer inquiries.</h1>

      <ul className="ws-coverage" aria-label="Lead sources">
        {[messages, notifications].map((source) =>
          source ? (
            <li key={source.id}>
              <Go to={withFrom(`settings/connections/${source.id}`, page)} go={go} className="ws-coverage-item">
                <b>{source.name}</b>
                <StateBadge state={source.state} />
                <small>{source.summary}</small>
              </Go>
            </li>
          ) : null,
        )}
      </ul>

      {!readable ? (
        <div className="ws-alert" role="status">
          <h2>Website messages are unavailable</h2>
          <p>
            Only notification records can be read. An empty list here doesn’t mean nobody contacted you.
            {messages?.lastSync ? ` Last successful read: ${messages.lastSync}.` : " No successful read is recorded."}
          </p>
          <div className="ws-actions">
            <Go to={withFrom(`settings/connections/${data.leads.messagesConnectionId}`, page)} go={go} className="ws-cta">
              Inspect connection →
            </Go>
          </div>
        </div>
      ) : null}

      {!readable && data.leads.whereToCheck.length ? (
        <div className="ws-card">
          <h3>While coverage is incomplete</h3>
          <ul className="ws-checklist">
            {data.leads.whereToCheck.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="ws-bar">
        <h2 className="ws-h2">
          {readable ? "Messages" : "Notification records"}
          <span className="ws-count">{data.leads.records.length}</span>
        </h2>
        <div className="ws-segmented" role="group" aria-label="Filter records">
          <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            All
          </button>
          <button type="button" aria-pressed={filter === "failed"} onClick={() => setFilter("failed")}>
            Failed notifications ({failed})
          </button>
        </div>
      </div>
      {!readable ? <p className="ws-muted">This count is notification records from {notifications?.name ?? "the notification log"}, not inquiries received.</p> : null}
      {samples ? (
        <p className="ws-illustrative">
          <span className="ws-pill" data-tone="warn">
            Illustrative
          </span>{" "}
          {samples === data.leads.records.length ? "Every row below is" : `${samples} of these rows are`} a sample showing the layout, not an observed record.
        </p>
      ) : null}

      {records.length ? (
        <ol className="ws-list">
          {records.map((record) => {
            const status = NOTIFICATION_COPY[record.notification];
            return (
              <li key={record.id}>
                <Go to={`leads/${record.id}`} go={go} className="ws-row">
                  <span className="ws-row-mark" data-tone={status.tone} aria-hidden="true">
                    {record.kind === "booking" ? "◷" : "✉"}
                  </span>
                  <span className="ws-row-main">
                    <b>
                      {kindLabel(record.kind)}
                      {record.illustrative ? (
                        <span className="ws-pill ws-inline" data-tone="warn">
                          Illustrative
                        </span>
                      ) : null}
                    </b>
                    <small>
                      {record.at} · {record.message ? record.message : "Message text not readable"}
                    </small>
                  </span>
                  <span className="ws-pill" data-tone={status.tone}>
                    {status.text}
                  </span>
                </Go>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="ws-empty">{filter === "failed" ? "No failed notifications in these records." : "No records in this source. That is not evidence that nobody wrote."}</p>
      )}

      {data.leads.example ? (
        <details className="ws-card ws-example">
          <summary>
            Preview a connected inquiry <span className="ws-pill" data-tone="warn">Fictional example</span>
          </summary>
          <h3 className="ws-h3">{data.leads.example.question}</h3>
          <blockquote>“{data.leads.example.quote}”</blockquote>
          <p className="ws-muted">{data.leads.example.note}</p>
          {data.leads.example.pageId ? (
            <Go to={withFrom(`website/page/${data.leads.example.pageId}`, page)} go={go}>
              Open the page this would link to →
            </Go>
          ) : null}
        </details>
      ) : null}
      <Provenance data={data} />
    </section>
  );
}

function LeadDetail({ go, data, query, id, page }: SpaceProps & { id: string }) {
  const record = data.leads.records.find((item) => item.id === id);
  if (!record) {
    return (
      <section className="ws-space">
        <Back query={query} fallback="leads" go={go} />
        <Missing title="This record is not in the current data">
          <p>It may have been removed, or it belongs to another site.</p>
        </Missing>
      </section>
    );
  }
  const messages = connection(data, data.leads.messagesConnectionId);
  const origin = sitePage(data, record.originPageId);
  const status = NOTIFICATION_COPY[record.notification];
  return (
    <section className="ws-space" aria-labelledby="ws-lead-title">
      <Back query={query} fallback="leads" go={go} />
      <Eyebrow>
        Leads / {kindLabel(record.kind)} · {record.at}
        {record.illustrative ? (
          <span className="ws-pill" data-tone="warn">
            Illustrative record
          </span>
        ) : null}
      </Eyebrow>
      <h1 id="ws-lead-title" className="ws-title">
        {record.message ? "A message from your website." : "A notification without its message."}
      </h1>
      <dl className="ws-facts">
        <div>
          <dt>Received</dt>
          <dd>{record.at}</dd>
        </div>
        <div>
          <dt>Type</dt>
          <dd>{kindLabel(record.kind)}</dd>
        </div>
        <div>
          <dt>Notification</dt>
          <dd>
            <span className="ws-pill" data-tone={status.tone}>
              {status.text}
            </span>
          </dd>
        </div>
        {record.requested ? (
          <div>
            <dt>Requested</dt>
            <dd>{record.requested}</dd>
          </div>
        ) : null}
        <div>
          <dt>Originating page</dt>
          <dd>
            {origin ? (
              <Go to={withFrom(`website/page/${origin.id}`, page)} go={go}>
                {origin.title} →
              </Go>
            ) : (
              "Not verified"
            )}
          </dd>
        </div>
      </dl>
      {record.message ? (
        <blockquote className="ws-quote">{record.message}</blockquote>
      ) : (
        <div className="ws-alert">
          <h2>The message text could not be read</h2>
          <p>
            {messages?.state === "available"
              ? "The record has no message text."
              : "Website messages are unavailable, so only the notification is known. Check the receiving mailbox for the original."}
          </p>
          <div className="ws-actions">
            <Go to={withFrom(`settings/connections/${data.leads.messagesConnectionId}`, page)} go={go} className="ws-cta">
              Inspect connection →
            </Go>
          </div>
        </div>
      )}
      <p className="ws-muted">A sent notification shows the email left; it does not prove it was received. Replies are not recorded here.</p>
      <Provenance data={data} />
    </section>
  );
}
