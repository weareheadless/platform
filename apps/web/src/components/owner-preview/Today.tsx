"use client";

/**
 * Today, the owner's first screen, for the interactive design review (platform #50).
 *
 * Order follows the plan: the one decision that waits on the owner, then failures and coverage
 * gaps, then compact status links, then dated recent work. With no decision the first failure
 * leads; with neither, a dated quiet line. Every word about the business comes from `data`.
 *
 * Optional information can be hidden and restored. The preference is local preview state keyed by
 * item id and revision, so a new revision of an item shows again. Hiding never resolves a
 * failure: a snoozed failure keeps a one-line status until its next attempt. The decision itself
 * cannot be hidden. Choosing an option here only previews its effect; nothing is saved or sent.
 */
import { useState } from "react";

import { Glyph, RouteLink } from "./Shell";

type Go = (page: string) => void;

export type TodayAction = { label: string; to: string };

export type TodayOption = {
  id: string;
  /** Short handle shown on the tile, e.g. "A · Market prices". */
  label: string;
  /** The draft's subject line as written. */
  subject: string;
  /** One line on the angle the draft takes. */
  angle: string;
  /** What keeping this option does to the others and to recipients. */
  effect: string;
};

export type TodayDecision = {
  id: string;
  revision: string;
  /** Where the decision comes from, e.g. "Newsletter". */
  source: string;
  /** Observed date as display text. */
  observed: string;
  title: string;
  body: string;
  options: TodayOption[];
  /** What choosing does not do (e.g. that sending is a separate step). */
  boundary: string;
  /** The one primary action on the page. */
  action: TodayAction;
};

export type TodayAlert = {
  id: string;
  revision: string;
  kind: "failure" | "coverage" | "review";
  title: string;
  detail: string;
  /** Secondary line, e.g. schedule and next attempt. Omitted when not recorded. */
  meta?: string;
  /** Who acts next, only when a record says so. */
  nextActor?: string;
  action?: TodayAction;
  /** Coverage and review notes may be hidden. Failures are never optional. */
  optional?: boolean;
  /** Failures only: display text of the next attempt; enables "Snooze until next attempt". */
  snoozeUntil?: string;
};

export type TodayStatus = {
  label: string;
  /** Null renders as "Unknown"; missing is never shown as zero. */
  value: string | null;
  to: string;
};

export type TodayRecent = {
  id: string;
  revision: string;
  when: string;
  title: string;
  detail?: string;
  to?: string;
  optional?: boolean;
};

export type TodayData = {
  /** Dated eyebrow, e.g. "Wednesday · 30 December 2026". */
  date: string;
  headline: string;
  summary: string;
  decision: TodayDecision | null;
  alerts: TodayAlert[];
  status: TodayStatus[];
  recent: TodayRecent[];
  /** Dated quiet line shown when there is neither a decision nor a failure. */
  quiet: string;
};

export type TodayProps = { go: Go; data: TodayData };

const key = (item: { id: string; revision: string }) => `${item.id}@${item.revision}`;

const ICON = {
  failure: "M12 8v5M12 16.5h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  coverage: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v4M12 15.5h.01",
  review: "M4 4h11l5 5v11H4zM15 4v5h5M8 13h8M8 17h5",
} as const;

type Hidden = { kind: "hide" | "snooze"; label: string };

const RANK: Record<TodayAlert["kind"], number> = { failure: 0, review: 1, coverage: 2 };

function Decision({ decision, go }: { decision: TodayDecision; go: Go }) {
  const [preview, setPreview] = useState<string | null>(null);
  const chosen = decision.options.find((o) => o.id === preview) ?? null;
  return (
    <section className="ow-hero" aria-labelledby="ow-decision-title">
      <p className="ow-eyebrow">
        {decision.source} · {decision.observed} · <span className="ow-wait">Waiting on you</span>
      </p>
      <h2 id="ow-decision-title" className="ow-hero-title">
        {decision.title}
      </h2>
      <p className="ow-hero-body">{decision.body}</p>

      <div className="ow-options" role="group" aria-label="Preview what each choice would do">
        {decision.options.map((o) => (
          <button
            key={o.id}
            type="button"
            className="ow-option"
            aria-pressed={preview === o.id}
            onClick={() => setPreview(preview === o.id ? null : o.id)}
          >
            <span className="ow-option-label">{o.label}</span>
            <span className="ow-option-subject">{o.subject}</span>
            <span className="ow-option-angle">{o.angle}</span>
          </button>
        ))}
      </div>
      <p className={`ow-effect${chosen ? "" : " ow-effect-idle"}`} aria-live="polite">
        {chosen ? (
          <>
            <b>If you keep {chosen.label}:</b> {chosen.effect} <span className="ow-dim">Preview only, nothing is saved.</span>
          </>
        ) : (
          <span className="ow-dim">Select an option to see what keeping it would change.</span>
        )}
      </p>

      <div className="ow-hero-foot">
        <RouteLink to={decision.action.to} go={go} className="ow-cta">
          {decision.action.label} <span aria-hidden="true">→</span>
        </RouteLink>
        <p className="ow-boundary">{decision.boundary}</p>
      </div>
    </section>
  );
}

function AlertRow({
  alert,
  go,
  lead,
  onHide,
  onRestore,
}: {
  alert: TodayAlert;
  go: Go;
  lead?: boolean;
  onHide?: (kind: Hidden["kind"]) => void;
  /** Set when the row is hidden and shown through "Show hidden". */
  onRestore?: () => void;
}) {
  const canSnooze = alert.kind === "failure" && Boolean(alert.snoozeUntil);
  const canHide = alert.kind !== "failure" && alert.optional;
  return (
    <li className={`ow-alert ow-alert-${alert.kind}${lead ? " ow-alert-lead" : ""}${onRestore ? " ow-is-hidden" : ""}`}>
      <span className="ow-alert-icon">
        <Glyph d={ICON[alert.kind]} />
      </span>
      <div className="ow-alert-text">
        <p className="ow-alert-title">{alert.title}</p>
        <p className="ow-alert-detail">{alert.detail}</p>
        {alert.meta ? <p className="ow-alert-meta">{alert.meta}</p> : null}
        {alert.nextActor ? <p className="ow-alert-meta">Next: {alert.nextActor}</p> : null}
      </div>
      <div className="ow-alert-end">
        {alert.action ? (
          <RouteLink to={alert.action.to} go={go} className="ow-link">
            {alert.action.label} <span aria-hidden="true">↗</span>
          </RouteLink>
        ) : null}
        {onRestore ? (
          <button type="button" className="ow-quiet" onClick={onRestore}>
            Restore
          </button>
        ) : null}
        {canSnooze && onHide ? (
          <button
            type="button"
            className="ow-quiet"
            onClick={() => onHide("snooze")}
            aria-label={`Snooze until the next attempt, ${alert.snoozeUntil}`}
            title={`Until the next attempt, ${alert.snoozeUntil}. Status stays visible.`}
          >
            Snooze
          </button>
        ) : null}
        {canHide && onHide ? (
          <button type="button" className="ow-quiet" onClick={() => onHide("hide")} aria-label={`Hide: ${alert.title}`}>
            Hide
          </button>
        ) : null}
      </div>
    </li>
  );
}

export function Today({ go, data }: TodayProps) {
  const [hidden, setHidden] = useState<Record<string, Hidden>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);

  const hide = (k: string, h: Hidden) => {
    setHidden((prev) => ({ ...prev, [k]: h }));
    setUndo(k);
  };
  const restore = (k: string) => {
    setHidden((prev) => {
      const next = { ...prev };
      delete next[k];
      return next;
    });
    if (undo === k) setUndo(null);
  };

  const failures = data.alerts.filter((a) => a.kind === "failure");
  // With no decision, the first unresolved failure leads the page (plan §2).
  const leadFailure = data.decision ? null : (failures[0] ?? null);
  // Failures first, then the review state, then coverage gaps: the order the owner needs them in.
  // Stable within a kind, so the source order is kept.
  const listed = data.alerts
    .filter((a) => a !== leadFailure)
    .map((a, i) => ({ a, i }))
    .sort((x, y) => RANK[x.a.kind] - RANK[y.a.kind] || x.i - y.i)
    .map((x) => x.a);
  const visibleRecent = data.recent.filter((r) => !hidden[key(r)] || showHidden);
  const hiddenCount = Object.keys(hidden).length;
  const undoItem = undo ? hidden[undo] : undefined;

  const status = (
    <nav className="ow-status" aria-label="Status">
      {data.status.map((s) => (
        <RouteLink key={s.label} to={s.to} go={go} className="ow-stat">
          <span className="ow-stat-label">{s.label}</span>
          <span className={`ow-stat-value${s.value === null ? " ow-unknown" : ""}`}>{s.value ?? "Unknown"}</span>
        </RouteLink>
      ))}
    </nav>
  );

  return (
    <div className="ow-today">
      <header className="ow-head">
        <p className="ow-eyebrow">{data.date}</p>
        <h1 className="ow-h1">{data.headline}</h1>
        <p className="ow-lede">{data.summary}</p>
      </header>

      {data.decision ? <Decision decision={data.decision} go={go} /> : null}
      {leadFailure ? (
        <ul className="ow-alerts ow-alerts-lead" aria-label="Needs attention first">
          <AlertRow alert={leadFailure} go={go} lead />
        </ul>
      ) : null}
      {!data.decision && !leadFailure ? <p className="ow-quiet-state">{data.quiet}</p> : null}

      {listed.length ? (
        <section className="ow-block ow-attention" aria-labelledby="ow-attention">
          <h2 id="ow-attention" className="ow-h3 ow-attention-title">
            Needs a closer look
          </h2>
          <ul className="ow-alerts">
            {listed.map((a) => {
              const k = key(a);
              const h = hidden[k];
              if (h && !showHidden) {
                // A snoozed failure keeps one line in place; it is still unresolved.
                return h.kind === "snooze" ? (
                  <li key={k} className="ow-snoozed">
                    <span>
                      <b>{a.title}</b> · snoozed until {a.snoozeUntil}. Still unresolved.
                    </span>
                    <button type="button" className="ow-quiet" onClick={() => restore(k)}>
                      Show
                    </button>
                  </li>
                ) : null;
              }
              return (
                <AlertRow
                  key={k}
                  alert={a}
                  go={go}
                  onHide={h ? undefined : (kind) => hide(k, { kind, label: a.title })}
                  onRestore={h ? () => restore(k) : undefined}
                />
              );
            })}
          </ul>
        </section>
      ) : null}

      {status}

      {data.recent.length ? (
        <section className="ow-block" aria-labelledby="ow-recent">
          <div className="ow-bar">
            <h2 id="ow-recent" className="ow-h3">
              Recent work
            </h2>
          </div>
          <ol className="ow-recent">
            {visibleRecent.map((r) => {
              const k = key(r);
              const body = (
                <>
                  <time className="ow-when">{r.when}</time>
                  <span className="ow-recent-text">
                    <span className="ow-recent-title">{r.title}</span>
                    {r.detail ? <span className="ow-recent-detail">{r.detail}</span> : null}
                  </span>
                </>
              );
              return (
                <li key={k} className={hidden[k] ? "ow-is-hidden" : undefined}>
                  {r.to ? (
                    <RouteLink to={r.to} go={go} className="ow-recent-row">
                      {body}
                      <span className="ow-arrow" aria-hidden="true">
                        ↗
                      </span>
                    </RouteLink>
                  ) : (
                    <div className="ow-recent-row">{body}</div>
                  )}
                  {r.optional && !hidden[k] ? (
                    <button type="button" className="ow-quiet" onClick={() => hide(k, { kind: "hide", label: r.title })} aria-label={`Hide: ${r.title}`}>
                      Hide
                    </button>
                  ) : null}
                  {hidden[k] && showHidden ? (
                    <button type="button" className="ow-quiet" onClick={() => restore(k)}>
                      Restore
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {hiddenCount ? (
        <p className="ow-hidden-bar">
          <span>
            {hiddenCount} hidden in this preview. Hiding changes nothing in your records.
          </span>
          <button type="button" className="ow-quiet" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
            {showHidden ? "Collapse hidden" : "Show hidden"}
          </button>
        </p>
      ) : null}

      <div className="ow-toast" role="status" aria-live="polite">
        {undo && undoItem ? (
          <>
            <span>
              {undoItem.kind === "snooze" ? "Snoozed" : "Hidden"}: {undoItem.label}
            </span>
            <button type="button" className="ow-quiet" onClick={() => restore(undo)}>
              Undo
            </button>
            <button type="button" className="ow-quiet" aria-label="Dismiss" onClick={() => setUndo(null)}>
              ×
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
