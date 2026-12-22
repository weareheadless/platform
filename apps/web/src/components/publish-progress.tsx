"use client";

import { useEffect, useState } from "react";

import type { PublishProgressView } from "@/lib/publish-progress";

/**
 * The publish progress panel inside the website window.
 *
 * Everything except the ticking clock comes from the stored release/operation rows the server
 * read: the real step transitions, the step the release is on, and the terminal outcome. The
 * bar fills by completed steps (never by a timer guess), the current step is named, and elapsed
 * time is the release's own start (to its recorded finish once terminal).
 */
function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${String(minutes % 60).padStart(2, "0")}m ${String(rest).padStart(2, "0")}s`;
  }
  return minutes > 0
    ? `${minutes}m ${String(rest).padStart(2, "0")}s`
    : `${rest}s`;
}

export function PublishProgress({
  view,
  now,
}: {
  view: PublishProgressView;
  now: number;
}) {
  const running = view.phase === "running";
  const [current, setCurrent] = useState(now);
  useEffect(() => {
    if (!running) return;
    setCurrent(Date.now());
    const timer = setInterval(() => setCurrent(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const started = Date.parse(view.startedAt);
  const ended = !running && view.finishedAt ? Date.parse(view.finishedAt) : current;
  const elapsed =
    Number.isFinite(started) && Number.isFinite(ended)
      ? Math.max(0, ended - started)
      : 0;
  const rollback = view.kind === "rollback";
  const title = running
    ? `${rollback ? "Rolling back" : "Publishing"} · ${view.currentLabel}`
    : view.phase === "succeeded"
      ? rollback
        ? "Rolled back"
        : "Live"
      : rollback
        ? "Rollback failed"
        : "Publish failed";
  const currentNumber = Math.min(view.completed + 1, view.total);
  const width =
    view.total > 0
      ? Math.max(0, Math.min(100, (view.completed / view.total) * 100))
      : 0;

  return (
    <div
      className="publishProgress"
      data-phase={view.phase}
      data-kind={view.kind}
      role="status"
      aria-live="polite"
    >
      <div className="publishProgressHead">
        <strong>{title}</strong>
        <span className="publishProgressElapsed">
          {running ? "Elapsed " : ""}
          {formatElapsed(elapsed)}
        </span>
      </div>
      <div
        className="publishProgressTrack"
        role="progressbar"
        aria-label={
          rollback ? "Rollback progress" : "Publishing progress"
        }
        aria-valuemin={0}
        aria-valuemax={view.total}
        aria-valuenow={view.completed}
      >
        <span style={{ width: `${width}%` }} />
      </div>
      <ol className="publishProgressSteps" aria-label="Publish steps">
        {view.steps.map((step) => (
          <li
            key={step.key}
            data-status={step.status}
            aria-current={step.status === "current" ? "step" : undefined}
          >
            {step.label}
          </li>
        ))}
      </ol>
      {running ? (
        <p className="publishProgressDetail">
          Step {currentNumber} of {view.total} · {view.currentLabel} · elapsed{" "}
          {formatElapsed(elapsed)}
        </p>
      ) : null}
      {view.phase === "succeeded" ? (
        <p className="publishProgressDetail publishProgressLive">
          Live
          {view.url ? (
            <>
              {" · "}
              <a href={view.url} target="_blank" rel="noreferrer">
                {view.url}
              </a>
            </>
          ) : null}
          {view.error ? ` · ${view.error}` : ""}
        </p>
      ) : null}
      {view.phase === "failed" ? (
        <p className="publishProgressDetail publishProgressError" role="alert">
          {view.error ?? "The publish failed."}
        </p>
      ) : null}
    </div>
  );
}
