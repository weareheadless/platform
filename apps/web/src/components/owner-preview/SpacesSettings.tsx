"use client";

/**
 * Settings: what the team knows, how services run, which records can be trusted.
 *
 * The customer story lives here (not in Marketing). Editing it keeps the existing semantics:
 * saving publishes a new revision, so a confirmation explains that first; in this preview the
 * confirmation saves nothing. Each connection has its own page with last sync, coverage,
 * recovery by permission, and a way back to the workspace that sent the owner here.
 *
 * Routes: `settings`, `settings/story`, `settings/services/<id>`, `settings/connections`,
 * `settings/connections/<id>`.
 */
import { useState } from "react";

import {
  Back,
  connection,
  Eyebrow,
  Go,
  Missing,
  placeName,
  Provenance,
  StateBadge,
  stateMark,
  withFrom,
  type Role,
  type SpaceProps,
} from "./SpacesShared";

export function SpacesSettings(props: SpaceProps) {
  const [, section, id] = props.path;
  if (section === "story") return <Story {...props} />;
  if (section === "services") return <ServiceDetail {...props} id={id ?? ""} />;
  if (section === "connections") return id ? <ConnectionDetail {...props} id={id} /> : <Connections {...props} />;
  if (section) {
    return (
      <section className="ws-space">
        <Back query={props.query} fallback="settings" go={props.go} />
        <Missing title="This settings page does not exist" />
      </section>
    );
  }
  return <SettingsHome {...props} />;
}

const permitted = (viewer: Role, requires: Role) => requires === "member" || viewer === "administrator";

function SettingsHome({ data, go, page }: SpaceProps) {
  const profile = connection(data, data.settings.profile.connectionId);
  const story = data.settings.story.revisions.find((item) => item.id === data.settings.story.currentId) ?? null;
  const attention = data.connections.filter((item) => item.state !== "available");
  return (
    <section className="ws-space" aria-labelledby="ws-settings-title">
      <Eyebrow>Settings · Business knowledge</Eyebrow>
      <h1 id="ws-settings-title" className="ws-title">
        What the team knows.
      </h1>

      <div className="ws-grid-2">
        <div className="ws-card">
          <div className="ws-bar">
            <p className="ws-eyebrow">Business profile</p>
            {profile ? <StateBadge state={profile.state} /> : null}
          </div>
          <h2 className="ws-h2">{data.business.name}</h2>
          <p className="ws-muted">{data.settings.profile.syncedAt ? `Synced ${data.settings.profile.syncedAt}.` : "No sync recorded."}</p>
          <dl className="ws-defs">
            {data.settings.profile.fields.map((field) => (
              <div key={field.label}>
                <dt>{field.label}</dt>
                <dd className={field.value ? undefined : "ws-unknown"}>{field.value ?? "Not recorded"}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="ws-card ws-story-card">
          <p className="ws-eyebrow">Customer story{story ? ` · revision ${story.number}` : ""}</p>
          {story ? (
            <>
              <p className="ws-story-excerpt">{story.text}</p>
              <p className="ws-muted ws-small">
                Accepted {story.acceptedAt} by {story.by}.
              </p>
            </>
          ) : (
            <p className="ws-empty">No accepted customer story.</p>
          )}
          <div className="ws-actions">
            <Go to="settings/story" go={go} className="ws-cta">
              Review and edit the story →
            </Go>
          </div>
        </div>
      </div>

      <h2 className="ws-h2">Service configuration</h2>
      <ol className="ws-list">
        {data.settings.services.map((service) => (
          <li key={service.id}>
            <Go to={`settings/services/${service.id}`} go={go} className="ws-row">
              <span className="ws-row-mark" data-tone={service.lastAttempt?.outcome === "failed" ? "bad" : "ok"} aria-hidden="true">
                {service.lastAttempt?.outcome === "failed" ? "!" : "✓"}
              </span>
              <span className="ws-row-main">
                <b>{service.name}</b>
                <small>
                  {service.schedule} · {service.mode}
                  {service.lastAttempt?.outcome === "failed" ? ` · Last attempt failed ${service.lastAttempt.at}` : ""}
                </small>
              </span>
            </Go>
          </li>
        ))}
      </ol>

      <div className="ws-bar">
        <h2 className="ws-h2">Data connections</h2>
        <Go to="settings/connections" go={go}>
          All connections →
        </Go>
      </div>
      <p className="ws-muted">{attention.length ? `${attention.length} of ${data.connections.length} sources need attention.` : "Every source is available."}</p>
      <ol className="ws-list">
        {attention.map((item) => (
          <li key={item.id}>
            <Go to={withFrom(`settings/connections/${item.id}`, page)} go={go} className="ws-row">
              <span className="ws-row-mark" data-tone={stateMark(item.state).tone} aria-hidden="true">
                {stateMark(item.state).mark}
              </span>
              <span className="ws-row-main">
                <b>{item.name}</b>
                <small>{item.summary}</small>
              </span>
              <StateBadge state={item.state} />
            </Go>
          </li>
        ))}
      </ol>
      <Provenance data={data} />
    </section>
  );
}

function Story({ data, go, query }: SpaceProps) {
  const revisions = [...data.settings.story.revisions].sort((a, b) => b.number - a.number);
  const current = revisions.find((item) => item.id === data.settings.story.currentId) ?? revisions[0] ?? null;
  const [viewing, setViewing] = useState(current?.id ?? "");
  const [draft, setDraft] = useState(current?.text ?? "");
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const shown = revisions.find((item) => item.id === viewing) ?? current;
  const changed = draft.trim() !== (current?.text ?? "").trim();
  const nextNumber = (revisions[0]?.number ?? 0) + 1;
  const canEdit = data.viewer.role === "administrator";

  return (
    <section className="ws-space" aria-labelledby="ws-story-title">
      <Back query={query} fallback="settings" go={go} />
      <Eyebrow>Settings / Customer story</Eyebrow>
      <h1 id="ws-story-title" className="ws-title">
        Who you serve, in your words.
      </h1>
      <p className="ws-lede">Writers and directors read this story. {data.settings.story.publishNote}</p>

      <div className="ws-story">
        <div className="ws-card">
          <label htmlFor="ws-story-draft" className="ws-eyebrow">
            {current ? `Editing from revision ${current.number}` : "First revision"}
          </label>
          <textarea
            id="ws-story-draft"
            rows={9}
            value={draft}
            readOnly={!canEdit}
            onChange={(event) => {
              setDraft(event.target.value);
              setConfirming(false);
              setResult(null);
            }}
          />
          {!canEdit ? <p className="ws-muted ws-small">Only business administrators can save a revision.</p> : null}
          <div className="ws-actions">
            <button type="button" className="ws-cta" disabled={!changed || !canEdit} onClick={() => setConfirming(true)}>
              Save as revision {nextNumber}
            </button>
            <button
              type="button"
              className="ws-ghost"
              disabled={!changed}
              onClick={() => {
                setDraft(current?.text ?? "");
                setConfirming(false);
                setResult(null);
              }}
            >
              Discard changes
            </button>
          </div>
          {confirming ? (
            <div className="ws-confirm" role="alertdialog" aria-labelledby="ws-story-confirm">
              <h3 id="ws-story-confirm" className="ws-h3">
                Publish revision {nextNumber}?
              </h3>
              <p>Every new draft and review will use it. Earlier revisions stay in the history. Check the audience order and wording first.</p>
              <div className="ws-actions">
                <button
                  type="button"
                  className="ws-cta"
                  onClick={() => {
                    setConfirming(false);
                    setResult(`Preview only: revision ${nextNumber} was not saved.`);
                  }}
                >
                  Publish revision {nextNumber}
                </button>
                <button type="button" className="ws-ghost" onClick={() => setConfirming(false)}>
                  Keep editing
                </button>
              </div>
            </div>
          ) : null}
          {result ? (
            <p className="ws-note" role="status">
              {result}
            </p>
          ) : null}
        </div>

        <aside className="ws-card" aria-label="Revision history">
          <p className="ws-eyebrow">History</p>
          <ol className="ws-timeline">
            {revisions.map((item) => (
              <li key={item.id}>
                <button type="button" className="ws-revision" aria-pressed={item.id === shown?.id} onClick={() => setViewing(item.id)}>
                  <b>
                    Revision {item.number}
                    {item.id === current?.id ? " · current" : ""}
                  </b>
                  <small>
                    {item.acceptedAt} · {item.by}
                  </small>
                </button>
              </li>
            ))}
          </ol>
          {shown && shown.id !== current?.id ? (
            <div className="ws-revision-text">
              <p>{shown.text}</p>
              <button type="button" className="ws-ghost" disabled={!canEdit} onClick={() => setDraft(shown.text)}>
                Start from revision {shown.number}
              </button>
            </div>
          ) : null}
        </aside>
      </div>
      <Provenance data={data} />
    </section>
  );
}

function ServiceDetail({ data, go, query, id }: SpaceProps & { id: string }) {
  const service = data.settings.services.find((item) => item.id === id);
  if (!service) {
    return (
      <section className="ws-space">
        <Back query={query} fallback="settings" go={go} />
        <Missing title="This service is not configured" />
      </section>
    );
  }
  return (
    <section className="ws-space" aria-labelledby="ws-service-title">
      <Back query={query} fallback="settings" go={go} />
      <Eyebrow>Settings / Service</Eyebrow>
      <h1 id="ws-service-title" className="ws-title">
        {service.name}.
      </h1>
      <dl className="ws-facts">
        <div>
          <dt>Schedule</dt>
          <dd>{service.schedule}</dd>
        </div>
        <div>
          <dt>Mode</dt>
          <dd>{service.mode}</dd>
        </div>
        <div>
          <dt>Next attempt</dt>
          <dd>{service.next ?? "Not scheduled"}</dd>
        </div>
      </dl>
      {service.lastAttempt ? (
        <div className={service.lastAttempt.outcome === "failed" ? "ws-alert" : "ws-card"}>
          <h2>
            {service.lastAttempt.at} · {service.lastAttempt.outcome === "failed" ? "Last attempt failed" : "Last attempt succeeded"}
          </h2>
          <p>{service.lastAttempt.note}</p>
        </div>
      ) : (
        <p className="ws-empty">No attempt is recorded yet.</p>
      )}
      <div className="ws-actions">
        <Go to={withFrom(service.page, `settings/services/${service.id}`)} go={go} className="ws-cta">
          Open {placeName(service.page)} →
        </Go>
      </div>
      <p className="ws-muted ws-small">Changing a schedule is confirmed in the live app. This preview changes nothing.</p>
      <Provenance data={data} />
    </section>
  );
}

function Connections({ data, go, query, page }: SpaceProps) {
  return (
    <section className="ws-space" aria-labelledby="ws-connections-title">
      <Back query={query} fallback="settings" go={go} />
      <Eyebrow>Settings / Data connections</Eyebrow>
      <h1 id="ws-connections-title" className="ws-title">
        Which records can we trust?
      </h1>
      <ol className="ws-list">
        {data.connections.map((item) => (
          <li key={item.id}>
            <Go to={withFrom(`settings/connections/${item.id}`, page)} go={go} className="ws-row">
              <span className="ws-row-mark" data-tone={stateMark(item.state).tone} aria-hidden="true">
                {stateMark(item.state).mark}
              </span>
              <span className="ws-row-main">
                <b>{item.name}</b>
                <small>
                  {item.summary}
                  {item.coverage ? ` · ${item.coverage}` : ""}
                  {item.lastSync ? ` · Last sync ${item.lastSync}` : " · No sync recorded"}
                </small>
              </span>
              <StateBadge state={item.state} />
            </Go>
          </li>
        ))}
      </ol>
      <Provenance data={data} />
    </section>
  );
}

function ConnectionDetail({ data, go, query, id }: SpaceProps & { id: string }) {
  const item = connection(data, id);
  const [asked, setAsked] = useState(false);
  if (!item) {
    return (
      <section className="ws-space">
        <Back query={query} fallback="settings/connections" go={go} />
        <Missing title="This connection is not configured" />
      </section>
    );
  }
  const from = query.get("from");
  const fallback = item.feeds[0] ?? "settings/connections";
  const allowed = item.recovery ? permitted(data.viewer.role, item.recovery.requires) : false;
  return (
    <section className="ws-space" aria-labelledby="ws-connection-title">
      <Back query={query} fallback="settings/connections" go={go} />
      <Eyebrow>Settings / Data connection</Eyebrow>
      <div className="ws-bar">
        <h1 id="ws-connection-title" className="ws-title">
          {item.name}
        </h1>
        <StateBadge state={item.state} />
      </div>
      <p className="ws-lede">{item.detail}</p>
      <dl className="ws-facts">
        <div>
          <dt>Coverage</dt>
          <dd>{item.coverage ?? "Not reported"}</dd>
        </div>
        <div>
          <dt>Last sync</dt>
          <dd>{item.lastSync ?? "None recorded"}</dd>
        </div>
        <div>
          <dt>Used in</dt>
          <dd>
            {item.feeds.map((feed, index) => (
              <span key={feed}>
                {index ? ", " : ""}
                <Go to={feed} go={go}>
                  {placeName(feed)}
                </Go>
              </span>
            ))}
          </dd>
        </div>
      </dl>

      {item.recovery ? (
        <div className="ws-card">
          <h2 className="ws-h3">Recovery</h2>
          <p>{item.recovery.effect}</p>
          <div className="ws-actions">
            <button type="button" className="ws-cta" disabled={!allowed} onClick={() => setAsked(true)}>
              {item.recovery.label}
            </button>
          </div>
          {!allowed ? <p className="ws-muted ws-small">Requires a business {item.recovery.requires}. Ask one to do this.</p> : null}
          {asked ? (
            <p className="ws-note" role="status">
              Preview only: nothing was reconnected. In the live app this opens the provider’s confirmation.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="ws-muted">No recovery action is needed or available.</p>
      )}

      {item.events.length ? (
        <>
          <h2 className="ws-h2">Recent events</h2>
          <ol className="ws-timeline">
            {item.events.map((event) => (
              <li key={event.at + event.text}>
                <b>{event.at}</b> <span className="ws-muted">{event.text}</span>
              </li>
            ))}
          </ol>
        </>
      ) : null}

      <div className="ws-actions">
        <Go to={from ?? fallback} go={go} className="ws-ghost">
          Return to {placeName(from ?? fallback)}
        </Go>
      </div>
      <Provenance data={data} />
    </section>
  );
}
